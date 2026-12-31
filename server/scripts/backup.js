// Run on a trusted operator machine, separate from the web process.
import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'

const format = Buffer.from('FLOWMIND-1\n')
const limit = 256 * 1024 * 1024
function database(raw) {
  const url = new URL(raw)
  const name = decodeURIComponent(url.pathname.slice(1))
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !url.username ||
    !url.password ||
    !url.hostname ||
    !name ||
    name.includes('=') ||
    name.includes('/')
  )
    throw Error('Use a direct PostgreSQL URL.')
  if (
    url.searchParams.get('sslmode') !== 'verify-full' ||
    [...url.searchParams.keys()].some(
      (k) => !['channel_binding', 'application_name', 'sslmode'].includes(k)
    )
  )
    throw Error('Verified TLS required.')
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SystemRoot: process.env.SystemRoot,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: name,
    PGCONNECT_TIMEOUT: '15',
    PGSSLMODE: 'verify-full',
    PGCHANNELBINDING: url.searchParams.get('channel_binding') || 'prefer',
    PGSSLROOTCERT: process.env.PGSSLROOTCERT,
  }
  return (tool, args, input) =>
    execFileSync(tool, ['--no-password', ...args], {
      env,
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: limit,
      timeout: 300000,
    })
}
export function archive({ action, source, target, key, file }) {
  if (!/^[0-9a-f]{64}$/i.test(key) || !file?.endsWith('.fmbackup'))
    throw Error('A 32-byte hex key and .fmbackup file are required.')
  const secret = Buffer.from(key, 'hex')
  if (action === 'backup') {
    const run = database(source)
    if (
      run('psql', [
        '-XAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        "SELECT to_regclass('public.migrations') IS NOT NULL",
      ])
        .toString()
        .trim() !== 't'
    )
      throw Error('Missing migration history.')
    const dump = run('pg_dump', [
      '--format=custom',
      '--no-owner',
      '--no-acl',
      '--schema=public',
      ...['session', 'account_tokens', 'login_windows'].map(
        (table) => '--exclude-table-data=public.' + table
      ),
    ])
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', secret, nonce)
    cipher.setAAD(format)
    const body = Buffer.concat([cipher.update(dump), cipher.final()])
    writeFileSync(file, Buffer.concat([format, nonce, cipher.getAuthTag(), body]), {
      flag: 'wx',
      mode: 0o600,
    })
    return
  }
  if (action !== 'restore' || !target || target === source)
    throw Error('Use a separate restore database.')
  if (statSync(file).size > limit + format.length + 28) throw Error('Archive too large.')
  const data = readFileSync(file)
  const n = format.length
  if (!format.equals(data.subarray(0, n))) throw Error('Unrecognized backup.')
  const decipher = createDecipheriv('aes-256-gcm', secret, data.subarray(n, n + 12))
  decipher.setAAD(format)
  decipher.setAuthTag(data.subarray(n + 12, n + 28))
  // Authenticate all bytes before passing anything to PostgreSQL.
  const dump = Buffer.concat([decipher.update(data.subarray(n + 28)), decipher.final()])
  const run = database(target)
  const empty = run('psql', [
    '-XAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `SELECT NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema')`,
  ])
  if (empty.toString().trim() !== 't') throw Error('Restore target is not empty.')
  run(
    'pg_restore',
    [
      '--schema=public',
      '--single-transaction',
      '--exit-on-error',
      '--no-owner',
      '--no-acl',
      '--dbname',
      decodeURIComponent(new URL(target).pathname.slice(1)),
    ],
    dump
  )
}
if (import.meta.main) {
  try {
    archive({
      action: process.argv[2],
      file: process.argv[3],
      key: process.env.BACKUP_KEY,
      source: process.env.DATABASE_URL,
      target: process.env.RESTORE_DATABASE_URL,
    })
    console.log('Completed. Verify the archive or restored data before using it.')
  } catch (e) {
    // Native client errors may contain connection information.
    console.error(
      'Operation failed. Check PostgreSQL clients, TLS, database permissions, archive path, key and empty restore target.',
      e.code === 'ENOENT' ? 'File or tool missing.' : ''
    )
    process.exitCode = 1
  }
}
