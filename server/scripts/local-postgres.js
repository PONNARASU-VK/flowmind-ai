// Node launches an ordinary PostgreSQL process for development without a system install.
import EmbeddedPostgres from 'embedded-postgres'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { localSecret } from '../src/config.js'

export async function localPostgres(config) {
  if (config.prod) throw Error('Local database disabled in production')
  const password = localSecret(config.folder, 'db-key')
  const port = config.test ? 55434 : 55433
  const name = config.test ? 'flowmind_test' : 'flowmind_dev'
  const dir = resolve(config.folder, 'postgres')
  const db = new EmbeddedPostgres({
    user: 'flowmind',
    password,
    port,
    databaseDir: dir,
    persistent: true,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: [
      '-h',
      '127.0.0.1',
      '-c',
      'log_min_error_statement=panic',
      '-c',
      'log_parameter_max_length_on_error=0',
    ],
    onLog: () => {},
    autoRehydrateSymlinks: true,
  })
  if (!existsSync(resolve(dir, 'PG_VERSION'))) await db.initialise()
  await db.start()
  const client = db.getPgClient()
  try {
    await client.connect()
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])
    if (!found.rowCount) await db.createDatabase(name)
  } finally {
    await client.end()
  }
  return {
    url: 'postgresql://flowmind:' + password + '@127.0.0.1:' + port + '/' + name,
    stop: () => db.stop(),
  }
}
