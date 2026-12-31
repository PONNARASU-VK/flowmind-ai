import { Router } from 'express'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { transaction } from './database.js'
import { leaveGroup } from './groups.js'
import { clearSession } from './auth.js'
import { name, username, password, profileFields, problem, requireUser } from './util.js'

const profile = z.strictObject({
  fullName: name,
  username,
  timezone: z
    .string()
    .max(70)
    .refine((value) => {
      if (!value.trim() || value.startsWith('+') || value.startsWith('-')) return false
      try {
        new Intl.DateTimeFormat('en', { timeZone: value })
        return true
      } catch {
        return false
      }
    }, 'Select a valid time zone.'),
  avatar: z.enum(['initials', 'orbit', 'wave', 'loop']),
  discoverable: z.boolean(),
  showPresence: z.boolean(),
  showProfile: z.boolean().optional(),
  showLastSeen: z.boolean().optional(),
})
export function profileRoutes(pool, config) {
  const router = Router()
  const protect = rateLimit({
    windowMs: 900000,
    limit: 10,
    skipSuccessfulRequests: true,
    message: { error: 'Too many attempts. Try again later.' },
  })
  router.use(requireUser)
  router.patch('/', async (req, res) => {
    const data = profile.parse(req.body)
    const updated = await pool.query(
      `UPDATE users SET full_name=$2,username=$3,timezone=$4,avatar=$5,
      discoverable=$6,show_presence=$7,show_profile=coalesce($8,show_profile),show_last_seen=coalesce($9,show_last_seen),last_seen=CASE WHEN $9 IS FALSE THEN NULL ELSE last_seen END,updated_at=now() WHERE id=$1 RETURNING ` +
        profileFields,
      [
        req.user.id,
        data.fullName,
        data.username,
        data.timezone,
        data.avatar,
        data.discoverable,
        data.showPresence,
        data.showProfile,
        data.showLastSeen,
      ]
    )
    res.json({ user: updated.rows[0] })
  })
  router.get('/sessions', async (req, res) => {
    const result = await pool.query(
      `SELECT sid=$1 AS current,sess->>'device' AS device, (sess->>'created')::bigint AS created
      FROM session WHERE sess->>'userId'=$2 AND expire>now() AND (sess->>'expires')::bigint>$3
      ORDER BY current DESC,created DESC`,
      [req.sessionID, req.user.id, Date.now()]
    )
    res.json({ sessions: result.rows })
  })
  router.delete('/sessions', async (req, res) => {
    await pool.query("DELETE FROM session WHERE sess->>'userId'=$1 AND sid<>$2", [
      req.user.id,
      req.sessionID,
    ])
    res.sendStatus(204)
  })
  async function checkPassword(req) {
    const { current } = z.object({ current: z.string().min(1).max(256) }).parse(req.body)
    const row = (
      await pool.query('SELECT password_hash FROM users WHERE id=$1 AND auth_version=$2', [
        req.user.id,
        req.session.version,
      ])
    ).rows[0]
    if (!row || Buffer.byteLength(current) > 72 || !(await bcrypt.compare(current, row.password_hash)))
      throw problem(403, 'Check your current password.')
  }
  router.post('/password', protect, async (req, res) => {
    await checkPassword(req)
    const hash = await bcrypt.hash(password.parse(req.body.password), config.hashCost)
    await transaction(pool, async (db) => {
      const result = await db.query(
        'UPDATE users SET password_hash=$2,auth_version=auth_version+1,updated_at=now() WHERE id=$1 AND auth_version=$3',
        [req.user.id, hash, req.session.version]
      )
      if (!result.rowCount) throw problem(409, 'Please sign in again.')
      await db.query("DELETE FROM session WHERE sess->>'userId'=$1", [req.user.id])
      await db.query('DELETE FROM account_tokens WHERE user_id=$1', [req.user.id])
    })
    await clearSession(req, res)
    res.sendStatus(204)
  })
  router.get('/export', async (req, res) => {
    const result = await pool.query(
      `SELECT w.name,
      (SELECT json_agg(g) FROM goals g WHERE g.user_id=$1) AS goals,
      (SELECT json_agg(h) FROM habits h WHERE h.user_id=$1) AS habits,
      (SELECT json_agg(l) FROM habit_logs l JOIN habits h ON h.id=l.habit_id WHERE h.user_id=$1) AS habit_logs,
      (SELECT json_agg(s) FROM focus_sessions s WHERE s.user_id=$1) AS focus_sessions,
      (SELECT json_agg(t) FROM tasks t WHERE t.workspace_id=w.id) AS tasks,
      (SELECT json_agg(e) FROM events e WHERE e.workspace_id=w.id) AS events,
      (SELECT json_agg(p) FROM projects p WHERE p.workspace_id=w.id) AS projects,
      (SELECT json_agg(n) FROM notes n JOIN workspace_members m ON m.workspace_id=n.workspace_id AND m.user_id=$1 WHERE n.author_id=$1) AS authored_notes,
      (SELECT json_agg(a) FROM work_activity a JOIN workspace_members m ON m.workspace_id=a.workspace_id AND m.user_id=$1 WHERE a.author_id=$1 AND a.comment) AS comments
      FROM workspaces w WHERE w.owner_id=$1 AND w.kind='personal'`,
      [req.user.id]
    )
    const social = await pool.query(
      `SELECT notification_prefs AS preferences,ai_preferences AS ai_preferences,
      (SELECT json_agg(json_build_object('workspace',c.workspace_id,'title',c.title,'turns',
        (SELECT json_agg(json_build_object('prompt',t.prompt,'answer',t.answer,'source',t.source,'kind',t.kind,'time',t.created_at,
          'draft',p.items,'status',p.state,'result',p.result) ORDER BY t.id)
         FROM ai_turns t LEFT JOIN ai_proposals p ON p.turn_id=t.id WHERE t.chat_id=c.id)))
        FROM ai_chats c JOIN workspace_members wm ON wm.workspace_id=c.workspace_id AND wm.user_id=c.user_id WHERE c.user_id=$1) AS ai_chats,
      (SELECT json_agg(a) FROM ai_audit a JOIN workspace_members w ON w.workspace_id=a.workspace_id AND w.user_id=$1 WHERE a.actor_id=$1) AS ai_audit,
      (SELECT json_agg(json_build_object('source',source,'state',state,'time',created_at)) FROM ai_usage WHERE user_id=$1) AS ai_usage,
      (SELECT json_agg(json_build_object('conversation',m.conversation_id,'body',m.body,'sentAt',m.created_at))
       FROM messages m JOIN chat_access a ON a.conversation_id=m.conversation_id AND a.user_id=$1
       WHERE sender_id=$1 AND NOT system AND NOT deleted AND m.id>a.visible_after) AS authored_messages,
      (SELECT json_agg(blocked) FROM blocks WHERE blocker=$1) AS blocked FROM users WHERE id=$1`,
      [req.user.id]
    )
    res
      .attachment('flowmind-export.json')
      .json({ profile: req.user, workspace: result.rows[0], ...social.rows[0] })
  })
  router.delete('/', protect, async (req, res) => {
    await checkPassword(req)
    if (req.body.confirmation !== req.user.username)
      throw problem(400, 'Type your username to confirm.')
    const affected = await transaction(pool, async (db) => {
      const shared = await db.query(
        "SELECT 1 FROM workspaces WHERE owner_id=$1 AND kind<>'personal' FOR UPDATE",
        [req.user.id]
      )
      if (shared.rowCount)
        throw problem(409, 'Transfer or delete your shared workspaces before deleting your account.')
      const affected = await db.query(
        `SELECT user_id AS id FROM conversation_members WHERE conversation_id IN
        (SELECT conversation_id FROM conversation_members WHERE user_id=$1)
        UNION SELECT CASE WHEN sender=$1 THEN recipient ELSE sender END FROM friendships WHERE $1 IN(sender,recipient)
        UNION SELECT user_id FROM workspace_members WHERE workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id=$1)`,
        [req.user.id]
      )
      const groups = await db.query(
        `SELECT id FROM conversations WHERE name IS NOT NULL AND id IN
        (SELECT conversation_id FROM conversation_members WHERE user_id=$1) ORDER BY id FOR UPDATE`,
        [req.user.id]
      )
      for (const group of groups.rows) await leaveGroup(db, group.id, req.user.id)
      await db.query("DELETE FROM workspaces WHERE owner_id=$1 AND kind='personal'", [req.user.id])
      await db.query("DELETE FROM session WHERE sess->>'userId'=$1", [req.user.id])
      const deleted = await db.query('DELETE FROM users WHERE id=$1 AND auth_version=$2', [
        req.user.id,
        req.session.version,
      ])
      if (!deleted.rowCount) throw problem(409, 'Sign in again to confirm deletion.')
      return affected.rows.map((row) => row.id)
    })
    req.app.locals.live?.relationships(affected)
    await clearSession(req, res)
    res.sendStatus(204)
  })
  return router
}
