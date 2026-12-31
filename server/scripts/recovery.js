import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import https from 'node:https'
import http from 'node:http'
import express from 'express'
import { archive } from './backup.js'
import { lab, availablePort } from './release-lab.js'
import { configuration } from '../src/config.js'
import { openDatabase, transaction } from '../src/database.js'
import { createApp } from '../src/app.js'

const random = () => randomBytes(32).toString('hex')
async function smoke() {
  const { DATABASE_URL, cert, key } = process.env
  assert.equal(new URL(DATABASE_URL).hostname, '127.0.0.1')
  const port = await availablePort()
  const origin = 'https://127.0.0.1:' + port
  // Synthetic local configuration. Only read-only requests are made.
  const config = configuration(
    {
      DATABASE_URL,
      FRONTEND_URL: origin,
      TRUST_PROXY: '1',
      SESSION_SECRET: random(),
      EMAIL_PROVIDER: 'brevo',
      EMAIL_FROM: 'test@example.test',
      BREVO_API_KEY: random(),
      TURNSTILE_SITE_KEY: random(),
      TURNSTILE_SECRET_KEY: random(),
    },
    'production'
  )
  const db = await openDatabase(config)
  const app = createApp(db.pool, config)
  app.use(express.static('client/dist'))
  const backend = app.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  const gateway = https.createServer(
    { cert: readFileSync(cert), key: readFileSync(key) },
    (req, res) => {
      const upstream = http.request(
        {
          host: '127.0.0.1',
          port: backend.address().port,
          path: req.url,
          headers: {
            host: req.headers.host,
            'x-forwarded-for': '127.0.0.1',
            'x-forwarded-proto': 'https',
          },
        },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers)
          reply.pipe(res)
        }
      )
      req.pipe(upstream)
    }
  )
  gateway.listen(port, '127.0.0.1')
  await once(gateway, 'listening')
  try {
    const { pool } = db
    const [row] = (
      await pool.query(`SELECT (SELECT count(*)::int FROM migrations) AS versions,
    (SELECT count(*)::int FROM notes WHERE body='private example' AND NOT shared) AS notes,
    (SELECT count(*)::int FROM session) AS sessions,(SELECT count(*)::int FROM account_tokens) AS tokens,
    (SELECT count(*)::int FROM login_windows) AS windows,
    (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,
    (SELECT count(*)::int FROM pg_index WHERE NOT indisvalid) AS invalid`)
    ).rows
    assert.deepEqual(row, {
      versions: 7,
      notes: 1,
      sessions: 0,
      tokens: 0,
      windows: 0,
      tls: true,
      invalid: 0,
    })
    await assert.rejects(
      transaction(pool, async (db) => {
        await db.query("UPDATE notes SET body='should roll back'")
        await db.query('CREATE TABLE failed_migration(id int)')
        throw Error('rollback drill')
      }),
      /rollback drill/
    )
    assert.equal((await pool.query('SELECT body FROM notes')).rows[0].body, 'private example')
    assert.equal(
      (await pool.query("SELECT to_regclass('failed_migration') AS name")).rows[0].name,
      null
    )
    const ready = await fetch(origin + '/api/ready')
    assert.equal(ready.status, 200)
    assert.equal((await ready.json()).ready, true)
    const page = await fetch(origin)
    assert.match(await page.text(), /<div id="root"/)
    const r = await fetch(origin + '/api/auth/session')
    assert.equal(r.status, 200)
    const cookie = r.headers.get('set-cookie')
    for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax']) assert.ok(cookie.includes(flag))
    assert.ok(r.headers.has('strict-transport-security'))
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal((await r.json()).user, null)
    assert.equal((await fetch(origin + '/api/admin')).status, 401)
    assert.equal(
      (await fetch('http://127.0.0.1:' + backend.address().port + '/api/auth/session')).status,
      400
    )
    console.log(
      'PASS  Local TLS proxy, build, readiness, session flags, anonymous access and transactional rollback'
    )
  } finally {
    gateway.close()
    backend.close()
    await app.locals.store.close()
    await db.close()
  }
}
async function drill({ pool, pg, url, folder, cert, key }) {
  const source = url('release_test') + '?sslmode=verify-full'
  const target = url('restored_test') + '?sslmode=verify-full'
  process.env.PGSSLROOTCERT = cert
  await pool.query(`INSERT INTO users(email,username,full_name,password_hash,verified_at) VALUES('test@example.test','tester','Test','unused',now());
 INSERT INTO workspaces(name,kind,owner_id) SELECT 'Personal','personal',id FROM users;
 INSERT INTO workspace_members SELECT id,owner_id,'owner' FROM workspaces;
 INSERT INTO notes(title,body,workspace_id,author_id) SELECT 'Test note','private example',id,owner_id FROM workspaces;
 INSERT INTO session VALUES('fake','{}',now()+interval '1 hour');
 INSERT INTO account_tokens SELECT 'fake',id,'reset',now()+interval '1 hour' FROM users;
 INSERT INTO login_windows(key,expires_at) VALUES('fake',now()+interval '15 minutes')`)
  const options = { source, target, file: folder + '/drill.fmbackup', key: random() }
  archive({ ...options, action: 'backup' })
  assert.throws(() => archive({ ...options, action: 'backup' }), { code: 'EEXIST' })
  await pg.createDatabase('restored_test')
  const restore = { ...options, action: 'restore' }
  assert.throws(() => archive({ ...restore, key: random() }), /authenticate/i)
  assert.throws(() => archive({ ...restore, target: source }), /separate/)
  archive(restore)
  assert.throws(() => archive(restore), /not empty/)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM session')).rows[0].count, 1)
  console.log('PASS  Verified TLS, encrypted backup, fresh restore, wrong-key and overwrite guards')
  // A child process lets Node load only this run's temporary test CA on startup.
  execFileSync(process.execPath, [import.meta.filename, '--smoke'], {
    env: { PATH: process.env.PATH, cert, key, DATABASE_URL: target, NODE_EXTRA_CA_CERTS: cert },
    stdio: 'inherit',
  })
}
if (process.argv[2] === '--smoke') await smoke()
else await lab(drill, { tls: true })
