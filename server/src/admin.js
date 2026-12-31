import { Router } from 'express'
import { z } from 'zod'
import bcrypt from 'bcrypt'
import { rateLimit } from 'express-rate-limit'
import { transaction } from './database.js'
import { requireUser, id, problem } from './util.js'
import { cursor } from './notifications.js'
import { changed } from './spaces.js'

const reasons = z.enum(['spam', 'harassment', 'impersonation', 'other'])
const submission = z.strictObject({
  subject: id,
  category: reasons,
  details: z.string().trim().min(5, 'Describe what happened in at least five characters.').max(1200),
})
const moderate = z.strictObject({
  current: z.string().min(1).max(256),
  version: z.int().positive(),
  action: z.enum(['suspend', 'restore']),
  reason: z.enum([...reasons.options, 'appeal', 'mistake']),
})
const denied = () => problem(403, 'Platform administrator access required.')
const limit = (max) =>
  rateLimit({
    windowMs: 900000,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => req.user.id,
    message: { error: 'Please wait before trying again.' },
  })

async function audit(db, actor, subject, action, report = null, reason = null) {
  await db.query(
    'INSERT INTO platform_audit(actor,subject,action,report_id,reason) VALUES($1,$2,$3,$4,$5)',
    [actor, subject, action, report, reason]
  )
}
async function authorized(db, req) {
  const admin = await db.query(
    `SELECT 1 FROM users u JOIN session s ON s.sid=$3 AND s.sess->>'userId'=u.id::text
 WHERE u.id=$1 AND u.auth_version=$2 AND u.platform_admin AND NOT u.suspended AND s.expire>now()
 AND (s.sess->>'expires')::bigint>extract(epoch FROM now())*1000 FOR SHARE OF u`,
    [req.user.id, req.session.version, req.sessionID]
  )
  if (!admin.rowCount) throw denied()
}

async function submit(db, user, data) {
  // Require a relationship the reporter already sees. No history or message
  // identifiers are attached to the report, only the text deliberately submitted.
  const visible = await db.query(
    `SELECT 1 FROM users u WHERE u.id=$2 AND u.id<>$1 AND u.verified_at IS NOT NULL AND (
 EXISTS(SELECT 1 FROM friendships WHERE (sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1))
 OR EXISTS(SELECT 1 FROM blocks WHERE blocker=$1 AND blocked=$2)
 OR EXISTS(SELECT 1 FROM conversation_members a JOIN conversation_members b USING(conversation_id) WHERE a.user_id=$1 AND b.user_id=$2)
 OR EXISTS(SELECT 1 FROM workspace_members a JOIN workspace_members b USING(workspace_id) WHERE a.user_id=$1 AND b.user_id=$2)
 )`,
    [user, data.subject]
  )
  if (!visible.rowCount) throw problem(404, 'This person is unavailable.')
  const result = await db.query(
    `INSERT INTO abuse_reports(reporter,subject,category,details) VALUES($1,$2,$3,$4)
 ON CONFLICT DO NOTHING RETURNING id`,
    [user, data.subject, data.category, data.details]
  )
  if (!result.rowCount) throw problem(409, 'Your earlier report is still awaiting review.')
  return result.rows[0]
}
const fields = `u.id,u.username,u.platform_admin AS protected,u.suspended,u.moderation_version AS version`
async function page(db, sql, params) {
  const result = await db.query(sql + ' LIMIT 26', params)
  return { items: result.rows.slice(0, 25), more: result.rowCount > 25 }
}

export function adminRoutes(pool, config) {
  const router = Router()
  router.post('/reports', requireUser, limit(8), async (req, res) => {
    const data = submission.parse(req.body)
    res.status(201).json(await submit(pool, req.user.id, data))
  })
  router.use('/admin', requireUser, (req, res, next) => {
    if (!req.user.platformAdmin) throw denied()
    next()
  })
  router.get('/admin', async (req, res) => {
    const days = Number(z.enum(['7', '30']).default('7').parse(req.query.days))
    const result = await pool.query(
      `SELECT
   count(*) FILTER(WHERE verified_at IS NOT NULL)::int AS accounts,
   count(*) FILTER(WHERE verified_at>=now()-$1::interval)::int AS joined,
   count(*) FILTER(WHERE suspended)::int AS suspended,
   (SELECT count(*)::int FROM workspaces) AS workspaces,
   (SELECT count(*)::int FROM workspaces WHERE kind<>'personal') AS shared,
   (SELECT count(*)::int FROM abuse_reports WHERE state='open') AS reports,
   (SELECT count(*)::int FROM ai_usage WHERE created_at>=now()-$1::interval) AS requests,
   (SELECT count(*)::int FROM ai_usage WHERE created_at>=now()-$1::interval AND state='failed') AS failed,
   (SELECT count(*)::int FROM ai_usage WHERE created_at>=now()-$1::interval AND source='gemini') AS gemini
   FROM users`,
      [days + ' days']
    )
    res.json({
      ...result.rows[0],
      days,
      services: {
        ai: config.ai.mode,
        mail: config.mail,
        challenge: !config.turnstile ? 'off' : config.turnstile.testing ? 'test' : 'configured',
        live: !!req.app.locals.live,
        waiting: pool.waitingCount,
        connections: pool.totalCount,
        maximum: config.poolMax,
      },
      errors: req.app.locals.health,
      uptime: Math.floor(process.uptime()),
    })
  })
  router.get('/admin/accounts', async (req, res) => {
    const { q, after } = z
      .strictObject({
        q: z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9_]{0,24}$/)
          .default(''),
        after: z
          .string()
          .regex(/^[a-z0-9_]{3,24}$/)
          .optional(),
      })
      .parse(req.query)
    res.json(
      await page(
        pool,
        `SELECT ${fields} FROM users u WHERE verified_at IS NOT NULL
   AND starts_with(username,$1) AND ($2::text IS NULL OR username>$2) ORDER BY username`,
        [q, after]
      )
    )
  })
  router.get('/admin/reports', async (req, res) => {
    const { before, state } = z
      .strictObject({ before: cursor.optional(), state: z.enum(['open', 'closed']).default('open') })
      .parse(req.query)
    res.json(
      await page(
        pool,
        `SELECT r.id,r.category,r.created_at,r.state,u.username FROM abuse_reports r JOIN users u ON u.id=r.subject
   WHERE (r.state='open')=$1 AND ($2::bigint IS NULL OR r.id<$2) ORDER BY r.id DESC`,
        [state === 'open', before]
      )
    )
  })
  router.post('/admin/reports/:id/review', async (req, res) => {
    const key = cursor.parse(req.params.id)
    const result = await transaction(pool, async (db) => {
      await authorized(db, req)
      const row = (
        await db.query(
          `SELECT r.id,r.details,r.category,r.created_at,r.state,
    json_build_object('id',u.id,'username',u.username,'protected',u.platform_admin,'suspended',u.suspended,'version',u.moderation_version) AS account
    FROM abuse_reports r JOIN users u ON u.id=r.subject WHERE r.id=$1 AND r.state='open' FOR SHARE OF r`,
          [key]
        )
      ).rows[0]
      if (!row) throw changed()
      await audit(db, req.user.id, row.account.id, 'review', key)
      return row
    })
    res.json(result)
  })
  router.patch('/admin/reports/:id', async (req, res) => {
    const { action } = z.strictObject({ action: z.enum(['resolved', 'dismissed']) }).parse(req.body)
    const key = cursor.parse(req.params.id)
    await transaction(pool, async (db) => {
      await authorized(db, req)
      const row = (
        await db.query(
          `UPDATE abuse_reports SET state=$2,closed_at=now(),details=''
     WHERE id=$1 AND state='open' RETURNING subject,category`,
          [key, action]
        )
      ).rows[0]
      if (!row) throw changed()
      await audit(db, req.user.id, row.subject, action, key, row.category)
    })
    res.sendStatus(204)
  })
  router.patch('/admin/accounts/:id', limit(10), async (req, res) => {
    const target = id.parse(req.params.id)
    const data = moderate.parse(req.body)
    const suspend = data.action === 'suspend'
    if (target === req.user.id) throw denied()
    if (suspend && !reasons.options.includes(data.reason))
      throw problem(400, 'Choose a suspension reason.')
    const admin = (
      await pool.query('SELECT password_hash FROM users WHERE id=$1 AND platform_admin', [req.user.id])
    ).rows[0]
    if (
      !admin ||
      Buffer.byteLength(data.current) > 72 ||
      !(await bcrypt.compare(data.current, admin.password_hash))
    )
      throw problem(403, 'Check your current password.')
    await transaction(pool, async (db) => {
      await authorized(db, req)
      const result = await db.query(
        `UPDATE users SET suspended=$2,moderation_version=moderation_version+1,
     auth_version=auth_version+1,updated_at=now() WHERE id=$1 AND verified_at IS NOT NULL
     AND suspended<>$2 AND moderation_version=$3 AND NOT platform_admin RETURNING id`,
        [target, suspend, data.version]
      )
      if (!result.rowCount) throw changed()
      await db.query("DELETE FROM session WHERE sess->>'userId'=$1", [target])
      await db.query('DELETE FROM account_tokens WHERE user_id=$1', [target])
      await audit(db, req.user.id, target, data.action, null, data.reason)
    })
    req.app.locals.live?.account(target)
    res.sendStatus(204)
  })
  router.get('/admin/audit', async (req, res) => {
    const before = cursor.optional().parse(req.query.before)
    res.json(
      await page(
        pool,
        `SELECT a.id,a.action,a.reason,a.created_at,a.report_id,
     p.username AS actor,u.username AS subject FROM platform_audit a
     LEFT JOIN users p ON p.id=a.actor LEFT JOIN users u ON u.id=a.subject
     WHERE ($1::bigint IS NULL OR a.id<$1) ORDER BY a.id DESC`,
        [before]
      )
    )
  })
  return router
}
