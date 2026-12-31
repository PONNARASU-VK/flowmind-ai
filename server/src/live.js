import { Server } from 'socket.io'
import { z } from 'zod'
import { id, problem } from './util.js'
import { access, sendMessage } from './messages.js'
import { deliverReminders } from './notifications.js'

const activeSession = `SELECT s.sid FROM session s JOIN users u ON u.id=(s.sess->>'userId')::uuid
 WHERE s.sid=ANY($1::text[]) AND s.expire>now() AND u.verified_at IS NOT NULL AND NOT u.suspended
 AND (s.sess->>'expires')::bigint>extract(epoch FROM now())*1000
 AND (s.sess->>'version')::int=u.auth_version`
const room = (kind, key) => kind + ':' + key
const subscription = z.strictObject({ kind: z.enum(['chat', 'workspace']), id })
const typing = z.strictObject({ id, active: z.boolean() })

export function attachLive(server, app, pool, config) {
  // Keep the PostgreSQL pool open until outstanding broadcasts and presence
  // changes caused by socket shutdown have drained.
  const inflight = new Set()
  function track(job) {
    inflight.add(job)
    const done = () => inflight.delete(job)
    job.then(done, done)
    return job
  }
  const safely =
    (fn) =>
    (...args) => {
      track(fn(...args)).catch((e) => console.warn('Live update failed', e.code || e.name))
    }
  const io = new Server(server, {
    serveClient: false,
    maxHttpBufferSize: 32768,
    allowRequest(req, accept) {
      const origin = req.headers.origin
      if (config.prod && req.headers['x-forwarded-proto'] !== 'https') return accept(null, false)
      const valid = origin ? origin === config.origin : req.headers['sec-fetch-site'] === 'same-origin'
      accept(null, valid)
    },
  })
  io.engine.use((req, res, next) =>
    req._query.sid ? next() : app.locals.sessionMiddleware(req, res, next)
  )
  io.use(async (socket, next) => {
    const s = socket.request.session
    if (!s?.userId || !s.csrf || s.csrf !== socket.handshake.auth?.csrf)
      return next(Error('Sign in again.'))
    socket.data.user = s.userId
    socket.data.sid = socket.request.sessionID
    try {
      if (!(await pool.query(activeSession, [[socket.data.sid]])).rowCount)
        return next(Error('Sign in again.'))
      next()
    } catch {
      next(Error('Unable to open live updates.'))
    }
  })

  const online = (user) => !!io.sockets.adapter.rooms.get(room('user', user))?.size
  // Check the database before sending to existing sockets. Old sessions can be
  // invalidated by a password change or a sign-out in another browser.
  async function verified(sockets) {
    if (!sockets.length) return []
    const valid = new Set(
      (await pool.query(activeSession, [sockets.map((s) => s.data.sid)])).rows.map((row) => row.sid)
    )
    for (const socket of sockets) if (!valid.has(socket.data.sid)) socket.disconnect(true)
    return sockets.filter((s) => s.connected && valid.has(s.data.sid))
  }
  async function targets(users) {
    const rooms = [...new Set(users)].map((user) => room('user', user))
    if (!rooms.length) return []
    return verified(await io.in(rooms).fetchSockets())
  }
  async function sync(users) {
    for (const socket of await targets(users)) socket.emit('sync')
  }
  async function peers(user) {
    const rows = await pool.query(
      `SELECT CASE WHEN sender=$1 THEN recipient ELSE sender END AS id
    FROM friendships WHERE accepted AND $1 IN(sender,recipient)`,
      [user]
    )
    return rows.rows.map((p) => p.id)
  }
  async function presence(user) {
    const row = (await pool.query('SELECT show_presence,show_last_seen FROM users WHERE id=$1', [user]))
      .rows[0]
    if (row?.show_presence || row?.show_last_seen) await sync(await peers(user))
  }
  async function authorize(socket, kind, key) {
    if (kind === 'chat') await access(pool, key, socket.data.user)
    else if (
      !(
        await pool.query('SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [
          key,
          socket.data.user,
        ])
      ).rowCount
    )
      throw problem(403, 'Workspace unavailable.')
  }
  async function refreshRooms(socket) {
    for (const kind of ['chat', 'workspace']) {
      const key = socket.data[kind]
      if (!key) continue
      try {
        await authorize(socket, kind, key)
      } catch {
        socket.leave(room(kind, key))
        delete socket.data[kind]
      }
    }
  }
  async function relationships(users) {
    for (const socket of await targets(users)) {
      await refreshRooms(socket)
      socket.emit('sync')
      socket.emit('permissions')
    }
  }
  async function chat(chatId, actor, kind, messageId) {
    const audience = await pool.query(
      `SELECT user_id FROM chat_access WHERE conversation_id=$1
    AND NOT is_blocked(user_id,$2)`,
      [chatId, actor]
    )
    for (const socket of await targets(audience.rows.map((r) => r.user_id))) {
      if (socket.rooms.has(room('chat', chatId)))
        socket.emit('chat:changed', { id: chatId, kind, messageId })
      socket.emit('sync')
    }
  }
  async function workspace(spaceId, previous = [], actor, privateOnly = false) {
    const rows = await pool.query('SELECT user_id FROM workspace_members WHERE workspace_id=$1', [
      spaceId,
    ])
    const members = new Set(rows.rows.map((r) => r.user_id))
    const users = privateOnly ? [actor] : [...members, ...previous]
    for (const socket of await targets(users)) {
      if (!members.has(socket.data.user)) {
        socket.leave(room('workspace', spaceId))
        socket.emit('permissions')
      } else if (socket.rooms.has(room('workspace', spaceId))) socket.emit('workspace:changed', spaceId)
      else socket.emit('directory')
      if (actor !== socket.data.user) socket.emit('sync')
    }
  }
  const live = {
    online,
    sync: safely(sync),
    chat: safely(chat),
    workspace: safely(workspace),
    relationships: safely(relationships),
    account: safely(async (user) => {
      if (user) await targets([user])
      else await verified([...io.sockets.sockets.values()])
      if (user) await sync([user, ...(await peers(user))])
    }),
  }
  app.locals.live = live
  io.on('connection', (socket) => {
    const user = socket.data.user
    const first = !online(user)
    socket.join(room('user', user))
    if (first) safely(presence)(user)
    let windowStart = Date.now(),
      count = 0
    // Session and room checks are asynchronous. Preserve packet order when a
    // user switches chats quickly, even if database calls take different times.
    let pending = Promise.resolve()
    function on(event, handler) {
      socket.on(event, async (payload, callback) => {
        const ack = typeof callback === 'function' ? callback : () => {}
        try {
          if (Date.now() - windowStart > 10000) {
            count = 0
            windowStart = Date.now()
          }
          if (++count > 90) throw problem(429, 'Slow down and try again shortly.')
          const current = pending.then(async () => {
            if (!socket.connected || !(await verified([socket])).length) return
            return handler(payload)
          })
          pending = current.catch(() => {})
          const data = await track(current)
          ack({ ok: true, ...data })
        } catch (e) {
          ack({
            ok: false,
            error: e.expose
              ? e.message
              : e instanceof z.ZodError
                ? 'Check the submitted details.'
                : 'Unable to complete this action.',
            status: e.status || 400,
          })
        }
      })
    }
    on('subscribe', async (data) => {
      const { kind, id: key } = subscription.parse(data)
      await authorize(socket, kind, key)
      if (socket.data[kind]) socket.leave(room(kind, socket.data[kind]))
      socket.data[kind] = key
      socket.join(room(kind, key))
    })
    on('unsubscribe', async (data) => {
      const { kind, id: key } = subscription.parse(data)
      if (socket.data[kind] === key) {
        socket.leave(room(kind, key))
        delete socket.data[kind]
      }
    })
    on('message:send', async (data) => {
      const { id: chatId, ...message } = data || {}
      return sendMessage(pool, live, user, chatId, message)
    })
    on('typing', async (data) => {
      const { id: chatId, active } = typing.parse(data)
      if (!socket.rooms.has(room('chat', chatId))) throw problem(403, 'Open this chat first.')
      await authorize(socket, 'chat', chatId)
      const allowed = await pool.query(
        'SELECT user_id FROM chat_access WHERE conversation_id=$1 AND user_id<>$2 AND NOT is_blocked(user_id,$2)',
        [chatId, user]
      )
      const users = new Set(allowed.rows.map((r) => r.user_id))
      const listeners = await io.in(room('chat', chatId)).fetchSockets()
      for (const target of await verified(listeners.filter((s) => users.has(s.data.user))))
        target.emit('typing', { id: chatId, user, active })
    })
    socket.on(
      'disconnect',
      safely(async () => {
        if (online(user)) return
        await pool.query('UPDATE users SET last_seen=now() WHERE id=$1 AND show_last_seen', [user])
        await presence(user)
      })
    )
  })
  const tick = safely(async () => {
    await verified([...io.sockets.sockets.values()])
    await sync(await deliverReminders(pool))
  })
  const timer = setInterval(tick, 30000)
  timer.unref()
  if (!config.test) tick()
  return async () => {
    clearInterval(timer)
    await new Promise((resolve) => io.close(resolve))
    while (inflight.size) await Promise.allSettled([...inflight])
    delete app.locals.live
  }
}
