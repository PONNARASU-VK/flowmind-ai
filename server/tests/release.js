import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { io } from 'socket.io-client'
import request from 'supertest'
import { platformRole } from '../scripts/platform-role.js'
import { attachLive } from '../src/live.js'
import { createApp } from '../src/app.js'
import { configuration } from '../src/config.js'

export function releaseTests(signup, browser, context) {
  const login = (u) => ({ email: u.input.email, password: u.input.password })
  async function admin(suffix) {
    const u = await signup(suffix)
    await platformRole(context().pool, 'grant', u.auth.user.id)
    await u.agent.get('/api/admin').expect(401)
    const b = await browser()
    const auth = await b.send('auth/login', login(u))
    assert.equal(auth.user.platformAdmin, true)
    return { ...b, auth, input: u.input }
  }
  test('platform roles require operator grants, independent of workspace ownership, and revoke existing sessions', async () => {
    const { pool } = context()
    const a = await signup('role6')
    await a.send('workspaces', { name: 'Private team', kind: 'team' }, 'post', 201)
    for (const path of ['', '/reports', '/accounts', '/audit'])
      await a.agent.get('/api/admin' + path).expect(403)
    await a.send('users/me', { platformAdmin: true }, 'patch', 400)
    const root = await admin('root6')
    const overview = (await root.agent.get('/api/admin?days=30').expect(200)).body
    assert.ok(overview.accounts > 1 && overview.workspaces > 0)
    assert.equal(overview.services.ai, 'demo')
    const page = (await root.agent.get('/api/admin/accounts?q=' + a.input.username)).body
    assert.deepEqual(Object.keys(page.items[0]).sort(), [
      'id',
      'protected',
      'suspended',
      'username',
      'version',
    ])
    assert.equal(page.items[0].protected, false)
    await platformRole(pool, 'revoke', root.auth.user.id)
    await root.agent.get('/api/admin').expect(401)
    const fresh = await browser()
    await fresh.send('auth/login', login(root))
    await fresh.agent.get('/api/admin').expect(403)
  })
  test('flagging shares only submitted text, audits review, erases closed details and prevents stale decisions', async () => {
    const { pool } = context()
    const a = await signup('report6'),
      b = await signup('target6'),
      root = await admin('review6')
    const data = {
      subject: b.auth.user.id,
      category: 'spam',
      details: 'Sent too many unwanted invitations',
    }
    await a.send('reports', data, 'post', 404)
    await pool.query('INSERT INTO friendships(sender,recipient,accepted) VALUES($1,$2,true)', [
      a.auth.user.id,
      b.auth.user.id,
    ])
    await b.send('notes', { title: 'Keep private', body: 'not for any moderator' }, 'post', 201)
    const { id } = await a.send('reports', data, 'post', 201)
    await a.send('reports', data, 'post', 409)
    const list = await root.agent.get('/api/admin/reports').expect(200)
    assert.ok(!list.text.includes(data.details))
    const url = 'admin/reports/' + id
    await b.send(url + '/review', {}, 'post', 403)
    const review = await root.send(url + '/review', {})
    assert.equal(review.details, data.details)
    assert.ok(!JSON.stringify(review).includes(a.input.username))
    assert.ok(!JSON.stringify(review).includes('not for any moderator'))
    await root.send(url, { action: 'resolved' }, 'patch', 204)
    await root.send(url, { action: 'dismissed' }, 'patch', 409)
    assert.equal(
      (await pool.query('SELECT details FROM abuse_reports WHERE id=$1', [id])).rows[0].details,
      ''
    )
    const events = (await root.agent.get('/api/admin/audit')).body.items.filter(
      (row) => row.report_id === id
    )
    assert.deepEqual(
      events.map((row) => row.action),
      ['resolved', 'review']
    )
    assert.ok(!JSON.stringify(events).includes(data.details))
  })
  test('moderation rechecks the operator password, protects administrators and ends HTTP and live sessions', async (t) => {
    const { app, pool, config } = context()
    const root = await admin('suspend6'),
      peer = await admin('peer6'),
      user = await signup('member6')
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const stop = attachLive(server, app, pool, config)
    const sock = io('http://127.0.0.1:' + server.address().port, {
      extraHeaders: { Cookie: user.cookie(), Origin: config.origin },
      auth: { csrf: user.auth.csrf },
      reconnection: false,
      transports: ['websocket'],
    })
    t.after(async () => {
      sock.disconnect()
      await stop()
    })
    await once(sock, 'connect', { signal: AbortSignal.timeout(5000) })
    const data = { action: 'suspend', current: root.input.password, reason: 'harassment', version: 1 }
    const url = 'admin/accounts/' + user.auth.user.id
    await root.send(url, { ...data, current: 'incorrect' }, 'patch', 403)
    await root.send('admin/accounts/' + root.auth.user.id, data, 'patch', 403)
    await root.send('admin/accounts/' + peer.auth.user.id, { ...data, version: 2 }, 'patch', 409)
    const ended = once(sock, 'disconnect', { signal: AbortSignal.timeout(5000) })
    await root.send(url, data, 'patch', 204)
    await ended
    await user.agent.get('/api/plan').expect(401)
    const b = await browser()
    await b.send('auth/login', login(user), 'post', 401)
    await root.send(url, { ...data, action: 'restore', reason: 'appeal' }, 'patch', 409)
    await root.send(url, { ...data, version: 2, action: 'restore', reason: 'appeal' }, 'patch', 204)
    assert.equal((await b.send('auth/login', login(user))).user.id, user.auth.user.id)
  })
  test('production rejects unverified database settings, plain HTTP and unsafe framing', async () => {
    const { pool, config } = context()
    const env = {
      DATABASE_URL: 'postgresql://db.example.test/pilot',
      FRONTEND_URL: 'https://fm.example.test',
      SESSION_SECRET: 'a'.repeat(50),
      EMAIL_PROVIDER: 'brevo',
      EMAIL_FROM: 'office@example.test',
      BREVO_API_KEY: 'fixture',
      TRUST_PROXY: '1',
      TURNSTILE_SITE_KEY: 'fixture-public',
      TURNSTILE_SECRET_KEY: 'fixture-private',
    }
    assert.throws(() => configuration(env, 'production'), /verify-full/)
    assert.throws(() =>
      configuration(
        { ...env, DATABASE_URL: env.DATABASE_URL + '?sslmode=verify-full&ssl=false' },
        'production'
      )
    )
    const prod = configuration(
      { ...env, DATABASE_URL: env.DATABASE_URL + '?sslmode=verify-full' },
      'production'
    )
    const service = createApp(pool, { ...prod, hashCost: config.hashCost, test: true })
    await request(service).get('/api/ready').expect(200)
    await request(service).get('/api/auth/session').expect(400)
    const r = await request(service)
      .get('/api/auth/session')
      .set('X-Forwarded-Proto', 'https')
      .expect(200)
    assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/)
    assert.match(r.headers['set-cookie'][0], /Secure/)
    assert.ok(r.headers['strict-transport-security'])
    await service.locals.store.close()
  })
  test('per-identifier throttle persists between application instances and expires', async () => {
    const { config, pool } = context()
    const a = await signup('limiter6')
    const mail = login(a)
    const services = [1, 2].map(() => createApp(pool, { ...config, loginLimit: 2 }))
    const first = await browser(services[0])
    const second = await browser(services[1])
    for (const b of [first, second])
      await b.send('auth/login', { ...mail, password: 'incorrect' }, 'post', 401)
    await second.send('auth/login', mail, 'post', 429)
    const { createHmac } = await import('node:crypto')
    const key = createHmac('sha256', config.secret).update(mail.email).digest('hex')
    await pool.query("UPDATE login_windows SET expires_at=now()-interval '1 minute' WHERE key=$1", [
      key,
    ])
    // A fresh IP limiter isolates the expired database window from the per-IP limit.
    services.push(createApp(pool, { ...config, loginLimit: 2 }))
    const fresh = await browser(services[2])
    await fresh.send('auth/login', mail)
    for (const app of services) await app.locals.store.close()
  })
  test('invalid inputs stay private, dependency outages return generic errors and count toward health', async () => {
    const { config, pool } = context()
    const wrapper = Object.create(pool)
    const app = createApp(wrapper, config)
    const b = await browser(app)
    await b.send('auth/login', { email: 'bad@example.test', password: 'bad\0input' }, 'post', 400)
    wrapper.query = async () => {
      throw Object.assign(Error('hidden internal data'), { code: 'ECONNREFUSED' })
    }
    await request(app).get('/api/ready').expect(503)
    const error = await request(app).get('/api/auth/session').expect(503)
    assert.ok(!error.text.includes('hidden'))
    assert.ok(app.locals.health.unavailable > 0)
    await app.locals.store.close()
  })
}
