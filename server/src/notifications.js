import { Router } from 'express'
import { z } from 'zod'
import { problem, requireUser } from './util.js'

export const cursor = z.string().regex(/^[1-9][0-9]{0,17}$/, 'Invalid cursor.')
const options = ['friends', 'groups', 'messages', 'workspaces', 'tasks', 'projects', 'reminders', 'ai']
const preferences = z.strictObject(
  Object.fromEntries(options.map((key) => [key, z.boolean().optional()]))
)

// Store no message bodies or private note text. Check access again when listing.
export async function notify(db, { users, actor, category, title, link, space, chat, key }) {
  const result = await db.query(
    `INSERT INTO notifications(user_id,actor_id,category,title,link,workspace_id,conversation_id,event_key)
  SELECT u.id,$2,$3,$4,$5,$6,$7,$8 FROM users u WHERE
  (u.id=ANY($1::uuid[]) OR ($1 IS NULL AND EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=$6 AND wm.user_id=u.id)))
  AND u.id IS DISTINCT FROM $2 AND NOT is_blocked($2,u.id)
  AND (u.notification_prefs->>$3) IS DISTINCT FROM 'false'
  ON CONFLICT (user_id,event_key) DO NOTHING RETURNING user_id`,
    [users, actor, category, title, link, space, chat, key]
  )
  return result.rows.map((row) => row.user_id)
}
export const visibleAlerts = `n.user_id=$1 AND NOT n.dismissed AND NOT is_blocked(n.user_id,n.actor_id)
 AND (n.category<>'groups' OR EXISTS(SELECT 1 FROM group_invites i WHERE i.recipient=$1 AND i.expires_at>now() AND 'group:'||i.id=n.event_key))
 AND (n.category<>'workspaces' OR EXISTS(SELECT 1 FROM workspace_invites i WHERE i.recipient=$1 AND i.expires_at>now() AND 'workspace:'||i.id=n.event_key))
 AND (n.workspace_id IS NULL OR EXISTS(SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=n.workspace_id AND wm.user_id=$1))
 AND (n.conversation_id IS NULL OR EXISTS(SELECT 1 FROM chat_access a WHERE a.conversation_id=n.conversation_id AND a.user_id=$1))`

export async function taskAlerts(db, space, user, item, old, assignees) {
  const added = assignees.filter((id) => !old?.assignees.includes(id))
  if (added.length)
    await notify(db, {
      users: added,
      actor: user.id,
      category: 'tasks',
      title: '@' + user.username + ' assigned you “' + item.title + '”',
      space,
      link: '/tasks',
    })
  if (item.status === 'done' && old?.status !== 'done')
    await notify(db, {
      actor: user.id,
      category: 'tasks',
      title: '@' + user.username + ' completed “' + item.title + '”',
      space,
      link: '/tasks',
    })
}

export async function deliverReminders(pool) {
  // One durable alert per item, time and recipient, even after a process restart.
  const result = await pool.query(`WITH due AS (
  SELECT t.id,t.workspace_id,t.title,t.due_at AS at,'/tasks' AS link FROM tasks t
   WHERE NOT t.archived AND t.completed_at IS NULL
   AND t.due_at>=now()-interval '1 minute' AND t.due_at<=now()+interval '7 days'
   AND t.due_at<=now()+coalesce(t.reminder,0)*interval '1 minute'
   AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.workspace_id=t.workspace_id AND p.id=t.project_id AND p.archived)
  UNION ALL
  SELECT e.id,e.workspace_id,e.title,e.starts_at,'/calendar' FROM events e
   WHERE e.reminder IS NOT NULL AND e.starts_at>=now()-interval '1 minute'
   AND e.starts_at<=now()+e.reminder*interval '1 minute')
  INSERT INTO notifications(user_id,category,title,workspace_id,link,event_key)
  SELECT u.id,'reminders',d.title||' · '||to_char(d.at AT TIME ZONE u.timezone,'DD Mon HH24:MI'),d.workspace_id,d.link,
    'due:'||d.id||':'||extract(epoch FROM d.at)
   FROM due d JOIN workspace_members wm USING(workspace_id) JOIN users u ON u.id=wm.user_id
   WHERE (u.notification_prefs->>'reminders') IS DISTINCT FROM 'false'
   ON CONFLICT(user_id,event_key) DO NOTHING RETURNING user_id`)
  return [...new Set(result.rows.map((r) => r.user_id))]
}

export function notificationRoutes(pool) {
  const router = Router()
  router.use(requireUser)
  router.get('/', async (req, res) => {
    const before = cursor.optional().parse(req.query.before)
    const rows = await pool.query(
      `SELECT n.id,n.category,n.title,n.link,n.workspace_id,n.created_at,n.opened
    FROM notifications n WHERE ${visibleAlerts} AND ($2::bigint IS NULL OR n.id<$2)
    ORDER BY n.id DESC LIMIT 31`,
      [req.user.id, before]
    )
    res.json({ items: rows.rows.slice(0, 30), more: rows.rowCount > 30 })
  })
  router.patch('/preferences', async (req, res) => {
    const data = preferences.parse(req.body)
    await pool.query('UPDATE users SET notification_prefs=notification_prefs||$2::jsonb WHERE id=$1', [
      req.user.id,
      JSON.stringify(data),
    ])
    req.app.locals.live?.sync([req.user.id])
    res.sendStatus(204)
  })
  router.patch('/read', async (req, res) => {
    await pool.query('UPDATE notifications SET opened=true WHERE user_id=$1 AND NOT opened', [
      req.user.id,
    ])
    req.app.locals.live?.sync([req.user.id])
    res.sendStatus(204)
  })
  async function update(req, res) {
    const remove = req.method === 'DELETE'
    const changed = await pool.query(
      `UPDATE notifications SET opened=true,dismissed=$3 WHERE id=$2 AND user_id=$1 AND NOT dismissed`,
      [req.user.id, cursor.parse(req.params.id), remove]
    )
    if (!changed.rowCount) throw problem(404, 'Notification unavailable.')
    req.app.locals.live?.sync([req.user.id])
    res.sendStatus(204)
  }
  router.patch('/:id', update)
  router.delete('/:id', update)
  return router
}
