import { Router } from 'express'
import { z } from 'zod'
import { transaction } from './database.js'
import { requireUser, problem, id } from './util.js'
import { notify, cursor } from './notifications.js'

const text = z
  .string()
  .trim()
  .min(1, 'Write a message.')
  .max(4000, 'Use at most 4,000 characters.')
  .refine((s) => !s.includes('\0'), 'Unsupported character.')
const input = z.strictObject({ body: text, clientId: id, replyTo: cursor.nullable().optional() })
export const noChat = () => problem(403, 'This conversation is unavailable.')
export async function access(db, chat, user, write = false) {
  if (write) await db.query('SELECT id FROM conversations WHERE id=$1 FOR UPDATE', [chat])
  const row = (
    await db.query(
      `SELECT a.*,c.name,c.avatar FROM chat_access a JOIN conversations c ON c.id=a.conversation_id
   WHERE a.conversation_id=$1 AND a.user_id=$2`,
      [chat, user]
    )
  ).rows[0]
  if (!row) throw noChat()
  return row
}

export async function inbox(pool, user) {
  const result = await pool.query(
    `SELECT c.id,c.name IS NOT NULL AS "group",m.admin,m.muted,m.last_read AS "lastRead",
    coalesce(c.name,u.full_name) AS name,coalesce(u.avatar,c.avatar) AS avatar,u.id AS peer,
    last.id AS "latestId",left(last.body,160) AS preview,last.deleted,last.system,
    coalesce(last.created_at,c.created_at) AS "updatedAt",last.sender_id AS sender,
    (SELECT count(*)::int FROM messages msg WHERE msg.conversation_id=c.id AND msg.id>m.last_read
      AND msg.sender_id<>$1 AND NOT msg.deleted AND NOT msg.system AND NOT is_blocked(msg.sender_id,$1)) AS unread
    FROM chat_access m JOIN conversations c ON c.id=m.conversation_id
    LEFT JOIN users u ON u.id=CASE WHEN c.first_user=$1 THEN c.second_user ELSE c.first_user END
    LEFT JOIN LATERAL (SELECT id,body,deleted,system,created_at,sender_id FROM messages
      WHERE conversation_id=c.id AND id>m.visible_after AND NOT is_blocked(sender_id,$1)
      ORDER BY id DESC LIMIT 1) last ON true
    WHERE m.user_id=$1 ORDER BY "updatedAt" DESC`,
    [user]
  )
  return result.rows
}
export async function history(pool, user, chat, query) {
  const { before, after, q } = z
    .strictObject({
      before: cursor.optional(),
      after: cursor.optional(),
      q: z.string().trim().max(100).default(''),
    })
    .parse(query)
  if (before && after) throw problem(400, 'Choose one cursor.')
  return transaction(pool, async (db) => {
    await db.query('SELECT id FROM conversations WHERE id=$1 FOR SHARE', [chat])
    const me = await access(db, chat, user)
    const messages = await db.query(
      `SELECT m.id,m.sender_id AS sender,m.body,m.version,m.deleted,m.system,m.created_at AS "createdAt",
    m.edited_at AS "editedAt",u.username,CASE WHEN m.sender_id=$2 THEN m.client_id END AS "clientId",
    CASE WHEN r.id IS NOT NULL THEN json_build_object('id',r.id::text,'body',left(r.body,160),'username',ru.username,'deleted',r.deleted) END AS reply
    FROM messages m JOIN users u ON u.id=m.sender_id
    LEFT JOIN messages r ON r.id=m.reply_to AND r.conversation_id=m.conversation_id AND r.id>$3 AND NOT is_blocked(r.sender_id,$2)
    LEFT JOIN users ru ON ru.id=r.sender_id
    WHERE m.conversation_id=$1 AND m.id>$3 AND NOT is_blocked(m.sender_id,$2)
     AND ($4::bigint IS NULL OR m.id<$4) AND ($5::bigint IS NULL OR m.id>$5)
     AND ($6='' OR (NOT m.deleted AND strpos(lower(m.body),lower($6))>0))
    ORDER BY m.id ${after ? 'ASC' : 'DESC'} LIMIT 41`,
      [chat, user, me.visible_after, before, after, q]
    )
    const members = await db.query(
      `SELECT u.id,u.username,
    CASE WHEN (u.show_profile AND NOT is_blocked(u.id,$2)) OR friends_with(u.id,$2) OR u.id=$2 THEN u.full_name ELSE u.username END AS "fullName",
    CASE WHEN (u.show_profile AND NOT is_blocked(u.id,$2)) OR friends_with(u.id,$2) OR u.id=$2 THEN u.avatar ELSE 'initials' END AS avatar,
    m.admin,CASE WHEN NOT is_blocked(u.id,$2) THEN m.last_read END AS "lastRead"
    FROM conversation_members m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=$1 ORDER BY m.admin DESC,m.joined_at,u.username`,
      [chat, user]
    )
    const invitations = me.admin
      ? (
          await db.query(
            `SELECT i.id,u.username,u.id AS recipient FROM group_invites i JOIN users u ON u.id=i.recipient
     WHERE i.conversation_id=$1 AND i.expires_at>now()`,
            [chat]
          )
        ).rows
      : []
    const items = messages.rows.slice(0, 40)
    return {
      items: after ? items : items.reverse(),
      more: messages.rowCount > 40,
      members: members.rows,
      invitations,
    }
  })
}
export async function sendMessage(pool, live, user, chat, data) {
  id.parse(chat)
  const { body, clientId, replyTo } = input.parse(data)
  const result = await transaction(pool, async (db) => {
    const me = await access(db, chat, user, true)
    // Serialize concurrent sends by one account across separate conversations.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,6))', [user])
    const existing = (
      await db.query('SELECT id,conversation_id FROM messages WHERE sender_id=$1 AND client_id=$2', [
        user,
        clientId,
      ])
    ).rows[0]
    if (existing) {
      if (existing.conversation_id !== chat || BigInt(existing.id) <= BigInt(me.visible_after))
        throw problem(409, 'Use a fresh message identifier.')
      return { id: existing.id, duplicate: true }
    }
    if (replyTo) {
      const found = await db.query(
        `SELECT 1 FROM messages WHERE conversation_id=$1 AND id=$2 AND id>$3 AND NOT deleted AND NOT system AND NOT is_blocked(sender_id,$4)`,
        [chat, replyTo, me.visible_after, user]
      )
      if (!found.rowCount) throw problem(400, 'Choose an available message to reply to.')
    }
    const recent = await db.query(
      "SELECT 1 FROM messages WHERE sender_id=$1 AND NOT system AND created_at>now()-interval '1 minute' LIMIT 1 OFFSET 59",
      [user]
    )
    if (recent.rowCount) throw problem(429, 'Please wait a moment before sending more messages.')
    const message = (
      await db.query(
        `INSERT INTO messages(conversation_id,sender_id,client_id,body,reply_to) VALUES($1,$2,$3,$4,$5) RETURNING id`,
        [chat, user, clientId, body, replyTo]
      )
    ).rows[0]
    const targets = (
      await db.query('SELECT user_id FROM chat_access WHERE conversation_id=$1 AND NOT muted', [chat])
    ).rows.map((r) => r.user_id)
    const author = (await db.query('SELECT username FROM users WHERE id=$1', [user])).rows[0]
    await notify(db, {
      users: targets,
      actor: user,
      chat,
      link: '/messages/' + chat,
      category: 'messages',
      title: '@' + author.username + (me.name ? ' posted in ' + me.name : ' sent you a message'),
    })
    return message
  })
  if (!result.duplicate) live?.chat(chat, user, 'new', result.id)
  return result
}
export function messageRoutes(pool) {
  const router = Router()
  router.use(requireUser)
  router.post('/direct', async (req, res) => {
    const { peer } = z.strictObject({ peer: id }).parse(req.body)
    const user = req.user.id
    const chat = await transaction(pool, async (db) => {
      const pair = [user, peer].sort()
      await db.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [pair])
      if (!(await db.query('SELECT friends_with($1,$2) AS ok', pair)).rows[0].ok) throw noChat()
      const item = (
        await db.query(
          `INSERT INTO conversations(first_user,second_user) VALUES($1,$2)
    ON CONFLICT(first_user,second_user) DO UPDATE SET first_user=excluded.first_user RETURNING id`,
          pair
        )
      ).rows[0]
      await db.query(
        'INSERT INTO conversation_members(conversation_id,user_id) VALUES($1,$2),($1,$3) ON CONFLICT DO NOTHING',
        [item.id, ...pair]
      )
      return item
    })
    req.app.locals.live?.chat(chat.id, user, 'members')
    res.json(chat)
  })
  router.get('/:id', async (req, res) =>
    res.json(await history(pool, req.user.id, id.parse(req.params.id), req.query))
  )
  router.post('/:id', async (req, res) =>
    res.json(await sendMessage(pool, req.app.locals.live, req.user.id, req.params.id, req.body))
  )
  router.patch('/:id/read', async (req, res) => {
    const { through } = z.strictObject({ through: cursor }).parse(req.body)
    const chat = id.parse(req.params.id),
      user = req.user.id
    const changed = await transaction(pool, async (db) => {
      const me = await access(db, chat, user, true)
      if (BigInt(through) <= BigInt(me.last_read)) return false
      const found = await db.query(
        'SELECT 1 FROM messages WHERE conversation_id=$1 AND id=$2 AND NOT is_blocked(sender_id,$3)',
        [chat, through, user]
      )
      if (!found.rowCount) throw noChat()
      await db.query(
        'UPDATE conversation_members SET last_read=greatest(last_read,$3) WHERE conversation_id=$1 AND user_id=$2',
        [chat, user, through]
      )
      await db.query(
        `UPDATE notifications SET opened=true WHERE user_id=$1 AND conversation_id=$2 AND category='messages' AND NOT opened AND created_at<=(SELECT created_at FROM messages WHERE id=$3)`,
        [user, chat, through]
      )
      return true
    })
    if (changed) req.app.locals.live?.chat(chat, user, 'read')
    res.sendStatus(204)
  })
  router.patch('/:id/mute', async (req, res) => {
    const { muted } = z.strictObject({ muted: z.boolean() }).parse(req.body)
    const chat = id.parse(req.params.id),
      user = req.user.id
    await transaction(pool, async (db) => {
      await access(db, chat, user, true)
      await db.query(
        'UPDATE conversation_members SET muted=$3 WHERE conversation_id=$1 AND user_id=$2',
        [chat, user, muted]
      )
    })
    req.app.locals.live?.sync([user])
    res.sendStatus(204)
  })
  async function alter(req, res) {
    const chat = id.parse(req.params.id),
      user = req.user.id,
      key = cursor.parse(req.params.key)
    const remove = req.method === 'DELETE'
    const data = z
      .strictObject({ version: z.number().int().positive(), ...(remove ? {} : { body: text }) })
      .parse(req.body)
    await transaction(pool, async (db) => {
      const me = await access(db, chat, user, true)
      const changed = await db.query(
        `UPDATE messages SET deleted=$5,body=$6,version=version+1,edited_at=clock_timestamp()
    WHERE conversation_id=$1 AND id=$2 AND sender_id=$3 AND version=$4 AND id>$7 AND NOT deleted AND NOT system`,
        [chat, key, user, data.version, remove, remove ? '' : data.body, me.visible_after]
      )
      if (!changed.rowCount) throw problem(409, 'This message has changed or cannot be edited.')
    })
    req.app.locals.live?.chat(chat, user, 'edit', key)
    res.sendStatus(204)
  }
  router.patch('/:id/:key', alter)
  router.delete('/:id/:key', alter)
  return router
}
