import { z } from 'zod'
import { DateTime } from 'luxon'
import { problem, id } from '../util.js'
import { saveTask } from '../tasks.js'
import { record, activeProject, saveProject } from '../projects.js'
import { saveEvent } from '../planner.js'
import { saveNote } from '../notes.js'
import { changed } from '../spaces.js'
import { taskAlerts } from '../notifications.js'

const line = (n) => z.string().trim().min(1).max(n)
const title = line(180),
  priority = z.enum(['low', 'medium', 'high'])
const localTime = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/, 'Choose a local date and time.')
const description = z.string().max(1500)
const event = { title, startsAt: localTime, endsAt: localTime }
const note = { title, body: line(6000) }
const fields = {
  tasks: { title, description, priority, dueAt: localTime },
  project: { name: line(100), description, deadline: z.iso.date() },
  milestones: { title, date: z.iso.date() },
  events: event,
  study: event,
  note,
  assign: { member: id },
  priority: { priority },
  deadline: { dueAt: localTime },
  report: note,
}
export const kinds = ['chat', ...Object.keys(fields)]
export const sensitive = new Set(['milestones', 'assign', 'priority', 'deadline'])
export function draftSchema(kind) {
  if (!Object.hasOwn(fields, kind)) throw problem(400, 'Unsupported action.')
  return z.strictObject({
    items: z
      .array(z.strictObject(fields[kind]))
      .min(1)
      .max(['tasks', 'milestones', 'events', 'study'].includes(kind) ? 14 : 1),
  })
}
function timestamp(value, zone) {
  const d = DateTime.fromISO(value, { zone })
  if (!d.isValid || d.toFormat("yyyy-MM-dd'T'HH:mm") !== value || d.getPossibleOffsets().length !== 1)
    throw problem(400, 'Choose a valid, unambiguous time in ' + zone + '.')
  return d.toISO()
}
export function validate(kind, items, zone) {
  const parsed = draftSchema(kind).parse({ items }).items
  for (const item of parsed) {
    if (Object.values(item).some((v) => v.includes('\0'))) throw problem(400, 'Unsupported character.')
    if (item.dueAt) timestamp(item.dueAt, zone)
    if (
      item.startsAt &&
      Date.parse(timestamp(item.endsAt, zone)) <= Date.parse(timestamp(item.startsAt, zone))
    )
      throw problem(400, 'Choose an end time after the start.')
  }
  return parsed
}
export async function getTarget(db, space, kind, key) {
  if (!sensitive.has(kind)) {
    if (key) throw problem(400, 'This draft does not use a target.')
    return null
  }
  if (!key) throw problem(400, 'Choose an item to update.')
  const project = kind === 'milestones'
  const row = (
    await db.query(
      project
        ? 'SELECT id,name AS title,version FROM projects WHERE workspace_id=$1 AND id=$2 AND NOT archived'
        : `SELECT id,title,version FROM tasks t WHERE workspace_id=$1 AND id=$2 AND NOT archived AND NOT EXISTS
  (SELECT 1 FROM projects p WHERE p.workspace_id=$1 AND p.id=t.project_id AND p.archived)`,
      [space.id, key]
    )
  ).rows[0]
  if (!row) throw problem(404, 'Choose an available item in this workspace.')
  return row
}

// A target comes only from the authenticated selection, never from a model.
export async function execute(db, space, user, draft, items) {
  const { kind, target, zone } = draft
  if (zone !== user.timezone) throw problem(409, 'Your time zone changed. Generate a fresh draft.')
  if (sensitive.has(kind)) {
    const current = await getTarget(db, space, kind, target.id)
    if (current.version !== target.version) throw changed()
  }
  const ids = []
  const save = async (fn, body) => {
    const { item } = await fn(db, space, { params: {}, user, body })
    ids.push(item.id)
  }
  for (const row of items) {
    if (kind === 'tasks') await save(saveTask, { ...row, dueAt: timestamp(row.dueAt, zone) })
    else if (kind === 'project') await save(saveProject, row)
    else if (kind === 'events' || kind === 'study')
      await save(saveEvent, {
        title: row.title,
        startsAt: timestamp(row.startsAt, zone),
        endsAt: timestamp(row.endsAt, zone),
        category: kind === 'study' ? 'study' : 'event',
      })
    else if (kind === 'note' || kind === 'report') await save(saveNote, { ...row, shared: false })
  }
  if (kind === 'milestones') {
    const result = await db.query(
      `UPDATE projects SET milestones=milestones||$4::jsonb,version=version+1
    WHERE workspace_id=$1 AND id=$2 AND version=$3 AND jsonb_array_length(milestones)+$5<=50 RETURNING id`,
      [
        space.id,
        target.id,
        target.version,
        JSON.stringify(items.map((m) => ({ ...m, done: false }))),
        items.length,
      ]
    )
    if (!result.rowCount) throw problem(409, 'Check the project version and limit of 50 milestones.')
    await record(db, space.id, user.id, target.id, null, 'Added ' + items.length + ' milestones')
    ids.push(target.id)
  }
  if (['priority', 'deadline', 'assign'].includes(kind)) {
    const row = items[0]
    const result = await db.query(
      `UPDATE tasks SET priority=coalesce($4,priority),due_at=coalesce($5,due_at),version=version+1
   WHERE workspace_id=$1 AND id=$2 AND version=$3 AND NOT archived AND
    ($6::date IS NULL OR starts_on IS NULL OR starts_on<=$6) RETURNING *`,
      [
        space.id,
        target.id,
        target.version,
        row.priority,
        row.dueAt ? timestamp(row.dueAt, zone) : null,
        row.dueAt?.slice(0, 10),
      ]
    )
    const task = result.rows[0]
    if (!task) throw problem(409, 'Check the task version and start date.')
    await activeProject(db, space.id, task.project_id)
    if (kind === 'assign') {
      const added = await db.query(
        `INSERT INTO task_assignees SELECT workspace_id,$2,user_id FROM workspace_members
    WHERE workspace_id=$1 AND user_id=$3 AND (SELECT count(*) FROM task_assignees WHERE workspace_id=$1 AND task_id=$2)<30
    ON CONFLICT DO NOTHING RETURNING user_id`,
        [space.id, target.id, row.member]
      )
      if (!added.rowCount)
        throw problem(
          409,
          'Choose a current workspace member who is not already assigned. Each task supports 30 assignees.'
        )
      await taskAlerts(db, space.id, user, task, { ...task, assignees: [] }, [row.member])
    }
    await record(
      db,
      space.id,
      user.id,
      task.project_id,
      target.id,
      'Updated task ' + kind + ' · ' + task.title
    )
    ids.push(target.id)
  }
  if (!ids.length) throw problem(400, 'Unsupported action.')
  const link =
    kind === 'project' || kind === 'milestones'
      ? '/projects/' + ids[0]
      : ['note', 'report'].includes(kind)
        ? '/notes'
        : ['events', 'study'].includes(kind)
          ? '/calendar'
          : '/tasks'
  return { ids, count: items.length, link }
}
