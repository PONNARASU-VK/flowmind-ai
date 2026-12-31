import { taskAlerts } from './notifications.js'
import { z } from 'zod'
import { DateTime } from 'luxon'
import { id, problem } from './util.js'
import { scoped, changed } from './spaces.js'
import { title, version, labels, activeProject, record } from './projects.js'

export const repeats = z.enum(['none', 'daily', 'weekly', 'monthly']).default('none')
export const reminder = z.number().int().min(0).max(10080).nullable().default(null)
export const moment = z.iso.datetime({ offset: true })
export function advance(time, repeat, count = 1) {
  const unit = { daily: 'days', weekly: 'weeks', monthly: 'months' }[repeat]
  return unit ? time.plus({ [unit]: count }) : time
}
const status = z.enum(['todo', 'doing', 'review', 'done'])
const checklist = z
  .array(z.strictObject({ title, done: z.boolean(), type: z.enum(['subtask', 'check']) }))
  .max(60)
const task = z.strictObject({
  title,
  dueAt: moment,
  completed: z.boolean().optional(),
  status: status.optional(),
  projectId: id.nullable().default(null),
  priority: z.enum(['low', 'medium', 'high']).default('medium'),
  description: z.string().trim().max(3000).default(''),
  startsOn: z.iso.date().nullable().default(null),
  category: z.string().trim().max(50).default(''),
  labels,
  checklist: checklist.default([]),
  assignees: z.array(id).max(30).default([]),
  reminder,
  recurrence: repeats,
  archived: z.boolean().default(false),
  requestId: id.optional(),
})
const move = z.strictObject({ version, status, beforeId: id.nullable().default(null) })
export const taskColumns = `t.*,to_char(t.starts_on,'YYYY-MM-DD') AS starts_on,
 ARRAY(SELECT a.user_id FROM task_assignees a WHERE a.workspace_id=t.workspace_id AND a.task_id=t.id) AS assignees`
async function getTask(db, spaceId, key, expected) {
  const row = (
    await db.query(
      `SELECT ${taskColumns} FROM tasks t WHERE workspace_id=$1 AND id=$2 AND version=$3`,
      [spaceId, key, expected]
    )
  ).rows[0]
  if (!row) throw changed()
  await activeProject(db, spaceId, row.project_id)
  return row
}
async function assign(db, spaceId, taskId, people) {
  const unique = [...new Set(people)]
  await db.query('DELETE FROM task_assignees WHERE workspace_id=$1 AND task_id=$2', [spaceId, taskId])
  if (!unique.length) return
  const inserted = await db.query(
    `INSERT INTO task_assignees SELECT workspace_id,$2,user_id
   FROM workspace_members WHERE workspace_id=$1 AND user_id=ANY($3::uuid[])`,
    [spaceId, taskId, unique]
  )
  if (inserted.rowCount !== unique.length) throw problem(400, 'Choose current workspace members only.')
}
async function addTask(db, spaceId, p, zone) {
  const result = await db.query(
    `INSERT INTO tasks(workspace_id,title,due_at,status,completed_at,priority,
   project_id,description,starts_on,category,labels,checklist,reminder,recurrence,recurrence_zone,archived,request_id,position)
   VALUES($1,$2,$3,$4,CASE WHEN $4='done' THEN now() END,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
   (SELECT coalesce(max(position),0)+1 FROM tasks WHERE workspace_id=$1))
   ON CONFLICT (workspace_id,request_id) DO NOTHING RETURNING *`,
    [...values(spaceId, p, zone), p.requestId]
  )
  if (!result.rowCount) throw problem(409, 'This task has already been submitted. Refresh to see it.')
  const item = result.rows[0]
  await assign(db, spaceId, item.id, p.assignees)
  return item
}
function values(spaceId, p, zone) {
  return [
    spaceId,
    p.title,
    p.dueAt,
    p.status,
    p.priority,
    p.projectId,
    p.description,
    p.startsOn,
    p.category,
    p.labels,
    JSON.stringify(p.checklist),
    p.reminder,
    p.recurrence,
    zone,
    p.archived,
  ]
}
async function followUp(db, row, userId) {
  if (row.status !== 'done' || row.recurrence === 'none' || row.next_created || row.archived) return
  const zone = row.recurrence_zone
  const due = advance(DateTime.fromJSDate(row.due_at, { zone }), row.recurrence)
  const start = row.starts_on
    ? advance(DateTime.fromJSDate(row.starts_on, { zone: 'utc' }), row.recurrence).toISODate()
    : null
  const members = await db.query(
    'SELECT user_id FROM task_assignees WHERE workspace_id=$1 AND task_id=$2',
    [row.workspace_id, row.id]
  )
  const next = await addTask(
    db,
    row.workspace_id,
    {
      title: row.title,
      status: 'todo',
      priority: row.priority,
      dueAt: due.toISO(),
      startsOn: start,
      projectId: row.project_id,
      description: row.description,
      category: row.category,
      labels: row.labels,
      reminder: row.reminder,
      checklist: row.checklist.map((c) => ({ ...c, done: false })),
      recurrence: row.recurrence,
      archived: false,
      assignees: members.rows.map((r) => r.user_id),
    },
    zone
  )
  await db.query('UPDATE tasks SET next_created=true WHERE workspace_id=$1 AND id=$2', [
    row.workspace_id,
    row.id,
  ])
  row.next_created = true
  await record(
    db,
    row.workspace_id,
    userId,
    row.project_id,
    next.id,
    'Scheduled next occurrence of ' + row.title
  )
}

export async function saveTask(db, space, req) {
  const editing = !!req.params.id
  const p = (editing ? task.extend({ version }) : task).parse(req.body)
  if (p.status && p.completed !== undefined && (p.status === 'done') !== p.completed)
    throw problem(400, 'Completion must match the selected status.')
  p.status ??= p.completed ? 'done' : 'todo'
  if (p.startsOn && p.startsOn > DateTime.fromISO(p.dueAt, { zone: req.user.timezone }).toISODate())
    throw problem(400, 'Choose a start date on or before the due date.')
  await activeProject(db, space.id, p.projectId)
  let item, previous
  if (editing) {
    previous = await getTask(db, space.id, id.parse(req.params.id), p.version)
    const zone =
      previous.recurrence === p.recurrence && previous.due_at.getTime() === Date.parse(p.dueAt)
        ? previous.recurrence_zone
        : req.user.timezone
    item = (
      await db.query(
        `UPDATE tasks SET title=$2,due_at=$3,status=$4,completed_at=CASE WHEN $4='done' THEN coalesce(completed_at,now()) END,
   priority=$5,project_id=$6,description=$7,starts_on=$8,category=$9,labels=$10,checklist=$11,reminder=$12,recurrence=$13,
   recurrence_zone=$14,archived=$15,version=version+1 WHERE workspace_id=$1 AND id=$16 AND version=$17 RETURNING *`,
        [...values(space.id, p, zone), previous.id, p.version]
      )
    ).rows[0]
    if (!item) throw changed()
    await assign(db, space.id, item.id, p.assignees)
  } else item = await addTask(db, space.id, p, req.user.timezone)
  const action = !previous
    ? 'Created'
    : previous.archived !== item.archived
      ? item.archived
        ? 'Archived'
        : 'Restored'
      : previous.status !== item.status
        ? 'Moved to ' + item.status
        : 'Edited'
  await record(db, space.id, req.user.id, item.project_id, item.id, action + ' · ' + item.title)
  await taskAlerts(db, space.id, req.user, item, previous, p.assignees)
  if (!previous || previous.status !== 'done') await followUp(db, item, req.user.id)
  return { item: { ...item, assignees: p.assignees } }
}

export function taskRoutes(router, pool) {
  router.post('/tasks', scoped(pool, 'write', saveTask, 201))
  router.put('/tasks/:id', scoped(pool, 'write', saveTask))
  router.patch(
    '/tasks/:id/move',
    scoped(pool, 'write', async (db, space, req) => {
      const data = move.parse(req.body)
      const old = await getTask(db, space.id, id.parse(req.params.id), data.version)
      if (old.archived) throw problem(409, 'Restore this task before moving it.')
      const ordered = (
        await db.query(
          `SELECT id FROM tasks WHERE workspace_id=$1 AND project_id IS NOT DISTINCT FROM $2
   AND status=$3 AND id<>$4 AND NOT archived ORDER BY position,created_at,id`,
          [space.id, old.project_id, data.status, old.id]
        )
      ).rows.map((r) => r.id)
      const at = data.beforeId ? ordered.indexOf(data.beforeId) : ordered.length
      if (at === -1) throw changed()
      ordered.splice(at, 0, old.id)
      // The workspace lock serializes board moves. Update only displaced cards.
      await db.query(
        `UPDATE tasks SET position=array_position($2::uuid[],id),version=version+1
    WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND id<>$3 AND position<>array_position($2::uuid[],id)`,
        [space.id, ordered, old.id]
      )
      const item = (
        await db.query(
          `UPDATE tasks SET position=$3,status=$4,version=version+1,
    completed_at=CASE WHEN $4='done' THEN coalesce(completed_at,now()) END WHERE workspace_id=$1 AND id=$2 RETURNING *`,
          [space.id, old.id, at + 1, data.status]
        )
      ).rows[0]
      await record(
        db,
        space.id,
        req.user.id,
        item.project_id,
        item.id,
        (old.status === data.status ? 'Reordered' : 'Moved to ' + data.status) + ' · ' + item.title
      )
      await taskAlerts(db, space.id, req.user, item, old, old.assignees)
      if (old.status !== 'done') await followUp(db, item, req.user.id)
      return { item }
    })
  )
  router.delete(
    '/tasks/:id',
    scoped(
      pool,
      'write',
      async (db, space, req) => {
        const old = await getTask(
          db,
          space.id,
          id.parse(req.params.id),
          version.parse(req.body.version)
        )
        await db.query('DELETE FROM tasks WHERE workspace_id=$1 AND id=$2', [space.id, old.id])
        if (old.project_id)
          await record(db, space.id, req.user.id, old.project_id, null, 'Deleted task · ' + old.title)
      },
      204
    )
  )
}
