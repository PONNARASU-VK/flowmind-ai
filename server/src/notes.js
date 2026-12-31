import { z } from 'zod'
import { id, problem } from './util.js'
import { scoped, changed } from './spaces.js'
import { title, labels, version, activeProject } from './projects.js'

const note = z.strictObject({
  title,
  body: z.string().max(12000),
  folder: z.string().trim().max(70).default(''),
  labels,
  projectId: id.nullable().default(null),
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  shared: z.boolean().default(false),
})
export async function saveNote(db, space, req) {
  const editing = !!req.params.id
  const input = (editing ? note.extend({ version }) : note).parse(req.body)
  req.privateChange = !input.shared
  if (input.shared && space.kind === 'personal')
    throw problem(400, 'Personal notes cannot be shared here.')
  if (input.projectId) await activeProject(db, space.id, input.projectId)
  const args = [
    space.id,
    input.projectId,
    input.title,
    input.body,
    input.folder,
    input.labels,
    input.shared,
    input.archived,
    input.pinned,
  ]
  if (!editing) {
    const item = (
      await db.query(
        `INSERT INTO notes(workspace_id,project_id,title,body,folder,labels,shared,archived,pinned,author_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [...args, req.user.id]
      )
    ).rows[0]
    return { item }
  }
  const key = id.parse(req.params.id)
  const current = (
    await db.query(
      `SELECT * FROM notes WHERE workspace_id=$1 AND id=$2 AND version=$3
    AND (author_id=$4 OR shared) FOR UPDATE`,
      [space.id, key, input.version, req.user.id]
    )
  ).rows[0]
  if (!current) throw changed()
  if (current.shared) req.privateChange = false
  if (current.author_id !== req.user.id && (!input.shared || input.archived !== current.archived))
    throw problem(403, 'Only the author can change sharing or archive a note.')
  if (current.title !== input.title || current.body !== input.body) {
    await db.query(
      `INSERT INTO note_history(workspace_id,note_id,version,title,body,shared,saved_at)
      SELECT workspace_id,id,version,title,body,shared,updated_at FROM notes WHERE workspace_id=$1 AND id=$2`,
      [space.id, key]
    )
    await db.query(
      `DELETE FROM note_history WHERE workspace_id=$1 AND note_id=$2 AND version IN
     (SELECT version FROM note_history WHERE workspace_id=$1 AND note_id=$2 ORDER BY version DESC OFFSET 20)`,
      [space.id, key]
    )
  }
  const item = (
    await db.query(
      `UPDATE notes SET project_id=$2,title=$3,body=$4,folder=$5,labels=$6,shared=$7,
    archived=$8,pinned=$9,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$10 RETURNING *`,
      [...args, key]
    )
  ).rows[0]
  return { item }
}

export function noteRoutes(router, pool) {
  router.get(
    '/notes',
    scoped(pool, 'read', async (db, space, req) => {
      const rows = await db.query(
        `SELECT n.*,u.username FROM notes n JOIN users u ON u.id=n.author_id
   WHERE n.workspace_id=$1 AND (n.shared OR n.author_id=$2) ORDER BY pinned DESC,updated_at DESC`,
        [space.id, req.user.id]
      )
      return { notes: rows.rows }
    })
  )
  router.get(
    '/notes/:id/history',
    scoped(pool, 'read', async (db, space, req) => {
      const rows = await db.query(
        `SELECT h.title,h.body,h.version,h.saved_at FROM note_history h
    JOIN notes n ON n.workspace_id=h.workspace_id AND n.id=h.note_id
    WHERE h.workspace_id=$1 AND h.note_id=$2 AND (n.author_id=$3 OR (n.shared AND h.shared))
    ORDER BY h.version DESC LIMIT 20`,
        [space.id, id.parse(req.params.id), req.user.id]
      )
      return { revisions: rows.rows }
    })
  )
  router.post('/notes', scoped(pool, 'write', saveNote, 201))
  router.put('/notes/:id', scoped(pool, 'write', saveNote))
  router.delete(
    '/notes/:id',
    scoped(
      pool,
      'write',
      async (db, space, req) => {
        const result = await db.query(
          'DELETE FROM notes WHERE workspace_id=$1 AND id=$2 AND author_id=$3 AND version=$4 RETURNING shared',
          [space.id, id.parse(req.params.id), req.user.id, version.parse(req.body.version)]
        )
        if (!result.rowCount) throw changed()
        req.privateChange = !result.rows[0].shared
      },
      204
    )
  )
}
