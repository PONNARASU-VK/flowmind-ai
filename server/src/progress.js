import { DateTime } from 'luxon'
import { z } from 'zod'
import { id, problem } from './util.js'
import { scoped, changed } from './spaces.js'
import { activeProject, title, version } from './projects.js'

const date = z.iso.date().refine((s) => s >= '0001-01-01', 'Choose a valid date.')
const goal = z.strictObject({
  title,
  kind: z.enum(['learning', 'personal', 'project']),
  projectId: id.nullable().default(null),
  target: z.int().min(1).max(1000000),
  progress: z.int().min(0).default(0),
  unit: z.string().trim().min(1).max(32),
  deadline: date.nullable().default(null),
  milestones: z
    .array(z.strictObject({ title, done: z.boolean() }))
    .max(40)
    .default([]),
})
const habit = z.strictObject({
  title,
  frequency: z.enum(['daily', 'weekly']),
  startsOn: date.optional(),
})
const localDay = (user) => DateTime.now().setZone(user.timezone).toISODate()

export async function goalsFor(db, space, user) {
  return (
    await db.query(
      `SELECT g.id,title,kind,project_id AS "projectId",target,progress,unit,
    to_char(deadline,'YYYY-MM-DD') AS deadline,milestones,version
    FROM goals g WHERE workspace_id=$1 AND user_id=$2
    ORDER BY (progress=target),deadline NULLS LAST,created_at DESC`,
      [space.id, user.id]
    )
  ).rows
}

// Do date-only math at UTC midnight. A day remains one calendar date across DST.
export function periodFor(day, frequency) {
  return frequency === 'weekly'
    ? DateTime.fromISO(day, { zone: 'utc' }).startOf('week').toISODate()
    : day
}
export function insight(row, today, from) {
  const weekly = row.frequency === 'weekly'
  const step = weekly ? 7 : 1
  const first = periodFor(row.startsOn, row.frequency)
  const current = periodFor(today, row.frequency)
  const since = [first, periodFor(from, row.frequency)].sort()[1]
  const logged = new Set(row.logs.filter((d) => d >= first && d <= current))
  const periods = Math.max(
    0,
    1 + Math.round((Date.parse(current) - Date.parse(since)) / (step * 86400000))
  )
  let streak = 0
  let cursor = DateTime.fromISO(current, { zone: 'utc' })
  // An unfinished current period doesn't break yesterday's streak.
  if (!logged.has(current)) cursor = cursor.minus({ days: step })
  while (logged.has(cursor.toISODate())) {
    streak++
    cursor = cursor.minus({ days: step })
  }
  return { first, current, streak, periods, done: [...logged].filter((d) => d >= since).length }
}
export async function habitsFor(db, space, user, today, from) {
  const rows = await db.query(
    `SELECT h.id,h.title,h.frequency,to_char(h.starts_on,'YYYY-MM-DD') AS "startsOn",h.version,
    ARRAY(SELECT to_char(period,'YYYY-MM-DD') FROM habit_logs l WHERE habit_id=h.id ORDER BY period) AS logs
    FROM habits h WHERE h.workspace_id=$1 AND h.user_id=$2 ORDER BY h.frequency,h.created_at`,
    [space.id, user.id]
  )
  return rows.rows.map((row) => ({ ...row, ...insight(row, today, from) }))
}

async function saveGoal(db, space, req) {
  const editing = !!req.params.id
  const data = (editing ? goal.extend({ version }) : goal).parse(req.body)
  if (data.progress > data.target) throw problem(400, 'Progress cannot exceed the target.')
  if (data.kind !== 'project' && data.projectId)
    throw problem(400, 'Only project goals can link a project.')
  if (data.projectId) await activeProject(db, space.id, data.projectId)
  const args = [
    space.id,
    req.user.id,
    data.title,
    data.kind,
    data.projectId,
    data.target,
    data.progress,
    data.unit,
    data.deadline,
    JSON.stringify(data.milestones),
  ]
  const result = editing
    ? await db.query(
        `UPDATE goals SET title=$3,kind=$4,project_id=$5,target=$6,progress=$7,unit=$8,deadline=$9,milestones=$10,version=version+1
    WHERE workspace_id=$1 AND user_id=$2 AND id=$11 AND version=$12 RETURNING id,version`,
        [...args, id.parse(req.params.id), data.version]
      )
    : await db.query(
        `INSERT INTO goals(workspace_id,user_id,title,kind,project_id,target,progress,unit,deadline,milestones)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,version`,
        args
      )
  if (!result.rowCount) throw changed()
  return { item: result.rows[0] }
}

export function progressRoutes(router, pool) {
  router.get(
    '/goals',
    scoped(pool, 'read', async (db, space, req) => ({ goals: await goalsFor(db, space, req.user) }))
  )
  router.post('/goals', scoped(pool, 'private', saveGoal, 201))
  router.put('/goals/:id', scoped(pool, 'private', saveGoal))
  for (const table of ['habits', 'goals']) {
    router.delete(
      '/' + table + '/:id',
      scoped(
        pool,
        'private',
        async (db, space, req) => {
          const { version: v } = z.strictObject({ version }).parse(req.body)
          const result = await db.query(
            `DELETE FROM ${table} WHERE workspace_id=$1 AND user_id=$2 AND id=$3 AND version=$4`,
            [space.id, req.user.id, id.parse(req.params.id), v]
          )
          if (!result.rowCount) throw changed()
        },
        204
      )
    )
  }
  router.get(
    '/habits',
    scoped(pool, 'read', async (db, space, req) => {
      const today = localDay(req.user)
      const from = DateTime.fromISO(today, { zone: 'utc' }).minus({ days: 27 }).toISODate()
      return { today, habits: await habitsFor(db, space, req.user, today, from) }
    })
  )
  router.post(
    '/habits',
    scoped(
      pool,
      'private',
      async (db, space, req) => {
        const data = habit.parse(req.body)
        const today = localDay(req.user)
        const start = data.startsOn || today
        if (start > today) throw problem(400, 'Choose today or an earlier start date.')
        const result = await db.query(
          `INSERT INTO habits(workspace_id,user_id,title,frequency,starts_on)
       VALUES($1,$2,$3,$4,$5) RETURNING id,version`,
          [space.id, req.user.id, data.title, data.frequency, start]
        )
        return { item: result.rows[0] }
      },
      201
    )
  )
  router.put(
    '/habits/:id',
    scoped(pool, 'private', async (db, space, req) => {
      const data = z.strictObject({ title, version }).parse(req.body)
      const result = await db.query(
        `UPDATE habits SET title=$5,version=version+1
      WHERE workspace_id=$1 AND user_id=$2 AND id=$3 AND version=$4 RETURNING id,version`,
        [space.id, req.user.id, id.parse(req.params.id), data.version, data.title]
      )
      if (!result.rowCount) throw changed()
      return { item: result.rows[0] }
    })
  )
  router.put(
    '/habits/:id/log',
    scoped(
      pool,
      'private',
      async (db, space, req) => {
        const data = z.strictObject({ date, done: z.boolean(), version }).parse(req.body)
        const key = id.parse(req.params.id)
        const row = (
          await db.query(
            `SELECT frequency,to_char(starts_on,'YYYY-MM-DD') AS start,version FROM habits
      WHERE workspace_id=$1 AND user_id=$2 AND id=$3 FOR UPDATE`,
            [space.id, req.user.id, key]
          )
        ).rows[0]
        if (!row) throw changed()
        const day = periodFor(data.date, row.frequency)
        if (data.date > localDay(req.user) || day < periodFor(row.start, row.frequency))
          throw problem(400, 'Choose a period between the first habit period and today.')
        const prior =
          (await db.query('SELECT 1 FROM habit_logs WHERE habit_id=$1 AND period=$2', [key, day]))
            .rowCount > 0
        if (prior === data.done) return
        if (row.version !== data.version) throw changed()
        if (data.done)
          await db.query('INSERT INTO habit_logs(habit_id,period) VALUES($1,$2)', [key, day])
        else await db.query('DELETE FROM habit_logs WHERE habit_id=$1 AND period=$2', [key, day])
        await db.query('UPDATE habits SET version=version+1 WHERE id=$1', [key])
      },
      204
    )
  )
}
