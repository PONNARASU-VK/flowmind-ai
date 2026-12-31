import { progressRoutes, goalsFor } from './progress.js'
import { focusRoutes, focusSummary } from './focus.js'
import { analyticsRoutes } from './analytics.js'
import { Router } from 'express'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { problem, id } from './util.js'
import { scoped, changed } from './spaces.js'
import { title, version, projectRoutes } from './projects.js'
import { noteRoutes } from './notes.js'
import { taskRoutes, taskColumns, moment, reminder, repeats, advance } from './tasks.js'

const event = z.strictObject({
  title,
  startsAt: moment,
  endsAt: moment,
  location: z.string().trim().max(120).default(''),
  category: z.enum(['event', 'study']).default('event'),
  reminder,
})

export async function saveEvent(db, space, req) {
  const editing = !!req.params.id
  const schema = editing
    ? event.extend({ version })
    : event.extend({ recurrence: repeats, count: z.number().int().min(1).max(52).default(1) })
  const data = schema.parse(req.body)
  const key = editing ? id.parse(req.params.id) : null
  const count = editing || data.recurrence === 'none' ? 1 : data.count
  if (!editing && data.recurrence !== 'none' && count < 2)
    throw problem(400, 'Choose at least two occurrences.')
  const zone = req.user.timezone
  const start = DateTime.fromISO(data.startsAt, { zone }),
    end = DateTime.fromISO(data.endsAt, { zone })
  if (end <= start) throw problem(400, 'Choose an end time after the start.')
  const series = count > 1 ? crypto.randomUUID() : null
  let item
  for (let i = 0; i < count; i++) {
    const begins = advance(start, data.recurrence, i)
    const ends = begins.plus({ milliseconds: end - start })
    const args = [
      space.id,
      data.title,
      begins.toJSDate(),
      ends.toJSDate(),
      data.location,
      data.category,
      data.reminder,
    ]
    const conflict = await db.query(
      'SELECT 1 FROM events WHERE workspace_id=$1 AND starts_at<$3 AND ends_at>$2 AND id IS DISTINCT FROM $4',
      [space.id, args[2], args[3], key]
    )
    if (conflict.rowCount)
      throw problem(409, 'Another event overlaps this time. Choose a different time.')
    const saved = editing
      ? await db.query(
          `UPDATE events SET title=$2,starts_at=$3,ends_at=$4,location=$5,category=$6,reminder=$7,
       version=version+1 WHERE workspace_id=$1 AND id=$8 AND version=$9 RETURNING *`,
          [...args, key, data.version]
        )
      : await db.query(
          `INSERT INTO events(workspace_id,title,starts_at,ends_at,location,category,reminder,series_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [...args, series]
        )
    if (!saved.rowCount) throw changed()
    item ??= saved.rows[0]
  }
  return { item, count }
}

export function plannerRoutes(pool) {
  const router = Router()
  progressRoutes(router, pool)
  focusRoutes(router, pool)
  analyticsRoutes(router, pool)
  projectRoutes(router, pool)
  taskRoutes(router, pool)
  noteRoutes(router, pool)
  router.get(
    '/plan',
    scoped(pool, 'read', async (db, space, req) => {
      async function rows(sql) {
        return (await db.query(sql, [space.id])).rows
      }
      const members =
        await rows(`SELECT u.id,u.username,u.full_name AS "fullName",u.avatar,m.role FROM workspace_members m
    JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY (m.role='owner') DESC,u.username`)
      const outgoing = ['owner', 'admin'].includes(space.role)
        ? await rows(`SELECT i.id,i.role,u.username,i.expires_at FROM workspace_invites i
    JOIN users u ON u.id=i.recipient WHERE i.workspace_id=$1 AND expires_at>now() ORDER BY expires_at`)
        : []
      const projects =
        await rows(`SELECT p.*,to_char(starts_on,'YYYY-MM-DD') AS starts_on,to_char(deadline,'YYYY-MM-DD') AS deadline
   FROM projects p WHERE workspace_id=$1 ORDER BY created_at DESC`)
      const tasks = await rows(
        `SELECT ${taskColumns} FROM tasks t WHERE workspace_id=$1 ORDER BY position,created_at,id`
      )
      const events = await rows('SELECT * FROM events WHERE workspace_id=$1 ORDER BY starts_at,id')
      const activity = await rows(`SELECT a.id,a.project_id,a.task_id,a.created_at,u.username,
        CASE WHEN a.comment THEN 'Posted a comment' ELSE a.message END AS message
        FROM work_activity a LEFT JOIN users u ON u.id=a.author_id
        WHERE a.workspace_id=$1 ORDER BY a.id DESC LIMIT 4`)
      const goals = await goalsFor(db, space, req.user)
      const focus = await focusSummary(db, space, req.user)
      return { space, members, outgoing, projects, tasks, events, activity, goals, focus }
    })
  )
  // Keep the original day API available for existing clients.
  router.get(
    '/dashboard',
    scoped(pool, 'read', async (db, space, req) => {
      const zone = req.user.timezone
      const date = DateTime.fromISO(
        z.iso.date().optional().parse(req.query.date) || DateTime.now().setZone(zone).toISODate(),
        { zone }
      )
      if (!date.isValid) throw problem(400, 'Unknown date.')
      const from = date.startOf('day'),
        to = from.plus({ days: 1 })
      const values = [space.id, from.toJSDate(), to.toJSDate()]
      const active = `SELECT t.* FROM tasks t WHERE workspace_id=$1 AND NOT archived AND NOT EXISTS
   (SELECT 1 FROM projects p WHERE p.workspace_id=t.workspace_id AND p.id=t.project_id AND p.archived)`
      const tasks = await db.query(
        active + ' AND due_at>=$2 AND due_at<$3 ORDER BY completed_at NULLS FIRST,due_at,id',
        values
      )
      const events = await db.query(
        'SELECT * FROM events WHERE workspace_id=$1 AND ends_at>$2 AND starts_at<$3 ORDER BY starts_at,id',
        values
      )
      const backlog = await db.query(
        active + ' AND completed_at IS NULL AND due_at<$2 ORDER BY due_at',
        values.slice(0, 2)
      )
      const upcoming = await db.query(
        active + ' AND completed_at IS NULL AND due_at>=$2 ORDER BY due_at LIMIT 5',
        [space.id, values[2]]
      )
      return {
        date: date.toISODate(),
        workspace: space.name,
        tasks: tasks.rows,
        events: events.rows,
        backlog: backlog.rows,
        upcoming: upcoming.rows,
      }
    })
  )
  router.post('/calendar', scoped(pool, 'write', saveEvent, 201))
  router.put('/calendar/:id', scoped(pool, 'write', saveEvent))
  router.delete(
    '/calendar/:id',
    scoped(
      pool,
      'write',
      async (db, space, req) => {
        const data = z.strictObject({ version, series: z.boolean().optional() }).parse(req.body)
        const result = await db.query(
          'DELETE FROM events WHERE workspace_id=$1 AND id=$2 AND version=$3 RETURNING series_id',
          [space.id, id.parse(req.params.id), data.version]
        )
        if (!result.rowCount) throw changed()
        if (data.series && result.rows[0].series_id)
          await db.query('DELETE FROM events WHERE workspace_id=$1 AND series_id=$2', [
            space.id,
            result.rows[0].series_id,
          ])
      },
      204
    )
  )
  return router
}
