// Synthetic verification only. Neither process.env.DATABASE_URL nor a remote
// target is accepted here. Every run uses a new directory and loopback port.
import { execFileSync } from 'node:child_process'
import EmbeddedPostgres from 'embedded-postgres'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { configuration } from '../src/config.js'
import { openDatabase } from '../src/database.js'

export async function availablePort() {
  const probe = createServer()
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((done) => probe.close(done))
  return port
}

export async function lab(work, { tls = false } = {}) {
  mkdirSync('.local/labs', { recursive: true, mode: 0o700 })
  const folder = mkdtempSync(resolve('.local/labs/run-'))
  const port = await availablePort()
  const password = randomBytes(32).toString('hex')
  const cert = resolve(folder, 'certificate.pem'),
    key = resolve(folder, 'key.pem')
  if (tls)
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-nodes',
        '-newkey',
        'rsa:2048',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1,DNS:localhost',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'pipe' }
    )
  const pg = new EmbeddedPostgres({
    user: 'flowmind',
    password,
    port,
    databaseDir: resolve(folder, 'pg'),
    persistent: false,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: [
      '-h',
      '127.0.0.1',
      ...(tls ? ['-c', 'ssl=on', '-c', 'ssl_cert_file=' + cert, '-c', 'ssl_key_file=' + key] : []),
      '-c',
      'log_min_error_statement=panic',
      '-c',
      'log_parameter_max_length_on_error=0',
    ],
    onLog: () => {},
    autoRehydrateSymlinks: true,
  })
  await pg.initialise()
  await pg.start()
  try {
    await pg.createDatabase('release_test')
    const url = (name) => 'postgresql://flowmind:' + password + '@127.0.0.1:' + port + '/' + name
    const config = {
      ...configuration(
        { TEST_DATABASE_URL: url('release_test'), SESSION_SECRET: randomBytes(40).toString('hex') },
        'test'
      ),
      folder,
    }
    const db = await openDatabase(config)
    try {
      return await work({ pg, pool: db.pool, config, url, folder, cert, key })
    } finally {
      await db.close()
    }
  } finally {
    await pg.stop()
  }
}
