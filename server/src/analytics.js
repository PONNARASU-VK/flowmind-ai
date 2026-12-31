import { DateTime } from 'luxon'
import { z } from 'zod'
import { scoped } from './spaces.js'
import { goalsFor, habitsFor } from './progress.js'
import { focusRange, durationIn } from './focus.js'

const rate = (n, total) => (total ? Math.round((n / total) * 100) : null)
function tally(rows, now) {
  const done = rows.filter((t) => t.completed_at).length
  return {
    total: rows.length,
    done,
    open: rows.length - done,
    overdue: rows.filter((t) => !t.completed_at && t.due_at < now).length,
    completion: rate(done, rows.length),
  }
}

function overview(tasks, projects, now, days, from, previous) {
  const finished = tasks.filter((t) => t.completed_at && t.completed_at <= now)
  const inRange = finished.filter((t) => t.completed_at >= from)
  const prior = finished.filter((t) => t.completed_at >= previous && t.completed_at < from).length
  const onTime = inRange.filter((t) => t.completed_at <= t.due_at).length
  const daily = Array.from({ length: days }, (_, index) => ({
    date: from.plus({ days: index }).toISODate(),
    done: 0,
  }))
  const byDate = new Map(daily.map((r) => [r.date, r]))
  for (const row of inRange) {
    const key = DateTime.fromJSDate(row.completed_at, { zone: now.zone }).toISODate()
    byDate.get(key).done++
  }
  const since = (unit) => finished.filter((t) => t.completed_at >= now.startOf(unit)).length
  const grouped = new Map()
  for (const task of tasks) {
    if (!grouped.has(task.project_id)) grouped.set(task.project_id, [])
    grouped.get(task.project_id).push(task)
  }
  return {
    ...tally(tasks, now),
    completed: inRange.length,
    prior,
    onTime,
    onTimeRate: rate(onTime, inRange.length),
    today: since('day'),
    week: since('week'),
    month: since('month'),
    daily,
    dueSoon: tasks.filter(
      (t) => !t.completed_at && t.due_at >= now && t.due_at < now.plus({ hours: 48 })
    ).length,
    projects: projects.map((p) => ({ ...p, ...tally(grouped.get(p.id) || [], now) })),
  }
}

export async function analytics(db, space, user, days) {
  const now = DateTime.now().setZone(user.timezone)
  const from = now.startOf('day').minus({ days: days - 1 }),
    previous = from.minus({ days })
  const tasks = (
    await db.query(
      `SELECT t.project_id,t.completed_at,t.due_at,
    ARRAY(SELECT user_id FROM task_assignees a WHERE a.workspace_id=t.workspace_id AND a.task_id=t.id) AS assignees
    FROM tasks t WHERE t.workspace_id=$1 AND NOT t.archived
    AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.id=t.project_id AND p.archived)`,
      [space.id]
    )
  ).rows
  const projects = (
    await db.query(
      `SELECT id,name,status FROM projects WHERE workspace_id=$1 AND NOT archived ORDER BY name`,
      [space.id]
    )
  ).rows
  const people = (
    await db.query(
      `SELECT u.id,u.username FROM users u JOIN workspace_members m ON m.user_id=u.id
    WHERE m.workspace_id=$1 ORDER BY u.username`,
      [space.id]
    )
  ).rows
  const mine = space.kind === 'personal' ? tasks : tasks.filter((t) => t.assignees.includes(user.id))
  const team = overview(tasks, projects, now, days, from, previous)
  const personal = overview(mine, projects, now, days, from, previous)
  const assignments = new Map(people.map((p) => [p.id, []]))
  assignments.set(null, [])
  for (const task of tasks)
    for (const member of task.assignees.length ? task.assignees : [null])
      assignments.get(member).push(task)
  const workload = [...people, { id: null, username: null }].map((p) => ({
    ...p,
    ...tally(assignments.get(p.id), now),
  }))
  const sessions = await focusRange(db, space, user, previous)
  const sumTime = (a, b) => sessions.reduce((sum, s) => sum + durationIn(s.segments, +a, +b), 0)
  const focusMs = sumTime(from, now),
    priorFocusMs = sumTime(previous, from)
  for (const [i, entry] of personal.daily.entries()) {
    const start = from.plus({ days: i })
    entry.focusMs = sumTime(start, Math.min(+now, +start.plus({ days: 1 })))
  }
  const goals = await goalsFor(db, space, user)
  const habits = (await habitsFor(db, space, user, now.toISODate(), from.toISODate())).map(
    ({ id, title, frequency, streak, done, periods }) => ({
      id,
      title,
      frequency,
      streak,
      done,
      periods,
    })
  )
  const periods = habits.reduce((s, h) => s + h.periods, 0)
  const checked = habits.reduce((s, h) => s + h.done, 0)
  return {
    days,
    from: from.toISODate(),
    to: now.toISODate(),
    zone: user.timezone,
    team,
    personal,
    workload,
    activeProjects: projects.filter((p) => p.status === 'active').length,
    focusMs,
    priorFocusMs,
    goals,
    habits,
    periods,
    checked,
    consistency: rate(checked, periods),
  }
}

export function analyticsRoutes(router, pool) {
  router.get(
    '/analytics',
    scoped(pool, 'read', async (db, space, req) => {
      const days = Number(z.enum(['7', '30', '90']).default('7').parse(req.query.days))
      return analytics(db, space, req.user, days)
    })
  )
}
