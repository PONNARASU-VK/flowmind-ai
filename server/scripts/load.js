import { lab } from './release-lab.js'
import { createApp } from '../src/app.js'
import { attachLive } from '../src/live.js'
import { io } from 'socket.io-client'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import bcrypt from 'bcrypt'

// Workload is deliberately fixed and can only run on an in-process app with
// fresh local accounts. There is no configurable external target.
const now = () => performance.now()
const round = (n) => Math.round(n * 100) / 100
function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (p) => round(sorted[Math.ceil(p * sorted.length) - 1])
  return { count: sorted.length, p50: at(0.5), p95: at(0.95) }
}

async function seed(pool, password) {
  const users = (
    await pool.query(
      `INSERT INTO users(email,username,full_name,password_hash,verified_at)
 SELECT 'lab'||i||'@example.test','lab'||i,'Local tester',$1,now() FROM generate_series(1,50) i RETURNING id,email`,
      [await bcrypt.hash(password, 4)]
    )
  ).rows
  await pool.query(`INSERT INTO workspaces(name,kind,owner_id) SELECT 'Personal','personal',id FROM users;
 INSERT INTO workspace_members SELECT id,owner_id,'owner' FROM workspaces;
 INSERT INTO tasks(workspace_id,title,due_at) SELECT id,'Task '||i,now()+interval '1 day' FROM workspaces CROSS JOIN generate_series(1,20) i`)
  const groups = []
  for (let i = 0; i < users.length; i += 5) {
    const members = users.slice(i, i + 5)
    const { id } = (await pool.query("INSERT INTO conversations(name) VALUES ('Pilot') RETURNING id"))
      .rows[0]
    await pool.query(
      'INSERT INTO conversation_members(conversation_id,user_id) SELECT $1,unnest($2::uuid[])',
      [id, members.map((u) => u.id)]
    )
    for (const u of members) u.room = id
    groups.push(members)
  }
  return { users, groups }
}

await lab(async ({ pool, config }) => {
  const password = randomUUID()
  const { groups, users } = await seed(pool, password)
  const app = createApp(pool, config)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const stop = attachLive(server, app, pool, config)
  let measuring = false,
    errors = 0,
    waiting = 0,
    peak = 0
  const samples = {
    api: [],
    plan: [],
    social: [],
    analytics: [],
    messages: [],
    tasks: [],
    ack: [],
    event: [],
    delivery: [],
    checkout: [],
    reconnect: [],
  }
  const connect = pool.connect.bind(pool)
  pool.connect = (cb) => {
    const start = now()
    if (measuring && pool.idleCount === 0 && pool.totalCount === config.poolMax)
      waiting = Math.max(waiting, pool.waitingCount + 1)
    const record = () => {
      if (measuring) samples.checkout.push(now() - start)
    }
    if (cb)
      return connect((...args) => {
        record()
        cb(...args)
      })
    return connect().then((client) => {
      record()
      return client
    })
  }
  async function api(user, path, body) {
    const start = now()
    const headers = { Origin: config.origin }
    if (user.cookie) headers.Cookie = user.cookie
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrf })
    try {
      const r = await fetch(base + '/api/' + path, {
        headers,
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      })
      if (!r.ok) throw Error(path.split('/')[0] + ' returned ' + r.status)
      const result = await r.json()
      const cookie = r.headers.get('set-cookie')
      if (cookie) user.cookie = cookie.split(';')[0]
      if (result.csrf) user.csrf = result.csrf
      return result
    } catch (e) {
      errors++
      throw e
    } finally {
      if (measuring) {
        const elapsed = now() - start
        samples.api.push(elapsed)
        samples[path.split('/')[0]].push(elapsed)
      }
    }
  }
  async function subscribe(u) {
    const socket = (u.socket = io(base, {
      extraHeaders: { Cookie: u.cookie, Origin: config.origin },
      auth: { csrf: u.csrf },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    }))
    await once(socket, 'connect', { signal: AbortSignal.timeout(10000) })
    const sub = await socket.timeout(10000).emitWithAck('subscribe', { kind: 'chat', id: u.room })
    assert.ok(sub.ok, 'Subscription failed')
  }
  async function write(u) {
    const result = await u.socket.timeout(10000).emitWithAck('message:send', {
      id: u.room,
      clientId: randomUUID(),
      body: 'Planning our next meeting.',
    })
    assert.ok(result.ok, 'Message not acknowledged')
    return result.id
  }
  async function exchange(group, turn) {
    const author = group[turn]
    const start = now()
    const deliveries = group
      .filter((u) => u !== author)
      .map(async (u) => {
        const [evt] = await once(u.socket, 'chat:changed', { signal: AbortSignal.timeout(12000) })
        assert.equal(evt.kind, 'new')
        assert.equal(evt.id, u.room)
        samples.event.push(now() - start)
        const result = await api(u, 'messages/' + u.room)
        assert.ok(result.items.some((m) => m.id === evt.messageId))
        samples.delivery.push(now() - start)
        return evt.messageId
      })
    const ack = write(author).then((id) => {
      samples.ack.push(now() - start)
      return id
    })
    const [id, ...received] = await Promise.all([ack, ...deliveries])
    assert.ok(
      received.every((r) => r === id),
      'Unexpected delivery'
    )
  }
  let timer
  try {
    for (const group of groups) {
      await Promise.all(
        group.map(async (u) => {
          await api(u, 'auth/session')
          await api(u, 'auth/login', { email: u.email, password })
          await subscribe(u)
        })
      )
    }
    assert.equal(users.filter((u) => u.socket.connected).length, 50)
    const memory = () => {
      peak = Math.max(peak, process.memoryUsage.rss())
    }
    memory()
    timer = setInterval(memory, 50)
    const before = process.cpuUsage()
    const start = now()
    measuring = true
    for (let n = 0; n < 5; n++) {
      await Promise.all([
        ...groups.map((group) => exchange(group, n)),
        ...users.map((u, i) => {
          const path = ['plan', 'analytics', 'social', 'messages/' + u.room, 'tasks'][(n + i) % 5]
          return api(
            u,
            path,
            path === 'tasks'
              ? { title: 'Review the notes', dueAt: new Date(Date.now() + 86400000).toISOString() }
              : undefined
          )
        }),
      ])
    }
    assert.equal(users.filter((u) => u.socket.connected).length, 50)
    await Promise.all(
      groups.map(async ([peer, author]) => {
        peer.socket.disconnect()
        const id = await write(author)
        const started = now()
        await subscribe(peer)
        const history = await api(peer, 'messages/' + peer.room)
        assert.equal(history.items.filter((m) => m.id === id).length, 1)
        samples.reconnect.push(now() - started)
      })
    )
    const elapsed = now() - start
    const cpu = process.cpuUsage(before)
    measuring = false
    memory()
    assert.equal(samples.api.length, 460)
    assert.equal(samples.delivery.length, 200)
    assert.equal(users.filter((u) => u.socket.connected).length, 50)
    assert.equal((await pool.query('SELECT count(*)::int AS total FROM messages')).rows[0].total, 60)
    console.log(
      JSON.stringify(
        {
          users: 50,
          groups: groups.length,
          pool: config.poolMax,
          peakWaiters: waiting,
          httpErrors: errors,
          elapsedMs: round(elapsed),
          nodeCpuPercentOfOneCore: round((cpu.user + cpu.system) / (elapsed * 10)),
          peakNodeRssMiB: round(peak / 1048576),
          ms: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v)])),
        },
        null,
        2
      )
    )
  } finally {
    clearInterval(timer)
    for (const u of users) u.socket?.disconnect()
    await stop()
    await app.locals.store.close()
  }
})
