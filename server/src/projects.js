import { notify } from './notifications.js'
import { z } from 'zod'
import { id, problem } from './util.js'
import { scoped, changed } from './spaces.js'

export const version = z.number().int().positive()
export const title = z.string().trim().min(1, 'Give this item a title.').max(180)
export const labels = z.array(z.string().trim().min(1).max(32)).max(16).default([])
const milestone = z.strictObject({ title, date: z.iso.date(), done: z.boolean() })
const project = z.strictObject({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).default(''),
  startsOn: z.iso.date().nullable().default(null),
  deadline: z.iso.date().nullable().default(null),
  status: z.enum(['active', 'completed', 'paused']).default('active'),
  archived: z.boolean().default(false),
  milestones: z.array(milestone).max(50).default([]),
})

export async function activeProject(db, spaceId, projectId) {
  if (!projectId) return
  const found = await db.query(
    'SELECT id FROM projects WHERE workspace_id=$1 AND id=$2 AND NOT archived',
    [spaceId, projectId]
  )
  if (!found.rowCount) throw problem(409, 'Choose an active project in this workspace.')
}
export async function record(db, spaceId, userId, projectId, taskId, message, comment = false) {
  await db.query(
    'INSERT INTO work_activity(workspace_id,author_id,project_id,task_id,message,comment) VALUES ($1,$2,$3,$4,$5,$6)',
    [spaceId, userId, projectId, taskId, message, comment]
  )
}

export async function saveProject(db, space, req) {
  const editing = !!req.params.id
  const data = (editing ? project.extend({ version }) : project).parse(req.body)
  if (data.startsOn && data.deadline && data.startsOn > data.deadline)
    throw problem(400, 'The project deadline must follow its start date.')
  const values = [
    space.id,
    data.name,
    data.description,
    data.startsOn,
    data.deadline,
    data.status,
    JSON.stringify(data.milestones),
    data.archived,
  ]
  const result = editing
    ? await db.query(
        `UPDATE projects SET name=$2,description=$3,starts_on=$4,deadline=$5,status=$6,
     milestones=$7,archived=$8,version=version+1 WHERE workspace_id=$1 AND id=$9 AND version=$10 RETURNING id,version`,
        [...values, id.parse(req.params.id), data.version]
      )
    : await db.query(
        `INSERT INTO projects(workspace_id,name,description,starts_on,deadline,status,milestones,archived,owner_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,version`,
        [...values, req.user.id]
      )
  const item = result.rows[0]
  if (!item) throw changed()
  const action = !editing ? 'Created' : data.archived ? 'Archived' : 'Updated'
  await record(db, space.id, req.user.id, item.id, null, action + ' ' + data.name)
  await notify(db, {
    space: space.id,
    actor: req.user.id,
    category: 'projects',
    title: '@' + req.user.username + ' ' + action.toLowerCase() + ' ' + data.name,
    link: '/projects/' + item.id,
  })
  return { item }
}

export function projectRoutes(router, pool) {
  router.post('/projects', scoped(pool, 'write', saveProject, 201))
  router.put('/projects/:id', scoped(pool, 'write', saveProject))
  for (const type of ['tasks', 'projects']) {
    const task = type === 'tasks'
    const column = task ? 'task_id' : 'project_id'
    const path = '/' + type + '/:id/activity'
    router.get(
      path,
      scoped(pool, 'read', async (db, space, req) => {
        const before = z
          .string()
          .regex(/^[0-9]{1,18}$/)
          .optional()
          .parse(req.query.before)
        const rows = await db.query(
          `SELECT a.id,a.message,a.comment,a.created_at,u.username FROM work_activity a
     LEFT JOIN users u ON u.id=a.author_id WHERE a.workspace_id=$1 AND a.${column}=$2
     AND ($3::bigint IS NULL OR a.id<$3) AND ($4::boolean IS NULL OR a.comment=$4)
     ORDER BY a.id DESC LIMIT 40`,
          [
            space.id,
            id.parse(req.params.id),
            before,
            req.query.comments == null ? null : req.query.comments === 'true',
          ]
        )
        return { entries: rows.rows }
      })
    )
    router.post(
      path,
      scoped(
        pool,
        'write',
        async (db, space, req) => {
          const itemId = id.parse(req.params.id)
          const { message } = z
            .strictObject({ message: z.string().trim().min(1).max(2000) })
            .parse(req.body)
          const target = (
            await db.query(`SELECT * FROM ${type} WHERE workspace_id=$1 AND id=$2 AND NOT archived`, [
              space.id,
              itemId,
            ])
          ).rows[0]
          if (!target) throw changed()
          await notify(db, {
            space: space.id,
            actor: req.user.id,
            category: task ? 'tasks' : 'projects',
            title: '@' + req.user.username + ' commented on ' + (task ? target.title : target.name),
            link: task ? '/tasks' : '/projects/' + itemId,
          })
          if (task) await activeProject(db, space.id, target.project_id)
          await record(
            db,
            space.id,
            req.user.id,
            task ? target.project_id : itemId,
            task ? itemId : null,
            message,
            true
          )
        },
        204
      )
    )
  }
}
