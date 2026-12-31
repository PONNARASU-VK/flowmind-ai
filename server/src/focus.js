import { DateTime } from 'luxon'
import { z } from 'zod'
import { id, problem } from './util.js'
import { scoped, changed } from './spaces.js'
import { version } from './projects.js'

const start = z.strictObject({
  mode: z.enum(['focus', 'short', 'long']),
  duration: z.int().min(1).max(180),
  taskId: id.nullable().default(null),
  quiet: z.boolean().default(false),
})
const update = z.strictObject({ version, action: z.enum(['pause', 'resume', 'reset', 'quiet']) })
const key = z.string().regex(/^[1-9][0-9]{0,17}$/)

export function durationIn(segments, from, to) {
  return segments.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0)
}
export function sessionView(row, now) {
  const end = row.segments.at(-1)[1]
  const elapsed = durationIn(row.segments, 0, now)
  const state = row.state === 'running' && now >= end ? 'completed' : row.state
  return {
    id: row.id,
    taskId: row.task_id,
    title: row.title,
    mode: row.mode,
    quiet: row.quiet,
    duration: row.duration,
    started: row.segments[0][0],
    end,
    elapsed,
    state,
    version: row.version,
  }
}
export async function focusRange(db, space, user, from) {
  return (
    await db.query(
      `SELECT * FROM focus_sessions WHERE workspace_id=$1 AND user_id=$2
    AND mode='focus' AND last_end>=$3`,
      [space.id, user.id, from.toJSDate()]
    )
  ).rows
}

export async function focusSummary(db, space, user) {
  const now = Date.now()
  const today = DateTime.fromMillis(now, { zone: user.timezone }).startOf('day')
  const active = (
    await db.query(
      `SELECT s.*,t.title FROM focus_sessions s LEFT JOIN tasks t
    ON t.workspace_id=s.workspace_id AND t.id=s.task_id WHERE s.user_id=$1 AND s.state IN ('paused','running')`,
      [user.id]
    )
  ).rows[0]
  const latest = active && sessionView(active, now)
  const current = latest && latest.state !== 'completed' ? latest : null
  const mine = active?.workspace_id === space.id
  const rows = await focusRange(db, space, user, today)
  let completed = 0,
    elapsed = 0
  for (const row of rows) {
    elapsed += durationIn(row.segments, today.toMillis(), now)
    if (sessionView(row, now).state === 'completed') completed++
  }
  return {
    now,
    elapsed,
    completed,
    current: mine ? current : null,
    other: !mine && current ? active.workspace_id : null,
    runningUntil: current?.state === 'running' ? current.end : null,
    remainingQuiet:
      current?.quiet && current.mode === 'focus' && current.state === 'running' ? current.end : null,
  }
}

async function startTimer(db, space, req) {
  const data = start.parse(req.body)
  if (data.taskId) {
    const task = await db.query(
      `SELECT 1 FROM tasks t WHERE workspace_id=$1 AND id=$2 AND NOT archived AND completed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.id=t.project_id AND p.archived)`,
      [space.id, data.taskId]
    )
    if (!task.rowCount || data.mode !== 'focus')
      throw problem(409, 'Choose an open task in this workspace.')
  }
  // A person can have only one clock, including across tabs and workspaces.
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,5))', [req.user.id])
  const now = Date.now()
  await db.query(
    `UPDATE focus_sessions SET state='completed' WHERE user_id=$1
    AND state='running' AND last_end<=$2`,
    [req.user.id, new Date(now)]
  )
  const pending = await db.query(
    `SELECT 1 FROM focus_sessions WHERE user_id=$1 AND state IN ('running','paused')`,
    [req.user.id]
  )
  if (pending.rowCount) throw problem(409, 'Finish or reset your current timer first.')
  const end = now + data.duration * 60000
  const row = (
    await db.query(
      `INSERT INTO focus_sessions(workspace_id,user_id,task_id,mode,duration,quiet,state,segments,last_end)
    VALUES($1,$2,$3,$4,$5,$6,'running',$7,$8) RETURNING *`,
      [
        space.id,
        req.user.id,
        data.taskId,
        data.mode,
        data.duration,
        data.quiet,
        JSON.stringify([[now, end]]),
        new Date(end),
      ]
    )
  ).rows[0]
  return { item: sessionView(row, now) }
}
async function controlTimer(db, space, req) {
  const data = update.parse(req.body)
  const row = (
    await db.query(
      `SELECT * FROM focus_sessions WHERE workspace_id=$1 AND user_id=$2 AND id=$3 AND version=$4 FOR UPDATE`,
      [space.id, req.user.id, key.parse(req.params.id), data.version]
    )
  ).rows[0]
  if (!row) throw changed()
  const now = Date.now()
  const { state, elapsed } = sessionView(row, now)
  if (!['running', 'paused'].includes(state)) throw changed()
  const { segments } = row
  if (data.action === 'quiet') row.quiet = !row.quiet
  else if (data.action === 'resume') {
    if (state !== 'paused') throw changed()
    segments.push([now, now + row.duration * 60000 - elapsed])
    row.state = 'running'
  } else {
    if (state === 'running') segments.at(-1)[1] = Math.max(segments.at(-1)[0], now)
    else if (data.action === 'pause') throw changed()
    row.state = data.action === 'pause' ? 'paused' : 'reset'
  }
  const saved = await db.query(
    `UPDATE focus_sessions SET state=$2,segments=$3,last_end=$4,quiet=$5,version=version+1
    WHERE id=$1 RETURNING *`,
    [row.id, row.state, JSON.stringify(segments), new Date(segments.at(-1)[1]), row.quiet]
  )
  return { item: sessionView(saved.rows[0], now) }
}
export function focusRoutes(router, pool) {
  router.get(
    '/focus',
    scoped(pool, 'read', async (db, space, req) => {
      const before = key.optional().parse(req.query.before)
      const rows = (
        await db.query(
          `SELECT s.*,t.title FROM focus_sessions s LEFT JOIN tasks t
      ON t.workspace_id=s.workspace_id AND t.id=s.task_id WHERE s.workspace_id=$1 AND s.user_id=$2
      AND ($3::bigint IS NULL OR s.id<$3) ORDER BY s.id DESC LIMIT 21`,
          [space.id, req.user.id, before]
        )
      ).rows
      const summary = await focusSummary(db, space, req.user)
      return {
        ...summary,
        history: rows.slice(0, 20).map((r) => sessionView(r, summary.now)),
        more: rows.length > 20,
      }
    })
  )
  router.post('/focus', scoped(pool, 'private', startTimer, 201))
  router.patch('/focus/:id', scoped(pool, 'private', controlTimer))
}
