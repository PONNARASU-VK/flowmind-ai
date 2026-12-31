import { Router } from 'express'
import { z } from 'zod'
import { transaction } from './database.js'
import { requireUser, problem, id } from './util.js'
import { notify } from './notifications.js'
import { access, noChat } from './messages.js'

const details = z.strictObject({
  name: z.string().trim().min(1).max(80),
  avatar: z.enum(['initials', 'loop', 'wave', 'orbit']).default('initials'),
})
const recipients = z.array(id).min(1, 'Choose at least one friend.').max(30)
async function log(db, chat, user, message) {
  await db.query('INSERT INTO messages(conversation_id,sender_id,system,body) VALUES($1,$2,true,$3)', [
    chat,
    user,
    message,
  ])
}
async function invite(db, chat, author, people) {
  const unique = [...new Set(people)]
  const rows = await db.query(
    `INSERT INTO group_invites(conversation_id,sender,recipient)
  SELECT $1,$2,u.id FROM users u WHERE u.id=ANY($3::uuid[]) AND friends_with(u.id,$2)
   AND NOT EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=u.id)
  ON CONFLICT(conversation_id,recipient) DO UPDATE SET id=excluded.id,expires_at=excluded.expires_at,sender=excluded.sender
   WHERE group_invites.expires_at<=now() RETURNING id,recipient`,
    [chat.id, author.id, unique]
  )
  if (rows.rowCount !== unique.length)
    throw problem(409, 'Choose friends who are not already members or invited.')
  for (const row of rows.rows)
    await notify(db, {
      users: [row.recipient],
      actor: author.id,
      category: 'groups',
      title: '@' + author.username + ' invited you to ' + chat.name,
      link: '/messages',
      key: 'group:' + row.id,
    })
}
async function admin(db, chat, user) {
  const me = await access(db, chat, user, true)
  if (!me.admin || !me.name) throw noChat()
  return me
}

export async function leaveGroup(db, chat, target) {
  await db.query('DELETE FROM group_invites WHERE conversation_id=$1 AND sender=$2', [chat, target])
  await db.query('DELETE FROM conversation_members WHERE conversation_id=$1 AND user_id=$2', [
    chat,
    target,
  ])
  await db.query('DELETE FROM notifications WHERE conversation_id=$1 AND user_id=$2', [chat, target])
  const members = await db.query(
    'SELECT user_id,admin FROM conversation_members WHERE conversation_id=$1 ORDER BY joined_at,user_id',
    [chat]
  )
  if (!members.rowCount) await db.query('DELETE FROM conversations WHERE id=$1', [chat])
  else if (!members.rows.some((m) => m.admin)) {
    const next = members.rows[0].user_id
    await db.query(
      'UPDATE conversation_members SET admin=true WHERE conversation_id=$1 AND user_id=$2',
      [chat, next]
    )
    await log(db, chat, next, 'became a group administrator')
  }
  return members.rowCount
}
export function groupRoutes(pool) {
  const router = Router()
  router.use(requireUser)
  router.post('/', async (req, res) => {
    const data = details.extend({ people: recipients }).parse(req.body)
    const chat = await transaction(pool, async (db) => {
      const created = (
        await db.query('INSERT INTO conversations(name,avatar) VALUES($1,$2) RETURNING id,name', [
          data.name,
          data.avatar,
        ])
      ).rows[0]
      await db.query(
        'INSERT INTO conversation_members(conversation_id,user_id,admin) VALUES($1,$2,true)',
        [created.id, req.user.id]
      )
      await log(db, created.id, req.user.id, 'created the group')
      await invite(db, created, req.user, data.people)
      return created
    })
    req.app.locals.live?.sync([req.user.id, ...data.people])
    res.status(201).json(chat)
  })
  router.post('/invitations/:id', async (req, res) => {
    const { accept } = z.strictObject({ accept: z.boolean() }).parse(req.body)
    const args = [id.parse(req.params.id), req.user.id]
    const chat = await transaction(pool, async (db) => {
      const group = (
        await db.query(
          `SELECT id FROM conversations WHERE name IS NOT NULL AND id IN
    (SELECT conversation_id FROM group_invites WHERE id=$1 AND recipient=$2) FOR UPDATE`,
          args
        )
      ).rows[0]
      if (!group) throw noChat()
      const result = await db.query(
        `DELETE FROM group_invites i WHERE id=$1 AND recipient=$2 AND expires_at>now() AND friends_with(sender,$2)
    AND EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id=i.conversation_id AND user_id=i.sender AND admin)`,
        args
      )
      if (!result.rowCount) throw noChat()
      await db.query('DELETE FROM notifications WHERE event_key=$1', ['group:' + args[0]])
      if (accept) {
        await db.query(
          `INSERT INTO conversation_members(conversation_id,user_id,visible_after,last_read)
     SELECT $1,$2,coalesce(max(id),0),coalesce(max(id),0) FROM messages WHERE conversation_id=$1`,
          [group.id, req.user.id]
        )
        await log(db, group.id, req.user.id, 'joined the group')
      }
      return group.id
    })
    req.app.locals.live?.sync([req.user.id])
    req.app.locals.live?.chat(chat, req.user.id, 'members')
    res.json({ id: accept ? chat : null })
  })
  router.post('/:id/invitations', async (req, res) => {
    const { people } = z.strictObject({ people: recipients }).parse(req.body)
    const chat = id.parse(req.params.id)
    await transaction(pool, async (db) => {
      const me = await admin(db, chat, req.user.id)
      await invite(db, { id: chat, name: me.name }, req.user, people)
    })
    req.app.locals.live?.sync([req.user.id, ...people])
    res.sendStatus(204)
  })
  router.delete('/:id/invitations/:invite', async (req, res) => {
    const chat = id.parse(req.params.id)
    const recipient = await transaction(pool, async (db) => {
      await admin(db, chat, req.user.id)
      const row = (
        await db.query(
          'DELETE FROM group_invites WHERE conversation_id=$1 AND id=$2 RETURNING recipient,id',
          [chat, id.parse(req.params.invite)]
        )
      ).rows[0]
      if (!row) throw noChat()
      await db.query('DELETE FROM notifications WHERE event_key=$1', ['group:' + row.id])
      return row.recipient
    })
    req.app.locals.live?.sync([req.user.id, recipient])
    res.sendStatus(204)
  })
  router.patch('/:id', async (req, res) => {
    const chat = id.parse(req.params.id)
    const { name, avatar } = details.parse(req.body)
    await transaction(pool, async (db) => {
      await admin(db, chat, req.user.id)
      await db.query('UPDATE conversations SET name=$2,avatar=$3 WHERE id=$1', [chat, name, avatar])
      await log(db, chat, req.user.id, 'updated the group to “' + name + '”')
    })
    req.app.locals.live?.chat(chat, req.user.id, 'members')
    res.sendStatus(204)
  })
  router.post('/:id/members/:target', async (req, res) => {
    const chat = id.parse(req.params.id),
      target = id.parse(req.params.target)
    const { action } = z
      .strictObject({ action: z.enum(['promote', 'demote', 'remove', 'leave']) })
      .parse(req.body)
    const withdrawn = await transaction(pool, async (db) => {
      const me = await access(db, chat, req.user.id, true)
      if (
        !me.name ||
        (action === 'leave' ? target !== req.user.id : !me.admin || target === req.user.id)
      )
        throw noChat()
      const person = (
        await db.query(
          `SELECT u.username,m.admin FROM conversation_members m JOIN users u ON u.id=m.user_id
     WHERE m.conversation_id=$1 AND m.user_id=$2`,
          [chat, target]
        )
      ).rows[0]
      if (!person) throw noChat()
      const invitations =
        action === 'promote'
          ? []
          : (
              await db.query(
                `DELETE FROM group_invites WHERE conversation_id=$1 AND sender=$2 RETURNING recipient,id`,
                [chat, target]
              )
            ).rows
      if (invitations.length)
        await db.query('DELETE FROM notifications WHERE event_key=ANY($1::text[])', [
          invitations.map((i) => 'group:' + i.id),
        ])
      if (action === 'leave' || action === 'remove') {
        await log(
          db,
          chat,
          req.user.id,
          action === 'leave' ? 'left the group' : 'removed @' + person.username
        )
        await leaveGroup(db, chat, target)
      } else {
        const promote = action === 'promote'
        if (person.admin === promote) throw problem(409, 'This role has changed.')
        await db.query(
          'UPDATE conversation_members SET admin=$3 WHERE conversation_id=$1 AND user_id=$2',
          [chat, target, promote]
        )
        await log(
          db,
          chat,
          req.user.id,
          (promote ? 'made @' : 'removed administrator access for @') +
            person.username +
            (promote ? ' an administrator' : '')
        )
      }
      return invitations.map((i) => i.recipient)
    })
    req.app.locals.live?.relationships([target, ...withdrawn])
    req.app.locals.live?.chat(chat, req.user.id, 'members')
    res.sendStatus(204)
  })
  return router
}
