import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { io } from 'socket.io-client'
import { attachLive } from '../src/live.js'
import { deliverReminders } from '../src/notifications.js'

export function socialTests(signup, env) {
  async function person(suffix) {
    const b = await signup('soc' + suffix)
    const user = b.auth.user
    const call = async (path, method = 'get', body, status = 200, workspace) => {
      const request = b.agent[method]('/api/' + path).set('X-CSRF-Token', b.auth.csrf)
      if (workspace) request.set('X-Workspace-Id', workspace)
      const response = await request.send(body)
      assert.equal(response.status, status, path + ' ' + response.status + ' ' + response.body.error)
      return response.body
    }
    const visibility = (changes = {}) =>
      call('users/me', 'patch', {
        username: user.username,
        fullName: user.fullName,
        timezone: user.timezone,
        avatar: user.avatar,
        discoverable: true,
        showPresence: true,
        showLastSeen: true,
        ...changes,
      })
    return {
      ...b,
      user,
      call,
      visibility,
      action: (other, action, status = 204) =>
        call('friends/' + other.user.id, 'post', { action }, status),
    }
  }
  async function pair(a, b) {
    await b.visibility()
    await a.action(b, 'request')
    await b.action(a, 'accept')
  }
  test('discovery is opt-in, requests are directional, blocks are mutual and contact results exclude email', async () => {
    const a = await person('a'),
      b = await person('b')
    const search = () => a.call('friends/search?q=' + b.user.username)
    assert.equal((await search()).people.length, 0)
    await a.action(b, 'request', 404)
    await b.visibility({ showProfile: false })
    const { people } = await search()
    assert.equal(people[0].fullName, b.user.username)
    assert.ok(!('email' in people[0]))
    await a.action(b, 'request')
    await a.action(b, 'request', 409)
    await a.action(b, 'accept', 404)
    await a.action(b, 'cancel')
    await a.action(b, 'request')
    await b.action(a, 'decline')
    await pair(a, b)
    assert.equal((await a.call('social')).friends.length, 1)
    await a.action(b, 'remove')
    await pair(a, b)
    await b.action(a, 'block')
    await a.action(b, 'request', 404)
    assert.equal((await search()).people.length, 0)
    assert.equal((await b.call('social')).blocked[0].id, a.user.id)
    await b.action(a, 'unblock')
    assert.equal((await a.call('social')).friends.length, 0)
  })
  test('direct messages enforce sender identity, cursor pages, reply visibility, edits, receipts and mute', async () => {
    const a = await person('ma'),
      b = await person('mb'),
      stranger = await person('mc')
    const peer = b.user.id
    await a.call('messages/direct', 'post', { peer }, 403)
    await pair(a, b)
    const { id } = await a.call('messages/direct', 'post', { peer })
    const path = 'messages/' + id
    assert.equal((await b.call('messages/direct', 'post', { peer: a.user.id })).id, id)
    await stranger.call(path, 'get', undefined, 403)
    const data = { body: 'Review the draft', clientId: randomUUID() }
    await stranger.call(path, 'post', data, 403)
    await a.call(path, 'post', { ...data, sender: b.user.id }, 400)
    const first = await a.call(path, 'post', data)
    assert.equal((await a.call(path, 'post', data)).id, first.id)
    assert.equal((await b.call('social')).conversations[0].unread, 1)
    await b.call(path + '/read', 'patch', { through: first.id }, 204)
    assert.equal((await a.call(path)).members.find((m) => m.id === peer).lastRead, first.id)
    await b.call(path + '/' + first.id, 'patch', { body: 'Not mine', version: 1 }, 409)
    await a.call(path + '/' + first.id, 'patch', { body: 'Revised', version: 1 }, 204)
    await b.call(path, 'post', { body: 'Looks good', clientId: randomUUID(), replyTo: first.id })
    assert.equal((await a.call(path)).items[1].reply.body, 'Revised')
    await a.call(path + '/' + first.id, 'delete', { version: 2 }, 204)
    assert.equal((await b.call(path)).items[1].reply.deleted, true)
    await b.call(path + '/mute', 'patch', { muted: true }, 204)
    const count = (await b.call('social')).unread
    for (let i = 0; i < 41; i++)
      await a.call(path, 'post', { clientId: randomUUID(), body: 'Message ' + i })
    const latest = await b.call(path)
    assert.equal(latest.items.length, 40)
    assert.equal(latest.more, true)
    assert.equal((await b.call(path + '?before=' + latest.items[0].id)).items.length, 3)
    assert.equal((await b.call(path + '?q=message%2040')).items.length, 1)
    assert.equal((await b.call('social')).unread, count)
    await b.action(a, 'block')
    await a.call(path, 'post', data, 403)
    await a.call(path, 'get', undefined, 403)
    assert.equal((await b.call('social')).conversations.length, 0)
  })
  test('group invitations protect prior history, enforce administrators, filter blocks and revoke removed members', async () => {
    const a = await person('ga'),
      b = await person('gb'),
      c = await person('gc')
    await pair(a, b)
    await pair(a, c)
    const group = await a.call('groups', 'post', { name: 'Study', people: [b.user.id, c.user.id] }, 201)
    const path = 'messages/' + group.id,
      manage = 'groups/' + group.id
    await a.call(path, 'post', { body: 'Before membership', clientId: randomUUID() })
    await b.call(path, 'get', undefined, 403)
    for (const p of [b, c]) {
      const invite = (await p.call('social')).invites[0]
      await p.call('groups/invitations/' + invite.id, 'post', { accept: true })
      await p.call('groups/invitations/' + invite.id, 'post', { accept: true }, 403)
    }
    assert.ok(!(await b.call(path)).items.some((row) => row.body === 'Before membership'))
    await b.call(manage, 'patch', { name: 'Illegal' }, 403)
    await a.call(manage + '/members/' + b.user.id, 'post', { action: 'promote' }, 204)
    await b.call(manage, 'patch', { name: 'Exam group', avatar: 'orbit' }, 204)
    await b.action(c, 'block')
    await c.call(path, 'post', { clientId: randomUUID(), body: 'Hidden from blocked users' })
    assert.equal((await b.call(path + '?q=Hidden')).items.length, 0)
    assert.equal((await a.call(path + '?q=Hidden')).items.length, 1)
    await a.call(manage + '/members/' + c.user.id, 'post', { action: 'remove' }, 204)
    await c.call(path, 'get', undefined, 403)
    await a.call(manage + '/members/' + a.user.id, 'post', { action: 'leave' }, 204)
    await a.call(path, 'get', undefined, 403)
    assert.equal((await b.call(path)).members.length, 1)
  })
  test('account export and deletion remove authored messages, preserve other members and hand off administration', async () => {
    const a = await person('xa'),
      b = await person('xb')
    await pair(a, b)
    const dm = await a.call('messages/direct', 'post', { peer: b.user.id })
    await a.call('messages/' + dm.id, 'post', { clientId: randomUUID(), body: 'Direct message' })
    const chat = await a.call('groups', 'post', { name: 'Project', people: [b.user.id] }, 201)
    const invite = (await b.call('social')).invites[0]
    await b.call('groups/invitations/' + invite.id, 'post', { accept: true })
    const path = 'messages/' + chat.id
    const sent = await a.call(path, 'post', { clientId: randomUUID(), body: 'Group message' })
    await b.call(path, 'post', { clientId: randomUUID(), body: 'Keep this reply', replyTo: sent.id })
    const exported = await a.call('users/me/export')
    assert.deepEqual(exported.authored_messages.map((m) => m.body).sort(), [
      'Direct message',
      'Group message',
    ])
    await a.call(
      'users/me',
      'delete',
      { current: a.input.password, confirmation: a.user.username },
      204
    )
    assert.equal((await b.call('social')).friends.length, 0)
    await b.call('messages/' + dm.id, 'get', undefined, 403)
    const history = await b.call(path)
    assert.equal(history.members.length, 1)
    assert.equal(history.members[0].admin, true)
    assert.deepEqual(
      history.items.filter((m) => !m.system).map((m) => m.body),
      ['Keep this reply']
    )
    assert.equal(history.items.find((m) => !m.system).reply, null)
  })
  test('notification preferences, task assignment, completion, reminders and deletion persist', async () => {
    const a = await person('na'),
      b = await person('nb')
    const { space } = await a.call('workspaces', 'post', { name: 'Class', kind: 'team' }, 201)
    await a.call(
      'space/invitations',
      'post',
      { username: b.user.username, role: 'member' },
      204,
      space.id
    )
    const invite = (await b.call('workspaces')).invitations[0]
    assert.equal((await b.call('notifications')).items[0].category, 'workspaces')
    await b.call('invitations/' + invite.id, 'post', { accept: true })
    await b.call('notifications/preferences', 'patch', { projects: false }, 204)
    await a.call('projects', 'post', { name: 'Homework' }, 201, space.id)
    assert.equal((await b.call('social')).unread, 0)
    const data = {
      title: 'Homework task',
      assignees: [b.user.id],
      dueAt: new Date(Date.now() + 60000).toISOString(),
      reminder: 5,
    }
    const { item } = await a.call('tasks', 'post', data, 201, space.id)
    assert.equal((await b.call('notifications')).items[0].category, 'tasks')
    await deliverReminders(env().pool)
    await deliverReminders(env().pool)
    assert.equal(
      (await b.call('notifications')).items.filter((i) => i.category === 'reminders').length,
      1
    )
    await a.call(
      'tasks/' + item.id + '/move',
      'patch',
      { status: 'done', version: item.version },
      200,
      space.id
    )
    const latest = (await b.call('notifications')).items[0]
    assert.match(latest.title, /completed/)
    await a.call('notifications/' + latest.id, 'delete', {}, 404)
    await b.call('notifications/' + latest.id, 'delete', {}, 204)
    await b.call('notifications/read', 'patch', {}, 204)
    assert.equal((await b.call('social')).unread, 0)
  })
  test('real Socket.IO clients enforce origin, session, group and workspace boundaries, reconnect and deduplicate', async (t) => {
    const { app, pool, config } = env()
    const a = await person('la'),
      b = await person('lb'),
      c = await person('lc')
    await a.visibility()
    await pair(a, b)
    const { id } = await a.call('messages/direct', 'post', { peer: b.user.id })
    const { spaces } = await a.call('workspaces')
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const stop = attachLive(server, app, pool, config)
    const sockets = []
    t.after(async () => {
      for (const s of sockets) s.disconnect()
      await stop()
    })
    function connect(user, origin = config.origin, csrf = user.auth.csrf) {
      const client = io('http://127.0.0.1:' + server.address().port, {
        extraHeaders: { Cookie: user.cookie(), Origin: origin },
        auth: { csrf },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      })
      sockets.push(client)
      return client
    }
    const next = (socket, event) =>
      once(socket, event, { signal: AbortSignal.timeout(4500) }).then(([data]) => data)
    await next(connect(a, 'https://unrelated.example'), 'connect_error')
    await next(connect(a, config.origin, 'wrong'), 'connect_error')
    const one = connect(a),
      two = connect(b),
      otherTab = connect(a),
      outsider = connect(c)
    await Promise.all([one, two, otherTab, outsider].map((s) => next(s, 'connect')))
    const ack = (s, event, data) => s.timeout(4000).emitWithAck(event, data)
    const chat = { kind: 'chat', id }
    assert.equal((await ack(outsider, 'subscribe', chat)).ok, false)
    assert.equal((await ack(outsider, 'subscribe', { kind: 'workspace', id: spaces[0].id })).ok, false)
    for (const s of [one, two]) assert.equal((await ack(s, 'subscribe', chat)).ok, true)
    const typing = next(two, 'typing')
    await ack(one, 'typing', { id, active: true })
    assert.equal((await typing).user, a.user.id)
    const data = { id, body: 'First', clientId: randomUUID() }
    const changed = next(two, 'chat:changed')
    const receipt = await ack(one, 'message:send', data)
    assert.ok(receipt.ok)
    assert.equal((await changed).messageId, receipt.id)
    assert.equal((await ack(one, 'message:send', data)).duplicate, true)
    assert.equal((await ack(outsider, 'message:send', data)).ok, false)
    one.disconnect()
    assert.equal((await b.call('social')).friends[0].online, true)
    two.disconnect()
    await ack(otherTab, 'message:send', { ...data, clientId: randomUUID(), body: 'Missed' })
    const connected = next(two, 'connect')
    two.connect()
    await connected
    assert.equal((await b.call('messages/' + id + '?after=' + receipt.id)).items[0].body, 'Missed')
    await b.action(a, 'block')
    assert.equal((await ack(otherTab, 'message:send', { ...data, clientId: randomUUID() })).ok, false)
    const ended = next(otherTab, 'disconnect')
    await a.call('auth/logout', 'post', {}, 204)
    await ended
  })
}
