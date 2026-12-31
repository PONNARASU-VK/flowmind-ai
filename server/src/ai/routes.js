import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { transaction } from '../database.js'
import { requireUser, id, problem } from '../util.js'
import { scoped, workspaceAccess, changed } from '../spaces.js'
import { cursor } from '../notifications.js'
import { defaults, preferences, owned, question, generation, prepare } from './privacy.js'
import { generate, localDraft } from './provider.js'
import { execute, sensitive, validate } from './actions.js'

const local = (kind) => ['assign', 'report'].includes(kind)
const unavailable = () =>
  problem(503, 'Gemini is disabled for this deployment. Your workspace tools are still available.')
const chatKey = (req) => id.parse(req.params.id)
async function active(db, req, permission = 'read') {
  const space = await workspaceAccess(db, req.user.id, id.parse(req.get('X-Workspace-Id')), permission)
  const valid = await db.query(
    `SELECT 1 FROM session s JOIN users u ON u.id=$2
  WHERE s.sid=$1 AND s.expire>now() AND s.sess->>'userId'=u.id::text
  AND NOT u.suspended AND (s.sess->>'expires')::bigint>extract(epoch FROM now())*1000 AND (s.sess->>'version')::int=u.auth_version`,
    [req.sessionID, req.user.id]
  )
  if (!valid.rowCount) throw problem(401, 'Sign in again.')
  return space
}
async function usage(db, user, source) {
  return (
    await db.query(
      `SELECT
  count(*) FILTER(WHERE user_id=$1 AND created_at>=date_trunc('day',now()))::int AS used,
  count(*) FILTER(WHERE created_at>=date_trunc('day',now()))::int AS total,
  count(*) FILTER(WHERE user_id=$1 AND created_at>now()-interval '1 minute')::int AS recent,
  count(*) FILTER(WHERE created_at>now()-interval '1 minute')::int AS rate
  FROM ai_usage WHERE source=$2 AND created_at>=least(date_trunc('day',now()),now()-interval '1 minute')`,
      [user, source]
    )
  ).rows[0]
}
async function reserve(db, config, user, request, source) {
  // Serialize only the short quota reservation. Never hold locks over a model call.
  await db.query('SELECT pg_advisory_xact_lock(6041704)')
  if (
    (await db.query('SELECT 1 FROM ai_usage WHERE user_id=$1 AND request_id=$2', [user, request]))
      .rowCount
  )
    throw problem(409, 'This request has already been submitted. Check your history.')
  if (source !== 'local') {
    const count = await usage(db, user, source)
    if (count.used >= config.daily || count.total >= config.global)
      throw problem(429, 'Daily assistant limit reached. Requests reset at midnight UTC.')
    if (count.recent >= config.minute || count.rate >= config.globalMinute)
      throw problem(429, 'Too many requests. Wait a minute, then try again.')
  }
  await db.query('INSERT INTO ai_usage(user_id,request_id,source) VALUES($1,$2,$3)', [
    user,
    request,
    source,
  ])
}
const intro = {
  tasks: 'Review the tasks and adjust the dates or priorities before creating them.',
  project: 'Review the project and its deadline before creating it.',
  milestones: 'Review these proposed additions to your project.',
  events: 'Check the times before adding these events to your calendar.',
  study: 'Review these study sessions. Overlapping calendar entries will be rejected.',
  note: 'This draft will become a private note.',
  assign:
    'This suggestion uses the lowest open task count among eligible workspace members. You can choose another member.',
  deadline: 'Review the new deadline before changing the task.',
  priority: 'Review this priority change before updating the task.',
  report: 'This snapshot uses recorded task counts. You can save it as a private note.',
}
async function storeTurn(db, req, data, source, answer, items, target) {
  const user = req.user
  const space = await active(db, req, items ? 'write' : 'read')
  const chat = data.chatId
    ? await db.query(
        'UPDATE ai_chats SET updated_at=clock_timestamp() WHERE id=$1 AND workspace_id=$2 AND user_id=$3 RETURNING id',
        [data.chatId, space.id, user.id]
      )
    : await db.query('INSERT INTO ai_chats(workspace_id,user_id,title) VALUES($1,$2,$3) RETURNING id', [
        space.id,
        user.id,
        Array.from(data.prompt.replace(/\s+/g, ' ')).slice(0, 65).join(''),
      ])
  if (!chat.rowCount) throw problem(404, 'The conversation has been deleted.')
  const chatId = chat.rows[0].id
  const shared = [...data.share, ...(data.recent ? ['recent'] : [])]
  const turn = (
    await db.query(
      `INSERT INTO ai_turns(chat_id,prompt,answer,kind,source,shared) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [chatId, data.prompt, answer || intro[data.kind], data.kind, source, shared]
    )
  ).rows[0]
  if (items)
    await db.query('INSERT INTO ai_proposals(turn_id,items,target,zone) VALUES($1,$2,$3,$4)', [
      turn.id,
      JSON.stringify(validate(data.kind, items, user.timezone)),
      target,
      user.timezone,
    ])
  await db.query("UPDATE ai_usage SET state='completed' WHERE user_id=$1 AND request_id=$2", [
    user.id,
    data.requestId,
  ])
  return { chatId, turnId: turn.id }
}
async function respond(pool, config, req, res) {
  const data = generation.parse(req.body)
  const source = local(data.kind) ? 'local' : config.mode
  if (source === 'off') throw unavailable()
  const user = req.user.id
  const stop = new AbortController()
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(config.timeout)])
  res.once('close', () => {
    if (!res.writableEnded) stop.abort()
  })
  const prepared = await transaction(pool, async (db) => {
    const space = await active(db, req)
    const request = await prepare(db, space, req.user, data)
    if (
      (source === 'gemini' || data.share.length || data.recent) &&
      (!data.confirmed || request.review !== data.review)
    )
      throw problem(409, 'Review the current input and confirm this request first.')
    const items = source === 'local' ? await localDraft(db, space, request.input, request.target) : null
    await reserve(db, config, user, data.requestId, source)
    return { ...request, items }
  })
  const write = (value) => {
    if (!res.destroyed) {
      if (!res.headersSent) {
        res.type('application/x-ndjson')
        res.set('X-Accel-Buffering', 'no')
      }
      res.write(JSON.stringify(value) + '\n')
    }
  }
  try {
    const result = prepared.items
      ? prepared
      : await generate(config, prepared.input, req.user.timezone, signal, (part) =>
          write({ delta: part })
        )
    if (signal.aborted) throw problem(408, 'Generation stopped. No changes were made.')
    const saved = await transaction(pool, (db) =>
      storeTurn(db, req, data, source, result.answer, result.items, prepared.target)
    )
    write({ done: saved })
    res.end()
  } catch (e) {
    await pool.query(
      "UPDATE ai_usage SET state=$3 WHERE user_id=$1 AND request_id=$2 AND state='pending'",
      [user, data.requestId, stop.signal.aborted ? 'cancelled' : 'failed']
    )
    if (res.destroyed) return
    if (!res.headersSent) throw e
    write({ error: e.expose ? e.message : 'The response was interrupted. Please retry.' })
    res.end()
  }
}
const proposalSelect = `SELECT p.*,t.kind,c.id AS chat_id,p.expires_at<=now() AS expired FROM ai_proposals p
 JOIN ai_turns t ON t.id=p.turn_id JOIN ai_chats c ON c.id=t.chat_id
 WHERE p.id=$1 AND c.workspace_id=$2 AND c.user_id=$3 FOR UPDATE OF p,c`
const decision = z.strictObject({
  version: z.number().int().positive(),
  action: z.enum(['approve', 'reject', 'edit']),
  items: z.array(z.unknown()).min(1).max(14).optional(),
  confirmed: z.boolean().optional(),
})
async function decide(pool, req, res) {
  const input = decision.parse(req.body)
  const user = req.user
  const proposal = chatKey(req)
  const outcome = await transaction(pool, async (db) => {
    const space = await active(db, req, input.action === 'reject' ? 'read' : 'write')
    const draft = (await db.query(proposalSelect, [proposal, space.id, user.id])).rows[0]
    if (!draft) throw problem(404, 'Draft unavailable.')
    if (draft.state === 'approved' && input.action === 'approve')
      return { result: draft.result, replayed: true }
    if (draft.state !== 'pending' || draft.version !== input.version) throw changed()
    const audit = (state, ids = []) =>
      db.query(
        'INSERT INTO ai_audit(workspace_id,actor_id,proposal_id,kind,outcome,affected) VALUES($1,$2,$3,$4,$5,$6)',
        [space.id, user.id, proposal, draft.kind, state, ids]
      )
    if (input.action === 'reject') {
      await db.query("UPDATE ai_proposals SET state='rejected',version=version+1 WHERE id=$1", [
        proposal,
      ])
      await audit('rejected')
      return { rejected: true }
    }
    if (draft.expired)
      throw problem(409, 'This draft expired. Regenerate it to review a fresh version.')
    if (input.action === 'edit') {
      const items = validate(draft.kind, input.items, draft.zone)
      if (items.length > draft.items.length || draft.kind === 'report')
        throw problem(400, 'This change is not allowed.')
      await db.query('UPDATE ai_proposals SET items=$2,version=version+1 WHERE id=$1', [
        proposal,
        JSON.stringify(items),
      ])
      return { version: input.version + 1 }
    }
    if (input.items) throw problem(400, 'Save edits before approving.')
    if (sensitive.has(draft.kind) && !input.confirmed)
      throw problem(400, 'Confirm this change to an existing item.')
    const items = validate(draft.kind, draft.items, draft.zone)
    await db.query('SAVEPOINT apply_draft')
    try {
      const result = await execute(db, space, user, draft, items)
      await db.query(
        "UPDATE ai_proposals SET state='approved',result=$2,version=version+1 WHERE id=$1",
        [proposal, result]
      )
      await audit('approved', result.ids)
      await db.query(
        `INSERT INTO notifications(user_id,category,title,workspace_id,link,event_key)
    SELECT id,'ai',$2,$3,$4,$5 FROM users WHERE id=$1 AND notification_prefs->>'ai' IS DISTINCT FROM 'false'`,
        [
          user.id,
          'Approved ' + draft.kind + ' · ' + result.count + ' saved',
          space.id,
          result.link,
          'ai:' + proposal,
        ]
      )
      return { result, space: space.id, privateOnly: ['note', 'report'].includes(draft.kind) }
    } catch (e) {
      await db.query('ROLLBACK TO SAVEPOINT apply_draft')
      await audit('failed')
      return { error: e }
    }
  })
  if (outcome.error) throw outcome.error
  if (outcome.space) {
    const live = req.app.locals.live
    live?.workspace(outcome.space, [], user.id, outcome.privateOnly)
    live?.sync([user.id])
  }
  res.json(outcome)
}
export function assistantRoutes(pool, config) {
  const router = Router()
  router.use(requireUser)
  const read = (handler) => scoped(pool, 'read', handler)
  router.get(
    '/',
    read(async (db, space, req) => {
      const filter = z.string().trim().max(100).default('').parse(req.query.q)
      const before = cursor.optional().parse(req.query.before)
      const chats = (
        await db.query(
          `SELECT id,title,updated_at,(extract(epoch FROM updated_at)*1000000)::bigint AS cursor FROM ai_chats c WHERE workspace_id=$1 AND user_id=$2
    AND ($3='' OR strpos(lower(title),lower($3))>0 OR EXISTS(SELECT 1 FROM ai_turns t WHERE t.chat_id=c.id
      AND (strpos(lower(t.prompt),lower($3))>0 OR strpos(lower(t.answer),lower($3))>0)))
    AND ($4::bigint IS NULL OR (extract(epoch FROM updated_at)*1000000)::bigint<$4)
    ORDER BY updated_at DESC LIMIT 41`,
          [space.id, req.user.id, filter, before]
        )
      ).rows
      const settings = (await db.query('SELECT ai_preferences FROM users WHERE id=$1', [req.user.id]))
        .rows[0]
      const count = await usage(db, req.user.id, config.mode)
      return {
        mode: config.mode,
        model: config.mode === 'gemini' ? config.model : null,
        preferences: { ...defaults, ...settings.ai_preferences },
        limit: config.daily,
        remaining: Math.max(0, Math.min(config.daily - count.used, config.global - count.total)),
        chats: chats.slice(0, 40),
        more: chats.length > 40,
      }
    })
  )
  router.patch('/preferences', async (req, res) => {
    const data = preferences.parse(req.body)
    await pool.query('UPDATE users SET ai_preferences=$2 WHERE id=$1', [req.user.id, data])
    res.sendStatus(204)
  })
  router.get(
    '/audit',
    read(async (db, space, req) => {
      const before = cursor.optional().parse(req.query.before)
      const result = await db.query(
        'SELECT id,kind,outcome,affected,created_at FROM ai_audit WHERE workspace_id=$1 AND actor_id=$2 AND ($3::bigint IS NULL OR id<$3) ORDER BY id DESC LIMIT 31',
        [space.id, req.user.id, before]
      )
      return { entries: result.rows.slice(0, 30), more: result.rowCount > 30 }
    })
  )
  router.get(
    '/chats/:id',
    read(async (db, space, req) => {
      const chat = await owned(db, space, req.user, chatKey(req))
      const before = cursor.optional().parse(req.query.before)
      const rows = await db.query(
        `SELECT t.id,t.prompt,t.answer,t.kind,t.source,t.shared,t.created_at,
   CASE WHEN p.id IS NOT NULL THEN (to_jsonb(p)-'turn_id')||jsonb_build_object('expired',p.expires_at<=now()) END AS draft
   FROM ai_turns t LEFT JOIN ai_proposals p ON p.turn_id=t.id WHERE t.chat_id=$1 AND ($2::bigint IS NULL OR t.id<$2)
   ORDER BY t.id DESC LIMIT 21`,
        [chat.id, before]
      )
      return { chat, turns: rows.rows.slice(0, 20).reverse(), more: rows.rowCount > 20 }
    })
  )
  router.patch(
    '/chats/:id',
    read(async (db, space, req) => {
      const chat = await owned(db, space, req.user, chatKey(req))
      const { title } = z.strictObject({ title: z.string().trim().min(1).max(90) }).parse(req.body)
      await db.query('UPDATE ai_chats SET title=$2 WHERE id=$1', [chat.id, title])
      return { title }
    })
  )
  router.delete(
    '/chats/:id',
    read(async (db, space, req) => {
      const chat = await owned(db, space, req.user, chatKey(req))
      await db.query('DELETE FROM ai_chats WHERE id=$1', [chat.id])
      return { deleted: true }
    })
  )
  router.post(
    '/preview',
    read(async (db, space, req) => {
      const data = question.parse(req.body)
      if (config.mode === 'off' && !local(data.kind)) throw unavailable()
      const { input, review } = await prepare(db, space, req.user, data)
      return { input, review }
    })
  )
  router.post(
    '/generate',
    rateLimit({
      windowMs: 60000,
      limit: 60,
      keyGenerator: (req) => req.user.id,
      message: { error: 'Please wait before sending another request.' },
    }),
    (req, res) => respond(pool, config, req, res)
  )
  router.post('/proposals/:id', (req, res) => decide(pool, req, res))
  return router
}
