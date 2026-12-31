import pg from 'pg'
import { readFile, readdir } from 'node:fs/promises'

const migrations = new URL('../database/migrations/', import.meta.url)

export async function transaction(pool, work) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function openDatabase(config) {
  let local
  let connectionString = config.database
  if (!connectionString) {
    const { localPostgres } = await import('../scripts/local-postgres.js')
    local = await localPostgres(config)
    connectionString = local.url
  }
  const pool = new pg.Pool({
    connectionString,
    max: config.poolMax,
    connectionTimeoutMillis: 7500,
    statement_timeout: 10000,
    idleTimeoutMillis: 30000,
    keepAlive: true,
    application_name: 'flowmind',
    options: '-c timezone=UTC',
  })
  // pg-pool can resolve end() before the driver's TCP sockets finish closing.
  // Wait for the clients before stopping a bundled PostgreSQL process.
  const connections = new Set()
  pool.on('connect', (client) => {
    const closed = new Promise((resolve) => client.once('end', resolve))
    connections.add(closed)
    closed.then(() => connections.delete(closed))
  })
  pool.on('error', (error) => {
    // Local PostgreSQL also handles shutdown signals and can close sockets first.
    if (local && error.code === '57P01') return
    console.error('Idle database connection lost', error.code)
  })
  async function close() {
    await pool.end()
    await Promise.all(connections)
    await local?.stop()
  }
  try {
    await transaction(pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(6041701)')
      await client.query(
        'CREATE TABLE IF NOT EXISTS migrations (file text PRIMARY KEY, applied_at timestamptz DEFAULT now())'
      )
      for (const file of (await readdir(migrations)).sort()) {
        if (!file.endsWith('.sql')) continue
        const applied = await client.query('SELECT 1 FROM migrations WHERE file=$1', [file])
        if (applied.rowCount) continue
        await client.query(await readFile(new URL(file, migrations), 'utf8'))
        await client.query('INSERT INTO migrations(file) VALUES($1)', [file])
      }
    })
    return { pool, close }
  } catch (err) {
    await close()
    throw err
  }
}
