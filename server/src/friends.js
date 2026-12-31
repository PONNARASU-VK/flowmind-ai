import { Router } from 'express'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { transaction } from './database.js'
import { requireUser, problem, id } from './util.js'
import { notify, visibleAlerts } from './notifications.js'
import { inbox } from './messages.js'

export const publicProfile = `u.id,u.username,
 CASE WHEN u.show_profile OR friends_with(u.id,$1) OR u.id=$1 THEN u.full_name ELSE u.username END AS "fullName",
 CASE WHEN u.show_profile OR friends_with(u.id,$1) OR u.id=$1 THEN u.avatar ELSE 'initials' END AS avatar`
export const missing = () => problem(404, 'This account or request is no longer available.')

async function summary(pool, user, live) {
  const [people, blocked, invites, alerts, conversations] = await Promise.all([
    pool.query(
      `SELECT ${publicProfile},f.accepted,f.sender=$1 AS sent,
   f.accepted AND u.show_presence AS visible,
   CASE WHEN f.accepted AND u.show_last_seen THEN u.last_seen END AS "lastSeen"
   FROM friendships f JOIN users u ON u.id=CASE WHEN f.sender=$1 THEN f.recipient ELSE f.sender END
   WHERE $1 IN (f.sender,f.recipient) AND NOT is_blocked($1,u.id) ORDER BY u.username`,
      [user]
    ),
    pool.query(
      `SELECT ${publicProfile} FROM blocks b JOIN users u ON u.id=b.blocked WHERE b.blocker=$1 ORDER BY u.username`,
      [user]
    ),
    pool.query(
      `SELECT i.id,c.name,c.avatar,u.username FROM group_invites i JOIN conversations c ON c.id=i.conversation_id
   JOIN users u ON u.id=i.sender WHERE i.recipient=$1 AND i.expires_at>now() AND friends_with(i.sender,$1)
   ORDER BY i.expires_at`,
      [user]
    ),
    pool.query(
      `SELECT notification_prefs AS preferences,(SELECT count(*)::int FROM notifications n WHERE ${visibleAlerts} AND NOT n.opened) AS unread FROM users WHERE id=$1`,
      [user]
    ),
    inbox(pool, user),
  ])
  const friends = [],
    sent = [],
    received = []
  for (const row of people.rows) {
    const { accepted, sent: outgoing, visible, ...person } = row
    if (accepted) {
      person.online = visible ? !!live?.online(person.id) : null
      if (person.online) person.lastSeen = null
      friends.push(person)
    } else (outgoing ? sent : received).push(person)
  }
  return {
    friends,
    sent,
    received,
    blocked: blocked.rows,
    invites: invites.rows,
    conversations,
    ...alerts.rows[0],
  }
}
export function friendRoutes(pool) {
  const router = Router()
  router.use(requireUser)
  router.get('/social', async (req, res) =>
    res.json(await summary(pool, req.user.id, req.app.locals.live))
  )
  router.get('/friends/search', async (req, res) => {
    const q = z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{2,24}$/, 'Enter at least two username characters.')
      .parse(req.query.q)
    const rows = await pool.query(
      `SELECT ${publicProfile} FROM users u
   WHERE u.id<>$1 AND u.verified_at IS NOT NULL AND NOT u.suspended AND u.discoverable AND starts_with(u.username,$2)
   AND NOT is_blocked(u.id,$1)
   AND NOT EXISTS(SELECT 1 FROM friendships f WHERE (f.sender=$1 AND f.recipient=u.id) OR (f.recipient=$1 AND f.sender=u.id))
   ORDER BY u.username LIMIT 25`,
      [req.user.id, q]
    )
    res.json({ people: rows.rows })
  })
  router.post(
    '/friends/:id',
    rateLimit({
      windowMs: 60000,
      limit: 45,
      legacyHeaders: false,
      message: { error: 'Please wait before making more friend changes.' },
    }),
    async (req, res) => {
      const { action } = z
        .strictObject({
          action: z.enum(['request', 'accept', 'decline', 'cancel', 'remove', 'block', 'unblock']),
        })
        .parse(req.body)
      const self = req.user.id,
        peer = id.parse(req.params.id)
      if (self === peer) throw problem(400, 'Choose another account.')
      const args = [self, peer]
      await transaction(pool, async (db) => {
        // Lock the pair in a stable order, including for simultaneous requests.
        const people = await db.query(
          'SELECT id,discoverable FROM users WHERE id=ANY($1::uuid[]) AND verified_at IS NOT NULL ORDER BY id FOR UPDATE',
          [args]
        )
        if (people.rowCount !== 2) throw missing()
        if (action === 'block') {
          await db.query('INSERT INTO blocks VALUES($1,$2) ON CONFLICT DO NOTHING', args)
          await db.query(
            'DELETE FROM friendships WHERE (sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1)',
            args
          )
          await db.query(
            'DELETE FROM workspace_invites WHERE (sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1)',
            args
          )
          await db.query(
            'DELETE FROM notifications WHERE (user_id=$1 AND actor_id=$2) OR (user_id=$2 AND actor_id=$1)',
            args
          )
        } else if (action === 'unblock') {
          await db.query('DELETE FROM blocks WHERE blocker=$1 AND blocked=$2', args)
        } else {
          if ((await db.query('SELECT is_blocked($1,$2) AS denied', args)).rows[0].denied)
            throw missing()
          if (action === 'request') {
            if (!people.rows.find((p) => p.id === peer)?.discoverable) throw missing()
            const added = await db.query(
              'INSERT INTO friendships(sender,recipient) VALUES($1,$2) ON CONFLICT DO NOTHING',
              args
            )
            if (!added.rowCount) throw problem(409, 'A friendship or request already exists.')
            await notify(db, {
              users: [peer],
              actor: self,
              category: 'friends',
              title: '@' + req.user.username + ' sent you a friend request',
              link: '/friends?tab=Requests',
            })
            return
          }
          const commands = {
            accept:
              'UPDATE friendships SET accepted=true WHERE sender=$2 AND recipient=$1 AND NOT accepted',
            decline: 'DELETE FROM friendships WHERE sender=$2 AND recipient=$1 AND NOT accepted',
            cancel: 'DELETE FROM friendships WHERE sender=$1 AND recipient=$2 AND NOT accepted',
            remove:
              'DELETE FROM friendships WHERE accepted AND ((sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1))',
          }
          if (!(await db.query(commands[action], args)).rowCount) throw missing()
          await db.query(
            "DELETE FROM notifications WHERE category='friends' AND ((user_id=$1 AND actor_id=$2) OR (user_id=$2 AND actor_id=$1))",
            args
          )
          if (action === 'accept')
            await notify(db, {
              users: [peer],
              actor: self,
              category: 'friends',
              title: '@' + req.user.username + ' accepted your request',
              link: '/friends',
            })
        }
        if (['remove', 'block'].includes(action))
          await db.query(
            'DELETE FROM group_invites WHERE (sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1)',
            args
          )
      })
      req.app.locals.live?.relationships(args)
      res.sendStatus(204)
    }
  )
  return router
}
