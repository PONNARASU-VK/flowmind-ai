import { releaseTests } from './release.js'
import { progressTests } from './progress.js'
import { assistantTests } from './assistant.js'
import { socialTests } from './social.js'
import { productivityTests } from './productivity.js'
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import request from 'supertest'
import bcrypt from 'bcrypt'
import { configuration } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { createApp } from '../src/app.js'
import { digest } from '../src/util.js'

// The offline tests never use a developer's provider credentials.
const config = configuration(
  { ...process.env, TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' },
  'test'
)
const prefix = 'a' + randomUUID().slice(0, 8)
const password = 'this is a test passphrase'
let pool, db, app
before(async () => {
  db = await openDatabase(config)
  pool = db.pool
  app = createApp(pool, config)
})
after(async () => {
  await pool.query(
    'DELETE FROM workspaces WHERE owner_id IN (SELECT id FROM users WHERE username LIKE $1)',
    [prefix + '%']
  )
  await pool.query('DELETE FROM users WHERE username LIKE $1', [prefix + '%'])
  await db.close()
})
async function browser(server = app) {
  const agent = request.agent(server)
  const session = await agent.get('/api/auth/session').expect(200)
  let csrf = session.body.csrf
  let cookie
  async function send(path, data, method = 'post', status = 200, challenge = '') {
    const response = await agent[method]('/api/' + path)
      .set('X-CSRF-Token', csrf)
      .set('X-Turnstile-Token', challenge)
      .send(data)
      .expect(status)
    cookie = response.headers['set-cookie']?.[0]?.split(';')[0] || cookie
    csrf = response.body.csrf || csrf
    return response.body
  }
  return { agent, session, send, cookie: () => cookie }
}
async function signup(suffix, verify = true) {
  const b = await browser()
  const username = prefix + suffix
  const input = { username, fullName: 'Aarav Mehta', email: username + '@example.test', password }
  const reg = await b.send('auth/register', input, 'post', 202)
  const token = reg.preview.split('#')[1]
  const auth = verify ? await b.send('auth/verify', { token }) : null
  return { ...b, input, token, auth }
}

test('configuration refuses unsafe production and shared test database settings', () => {
  assert.throws(() => configuration({}, 'production'))
  assert.throws(() =>
    configuration(
      { DATABASE_URL: 'postgresql://host/live', TEST_DATABASE_URL: 'postgresql://host/live' },
      'test'
    )
  )
  assert.throws(() => configuration({ EMAIL_PROVIDER: 'brevo' }, 'development'))
})
test('session cookie, CSRF, origin, protected routes and invalid input', async () => {
  const { session, agent, send } = await browser()
  assert.match(session.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/i)
  assert.ok(session.headers['content-security-policy'])
  await agent.get('/api/dashboard').expect(401)
  await agent.post('/api/auth/login').send({}).expect(403)
  await agent
    .post('/api/auth/login')
    .set('Origin', 'https://other.example')
    .set('X-CSRF-Token', session.body.csrf)
    .send({})
    .expect(403)
  await send('auth/register', { email: 'bad', username: '!', password: 'short' }, 'post', 400)
  await send(
    'auth/register',
    { email: 'abc@example.test', username: 'abc', fullName: 'Test', password: '🙂'.repeat(20) },
    'post',
    400
  )
  await agent.get('/api/health').expect(200)
  await agent.get('/api/ready').expect(200)
})
test('registration stores bcrypt and digests, verification is single-use, login rotates the session', async () => {
  const { agent, input, send, session, token } = await signup('first', false)
  const row = (
    await pool.query(
      'SELECT password_hash,digest FROM users u JOIN account_tokens t ON t.user_id=u.id WHERE username=$1',
      [input.username]
    )
  ).rows[0]
  assert.ok(await bcrypt.compare(password, row.password_hash))
  assert.equal(row.digest, digest(token))
  const duplicate = await send('auth/register', input, 'post', 202)
  assert.equal(duplicate.preview, undefined)
  await send('auth/login', { email: input.email, password }, 'post', 403)
  const data = await send('auth/verify', { token })
  assert.equal(data.user.timezone, 'Asia/Kolkata')
  assert.notEqual(data.csrf, session.body.csrf)
  assert.equal(data.user.password_hash, undefined)
  await send('auth/verify', { token }, 'post', 400)
  await send('auth/logout', {}, 'post', 204)
  await agent.get('/api/dashboard').expect(401)
  const second = await browser()
  const response = await second.agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', second.session.body.csrf)
    .send({ email: input.email.toUpperCase(), password, remember: true })
    .expect(200)
  assert.match(response.headers['set-cookie'][0], /Expires=/)
  assert.notEqual(response.body.csrf, second.session.body.csrf)
})
test('expired verification link cannot grant access', async () => {
  const a = await signup('expired', false)
  await pool.query("UPDATE account_tokens SET expires_at=now()-interval '1 minute' WHERE digest=$1", [
    digest(a.token),
  ])
  await a.send('auth/verify', { token: a.token }, 'post', 400)
  await a.agent.get('/api/dashboard').expect(401)
})
test('reset link replaces earlier tokens, works once and invalidates sessions', async () => {
  const { input, agent } = await signup('reset')
  const r = await browser()
  const forgot = async () => {
    await r.send('auth/forgot', { email: input.email }, 'post', 202)
    const dir = config.folder + '/mail/'
    const file = (await readdir(dir)).sort().at(-1)
    return JSON.parse(await readFile(dir + file, 'utf8')).path.split('#')[1]
  }
  const old = await forgot(),
    token = await forgot()
  await r.send('auth/reset', { token: old, password }, 'post', 400)
  const next = password + ' next'
  await r.send('auth/reset', { token, password: next }, 'post', 204)
  await agent.get('/api/dashboard').expect(401)
  const again = await browser()
  await again.send('auth/reset', { token, password }, 'post', 400)
  await again.send('auth/login', { email: input.email, password }, 'post', 401)
  await again.send('auth/login', { email: input.email, password: next })
})
test('profile, remote logout, password change, export and account deletion', async () => {
  const a = await signup('settings'),
    b = await browser()
  const { email, username } = a.input
  await b.send('auth/login', { email, password })
  const profile = {
    username,
    fullName: 'Test User',
    timezone: 'Europe/Lisbon',
    avatar: 'wave',
    discoverable: true,
    showPresence: false,
  }
  await a.send('users/me', { ...profile, timezone: 'No/Such_Zone' }, 'patch', 400)
  assert.deepEqual((await a.send('users/me', profile, 'patch')).user.avatar, 'wave')
  const sessions = await a.agent.get('/api/users/me/sessions').expect(200)
  assert.equal(sessions.body.sessions.length, 2)
  assert.doesNotMatch(sessions.text, /sid|csrf/i)
  await a.send('users/me/sessions', {}, 'delete', 204)
  await b.agent.get('/api/dashboard').expect(401)
  const data = await a.agent.get('/api/users/me/export').expect(200)
  assert.equal(data.body.profile.fullName, profile.fullName)
  assert.doesNotMatch(data.text, /password|digest|csrf/i)
  const next = password + ' new'
  await a.send('users/me/password', { current: password, password: next }, 'post', 204)
  await a.agent.get('/api/dashboard').expect(401)
  const c = await browser()
  await c.send('auth/login', { email, password: next })
  await c.send('users/me', { current: next, confirmation: username }, 'delete', 204)
  assert.equal((await pool.query('SELECT id FROM users WHERE email=$1', [email])).rowCount, 0)
})
test('scoped tasks, midnight in Kolkata, stale edits, calendar conflicts and deletions', async () => {
  const a = await signup('a'),
    b = await signup('b')
  const path = '/api/dashboard?date=2027-01-03'
  const x = { title: 'Read a chapter', dueAt: '2027-01-02T18:30:00Z' }
  const y = { title: 'Study', startsAt: x.dueAt, endsAt: '2027-01-02T19:30:00Z' }
  const task = (await a.send('tasks', x, 'post', 201)).item
  await b.send('tasks/' + task.id, { ...x, version: 1 }, 'put', 409)
  await b.send('tasks/' + task.id, { version: 1 }, 'delete', 409)
  assert.equal((await b.agent.get(path)).body.tasks.length, 0)
  assert.equal((await a.agent.get(path)).body.tasks.length, 1)
  assert.equal((await a.agent.get('/api/dashboard?date=2027-01-02')).body.tasks.length, 0)
  const edit = { ...x, version: 1, completed: true }
  await a.send('tasks/' + task.id, edit, 'put')
  await a.send('tasks/' + task.id, edit, 'put', 409)
  const event = (await a.send('calendar', y, 'post', 201)).item
  await a.send('calendar', y, 'post', 409)
  await a.send('calendar', { ...y, endsAt: y.startsAt }, 'post', 400)
  await b.send('calendar', y, 'post', 201)
  await a.send('calendar/' + event.id, { version: 1 }, 'delete', 204)
  await a.send('tasks/' + task.id, { version: 2 }, 'delete', 204)
  assert.equal((await a.agent.get(path)).body.tasks.length, 0)
})
test('throttles repeated failed login', async () => {
  const server = createApp(pool, { ...config, loginLimit: 2 })
  const b = await browser(server)
  for (const status of [401, 401, 429])
    await b.send('auth/login', { email: prefix + 'unknown@example.test', password }, 'post', status)
})

const turnstile = { siteKey: 'public-widget', secret: 'private-server-key', testing: false }
const hostname = new URL(config.origin).hostname
const valid = (action) => ({ success: true, hostname, action })

test('Turnstile requires paired keys, with no production fallback or test credentials', () => {
  const env = {
    DATABASE_URL: 'postgresql://example.test/db?sslmode=verify-full',
    TRUST_PROXY: '1',
    FRONTEND_URL: 'https://example.test',
    SESSION_SECRET: 's'.repeat(48),
    EMAIL_PROVIDER: 'brevo',
    EMAIL_FROM: 'mail@example.test',
    BREVO_API_KEY: 'mail-test',
  }
  const dummy = {
    TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
  }
  assert.equal(configuration(env, 'development').turnstile, null)
  assert.throws(() => configuration(env, 'production'), /TURNSTILE/)
  assert.throws(() => configuration({ ...env, TURNSTILE_SITE_KEY: 'only-one' }), /TURNSTILE/)
  assert.throws(() => configuration({ ...env, ...dummy }, 'production'), /test keys/)
  assert.throws(() => configuration({ ...env, ...dummy, TURNSTILE_SECRET_KEY: 'live' }), /mix/)
  assert.equal(configuration({ ...env, ...dummy }, 'development').turnstile.testing, true)
  assert.deepEqual(
    configuration(
      { ...env, TURNSTILE_SITE_KEY: turnstile.siteKey, TURNSTILE_SECRET_KEY: turnstile.secret },
      'production'
    ).turnstile,
    turnstile
  )
})

test('protected forms reject missing and oversized responses before calling Siteverify', async (t) => {
  const verify = t.mock.method(globalThis, 'fetch', async () => Response.json(valid('register')))
  const { send, session } = await browser(createApp(pool, { ...config, turnstile }))
  assert.deepEqual(session.body.turnstile, {
    siteKey: turnstile.siteKey,
    testing: false,
    loginRequired: false,
  })
  assert.ok(!session.text.includes(turnstile.secret))
  const csp = session.headers['content-security-policy']
  for (const name of ['script', 'frame'])
    assert.ok(csp.includes(name + "-src 'self' https://challenges.cloudflare.com"))
  for (const path of ['register', 'forgot', 'resend', 'reset']) {
    const response = await send('auth/' + path, { success: true }, 'post', 403)
    assert.equal(response.turnstileRequired, true)
  }
  await send('auth/register', {}, 'post', 403, 'x'.repeat(2049))
  assert.equal(verify.mock.callCount(), 0)
})

test('Siteverify must accept the correct hostname and action before creating an account', async (t) => {
  const { send } = await browser(createApp(pool, { ...config, turnstile }))
  const username = prefix + 'guard'
  const form = { username, fullName: 'Test Student', email: username + '@example.test', password }
  let reply
  const verify = t.mock.method(globalThis, 'fetch', async () => {
    if (reply instanceof Error) throw reply
    return reply
  })
  for (const invalid of [
    { success: false, 'error-codes': ['timeout-or-duplicate'] },
    { success: false, 'error-codes': ['invalid-input-response'] },
    { ...valid('register'), hostname: 'other.example' },
    valid('login'),
    { ...valid('register'), metadata: { result_with_testing_key: true } },
  ]) {
    reply = Response.json(invalid)
    await send('auth/register', form, 'post', 403, 'rejected')
  }
  for (reply of [
    new Error('Timeout'),
    new Response('', { status: 502 }),
    new Response('malformed'),
    Response.json({ success: false, 'error-codes': ['internal-error'] }),
  ]) {
    await send('auth/register', form, 'post', 503, 'unavailable')
  }
  assert.equal((await pool.query('SELECT id FROM users WHERE username=$1', [username])).rowCount, 0)
  reply = Response.json(valid('register'))
  const registration = await send('auth/register', form, 'post', 202, 'challenge')
  assert.ok(registration.preview)
  const [url, options] = verify.mock.calls.at(-1).arguments
  assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
  assert.equal(options.method, 'POST')
  assert.deepEqual(Object.fromEntries(options.body), {
    secret: turnstile.secret,
    response: 'challenge',
  })
  assert.ok(options.signal instanceof AbortSignal)
  reply = Response.json(valid('resend'))
  await send('auth/resend', { email: form.email }, 'post', 202, 'resend-check')
})

test('recovery requires a fresh challenge at both steps and preserves the link on failure', async (t) => {
  const { input } = await signup('recover')
  const { send } = await browser(createApp(pool, { ...config, turnstile }))
  let action = 'forgot'
  t.mock.method(globalThis, 'fetch', async () => Response.json(valid(action)))
  await send('auth/forgot', { email: input.email }, 'post', 202, 'first-check')
  const dir = config.folder + '/mail/'
  const file = (await readdir(dir)).sort().at(-1)
  const token = JSON.parse(await readFile(dir + file, 'utf8')).path.split('#')[1]
  const change = { password: password + ' updated', token }
  await send('auth/reset', change, 'post', 403, 'wrong-action')
  action = 'reset'
  await send('auth/reset', change, 'post', 204, 'next-check')
})

test('three failed sign-ins trigger Turnstile across sessions until successful login', async (t) => {
  const { input } = await signup('attempts')
  const server = createApp(pool, { ...config, turnstile })
  const b = await browser(server)
  const verify = t.mock.method(globalThis, 'fetch', async () => Response.json(valid('login')))
  const credentials = { email: input.email, password }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await b.send('auth/login', { ...credentials, password: 'incorrect' }, 'post', 401)
    assert.equal(res.turnstileRequired, attempt === 3)
  }
  const other = await browser(server)
  assert.equal(other.session.body.turnstile.loginRequired, true)
  await other.send('auth/login', credentials, 'post', 403)
  assert.equal(verify.mock.callCount(), 0)
  await other.send('auth/login', { ...credentials, password: 'incorrect' }, 'post', 401, 'solved')
  await other.send('auth/login', credentials, 'post', 403)
  const ok = await other.send('auth/login', credentials, 'post', 200, 'fresh')
  assert.equal(ok.user.email, credentials.email)
  assert.equal(verify.mock.callCount(), 2)
  assert.equal((await browser(server)).session.body.turnstile.loginRequired, false)
})

test('expired sessions and invalidated credentials cannot edit a workspace', async () => {
  const a = await signup('timeout')
  await pool.query(
    "UPDATE session SET sess=jsonb_set(sess::jsonb,'{expires}','0')::json WHERE sess->>'userId'=$1",
    [a.auth.user.id]
  )
  await a.agent.get('/api/dashboard').expect(401)
  const b = await signup('version')
  await pool.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1', [b.auth.user.id])
  await b.send('tasks', { title: 'Not saved', dueAt: '2027-01-03T13:00:00Z' }, 'post', 401)
})

test('server marks cookies Secure behind the configured HTTPS proxy', async () => {
  const server = createApp(pool, {
    ...config,
    secure: true,
    proxy: true,
    origin: 'https://example.test',
  })
  const response = await request(server)
    .get('/api/auth/session')
    .set('X-Forwarded-Proto', 'https')
    .expect(200)
  assert.match(response.headers['set-cookie'][0], /; Secure;/)
})

test('upcoming items are isolated, and a near-midnight event spans both days', async () => {
  const a = await signup('late'),
    b = await signup('early')
  const y = { title: 'Late seminar', startsAt: '2027-02-02T18:00:00Z', endsAt: '2027-02-02T19:00:00Z' }
  await a.send('tasks', { title: 'Read', dueAt: y.endsAt }, 'post', 201)
  await a.send('calendar', y, 'post', 201)
  const path = '/api/dashboard?date=2027-02-02'
  const previous = (await a.agent.get(path)).body
  assert.equal(previous.upcoming.length, 1)
  assert.equal(previous.events.length, 1)
  assert.equal((await b.agent.get(path)).body.upcoming.length, 0)
  assert.equal((await a.agent.get('/api/dashboard?date=2027-02-03')).body.events.length, 1)
})

releaseTests(signup, browser, () => ({ pool, app, config }))
productivityTests(signup)
progressTests(signup, () => pool)

socialTests(signup, () => ({ pool, app, config }))

assistantTests(signup, () => ({ config, pool, app }))
