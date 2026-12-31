import { notify } from './notifications.js'
import { Router } from 'express'
import { z } from 'zod'
import { id, username, problem, requireUser } from './util.js'
import { transaction } from './database.js'

const spaceForm = z.strictObject({
  name: z.string().trim().min(1).max(72),
  kind: z.enum(['student', 'team', 'project', 'organization']),
})
const role = z.enum(['admin', 'member', 'viewer'])
const denied = () => problem(403, 'You don’t have permission to do that in this workspace.')
export const changed = () => problem(409, 'This item changed or is unavailable. Refresh and try again.')
const access = {
  private: ['owner', 'admin', 'member', 'viewer'],
  leave: ['owner', 'admin', 'member', 'viewer'],
  read: ['owner', 'admin', 'member', 'viewer'],
  write: ['owner', 'admin', 'member'],
  manage: ['owner', 'admin'],
  own: ['owner'],
}

// Keep membership stable until the entire operation commits. A waiting writer
// reads the role again after acquiring the workspace lock.
export function scoped(pool, permission, handler, status = 200) {
  return async (req, res) => {
    const spaceId = id.optional().parse(req.get('X-Workspace-Id'))
    const before = []
    let selected
    const data = await transaction(pool, async (db) => {
      const space = await workspaceAccess(db, req.user.id, spaceId, permission)
      selected = space.id
      if (permission !== 'read' && req.method === 'DELETE' && req.path.startsWith('/space')) {
        const rows = await db.query('SELECT user_id FROM workspace_members WHERE workspace_id=$1', [
          space.id,
        ])
        before.push(...rows.rows.map((row) => row.user_id))
      }
      return handler(db, space, req)
    })
    if (permission !== 'read') {
      const live = req.app.locals.live
      live?.workspace(selected, before, req.user.id, permission === 'private' || req.privateChange)
      if (req.invitee) live?.relationships([req.invitee])
    }
    if (status === 204) res.sendStatus(204)
    else res.status(status).json(data)
  }
}
export function spaceRoutes(pool) {
  const router = Router()
  router.use(requireUser)
  router.get('/workspaces', async (req, res) => {
    const spaces = await pool.query(
      `SELECT w.id,w.name,w.kind,m.role,
    (SELECT count(*)::int FROM workspace_members WHERE workspace_id=w.id) AS people
    FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    WHERE user_id=$1 ORDER BY (kind='personal') DESC,w.created_at`,
      [req.user.id]
    )
    const invitations = await pool.query(
      `SELECT i.id,w.name,i.role,u.full_name AS sender,i.expires_at FROM workspace_invites i
    JOIN workspaces w ON w.id=i.workspace_id JOIN users u ON u.id=i.sender
    WHERE i.recipient=$1 AND i.expires_at>now() ORDER BY i.expires_at`,
      [req.user.id]
    )
    res.json({ spaces: spaces.rows, invitations: invitations.rows })
  })
  router.post('/workspaces', async (req, res) => {
    const data = spaceForm.parse(req.body)
    const space = await transaction(pool, async (db) => {
      const row = (
        await db.query(
          'INSERT INTO workspaces(name,kind,owner_id) VALUES($1,$2,$3) RETURNING id,name,kind',
          [data.name, data.kind, req.user.id]
        )
      ).rows[0]
      await db.query("INSERT INTO workspace_members VALUES ($1,$2,'owner')", [row.id, req.user.id])
      return row
    })
    req.app.locals.live?.relationships([req.user.id])
    res.status(201).json({ space })
  })
  router.post('/invitations/:id', async (req, res) => {
    const { accept } = z.strictObject({ accept: z.boolean() }).parse(req.body)
    const spaceId = await transaction(pool, async (db) => {
      const args = [id.parse(req.params.id), req.user.id]
      await db.query(
        `SELECT id FROM workspaces WHERE kind<>'personal' AND id IN
   (SELECT workspace_id FROM workspace_invites WHERE id=$1 AND recipient=$2) FOR UPDATE`,
        args
      )
      const invite = (
        await db.query(
          `DELETE FROM workspace_invites i WHERE id=$1 AND recipient=$2 AND expires_at>now()
     AND EXISTS(SELECT 1 FROM workspaces WHERE id=i.workspace_id AND kind<>'personal') RETURNING *`,
          args
        )
      ).rows[0]
      if (!invite) throw problem(404, 'This invitation has expired or is unavailable.')
      await db.query('DELETE FROM notifications WHERE event_key=$1', ['workspace:' + invite.id])
      req.invitationSpace = invite.workspace_id
      if (!accept) return null
      await db.query('INSERT INTO workspace_members VALUES($1,$2,$3)', [
        invite.workspace_id,
        req.user.id,
        invite.role,
      ])
      return invite.workspace_id
    })
    req.app.locals.live?.workspace(req.invitationSpace, [], req.user.id)
    req.app.locals.live?.relationships([req.user.id])
    res.json({ spaceId })
  })
  router.patch(
    '/space',
    scoped(
      pool,
      'manage',
      async (db, space, req) => {
        const data = spaceForm.parse(req.body)
        await db.query('UPDATE workspaces SET name=$2,kind=$3 WHERE id=$1', [
          space.id,
          data.name,
          data.kind,
        ])
      },
      204
    )
  )
  router.delete(
    '/space',
    scoped(
      pool,
      'own',
      async (db, space, req) => {
        if (req.body?.confirmation !== space.name)
          throw problem(400, 'Type the workspace name to confirm.')
        await db.query('DELETE FROM workspaces WHERE id=$1 AND owner_id=$2', [space.id, req.user.id])
      },
      204
    )
  )
  router.post(
    '/space/invitations',
    scoped(
      pool,
      'manage',
      async (db, space, req) => {
        const input = z.strictObject({ username, role }).parse(req.body)
        if (input.role === 'admin' && space.role !== 'owner') throw denied()
        const invited = await db.query(
          `INSERT INTO workspace_invites(workspace_id,recipient,sender,role)
    SELECT $1,u.id,$2,$3 FROM users u WHERE u.username=$4 AND u.verified_at IS NOT NULL AND NOT is_blocked(u.id,$2)
    AND NOT EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=u.id)
    ON CONFLICT(workspace_id,recipient) DO UPDATE SET role=excluded.role,sender=excluded.sender,
    expires_at=excluded.expires_at,id=excluded.id WHERE workspace_invites.expires_at<=now() RETURNING id,recipient`,
          [space.id, req.user.id, input.role, input.username]
        )
        if (!invited.rowCount)
          throw problem(
            409,
            'Check the username. They may already be a member or have a pending invitation.'
          )
        req.invitee = invited.rows[0].recipient
        await notify(db, {
          users: [req.invitee],
          actor: req.user.id,
          category: 'workspaces',
          title: '@' + req.user.username + ' invited you to ' + space.name,
          link: '/workspaces',
          key: 'workspace:' + invited.rows[0].id,
        })
      },
      204
    )
  )
  router.delete(
    '/space/invitations/:id',
    scoped(
      pool,
      'manage',
      async (db, space, req) => {
        const result = await db.query(
          "DELETE FROM workspace_invites WHERE workspace_id=$1 AND id=$2 AND ($3='owner' OR role<>'admin') RETURNING id,recipient",
          [space.id, id.parse(req.params.id), space.role]
        )
        if (!result.rowCount) throw denied()
        req.invitee = result.rows[0].recipient
        await db.query('DELETE FROM notifications WHERE event_key=$1', [
          'workspace:' + result.rows[0].id,
        ])
      },
      204
    )
  )
  router.patch(
    '/space/members/:id',
    scoped(
      pool,
      'own',
      async (db, space, req) => {
        const member = id.parse(req.params.id)
        const { role: next } = z
          .strictObject({
            role: z.enum(['owner', 'admin', 'member', 'viewer']),
            confirmation: z.string().optional(),
          })
          .parse(req.body)
        if (member === req.user.id) throw denied()
        if (next === 'owner') {
          if (req.body.confirmation !== space.name)
            throw problem(400, 'Type the workspace name to transfer ownership.')
          await db.query(
            "UPDATE workspace_members SET role='admin' WHERE workspace_id=$1 AND user_id=$2",
            [space.id, req.user.id]
          )
          await db.query(
            'UPDATE workspaces SET owner_id=$2 WHERE id=$1 AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2)',
            [space.id, member]
          )
        }
        const updated = await db.query(
          "UPDATE workspace_members SET role=$3 WHERE workspace_id=$1 AND user_id=$2 AND role<>'owner'",
          [space.id, member, next]
        )
        if (!updated.rowCount) throw changed()
        if (next === 'member' || next === 'viewer')
          await db.query('DELETE FROM workspace_invites WHERE workspace_id=$1 AND sender=$2', [
            space.id,
            member,
          ])
      },
      204
    )
  )
  router.delete(
    '/space/members/:id',
    scoped(
      pool,
      'leave',
      async (db, space, req) => {
        const member = id.parse(req.params.id)
        if (space.kind === 'personal' || member === space.owner_id) throw denied()
        if (member !== req.user.id && !['owner', 'admin'].includes(space.role)) throw denied()
        const removed = await db.query(
          `DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2
   AND role<>'owner' AND (role<>'admin' OR $3='owner' OR user_id=$4)`,
          [space.id, member, space.role, req.user.id]
        )
        if (!removed.rowCount) throw denied()
        await db.query('DELETE FROM workspace_invites WHERE workspace_id=$1 AND sender=$2', [
          space.id,
          member,
        ])
        await db.query(
          'UPDATE projects SET owner_id=$3,version=version+1 WHERE workspace_id=$1 AND owner_id=$2',
          [space.id, member, space.owner_id]
        )
      },
      204
    )
  )
  return router
}

export async function workspaceAccess(db, userId, spaceId, permission) {
  const lock = permission === 'read' ? 'FOR SHARE' : 'FOR UPDATE'
  const space = (
    await db.query(
      `SELECT id,name,kind,owner_id FROM workspaces w WHERE
    (w.id=$1 OR ($1 IS NULL AND owner_id=$2 AND kind='personal'))
    AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id=w.id AND user_id=$2) ${lock}`,
      [spaceId, userId]
    )
  ).rows[0]
  if (!space) throw denied()
  space.role = (
    await db.query('SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [
      space.id,
      userId,
    ])
  ).rows[0]?.role
  if (!access[permission].includes(space.role)) throw denied()
  if (['manage', 'own'].includes(permission) && space.kind === 'personal') throw denied()
  return space
}
