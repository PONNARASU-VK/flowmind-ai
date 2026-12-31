import pg from 'pg'
import { readFileSync } from 'node:fs'
import { transaction } from '../src/database.js'
import { id } from '../src/util.js'
import { configuration } from '../src/config.js'

// Operator-only tool. No HTTP grant endpoint. Use the verified immutable UUID.
export async function platformRole(pool, action, target) {
  if (!['grant', 'revoke'].includes(action) || !id.safeParse(target).success)
    throw Error('Expected grant or revoke and a verified account UUID.')
  return transaction(pool, async (db) => {
    const result = await db.query(
      `UPDATE users SET platform_admin=$2,auth_version=auth_version+1,
   moderation_version=moderation_version+1 WHERE id=$1 AND platform_admin<>$2 AND verified_at IS NOT NULL AND NOT suspended RETURNING id`,
      [target, action === 'grant']
    )
    if (!result.rowCount) throw Error('No eligible account for this change.')
    await db.query("DELETE FROM session WHERE sess->>'userId'=$1", [target])
    await db.query('DELETE FROM account_tokens WHERE user_id=$1', [target])
    await db.query('INSERT INTO platform_audit(subject,action) VALUES($1,$2)', [target, action])
  })
}

if (import.meta.main) {
  const config = configuration()
  const pool = new pg.Pool(
    config.database
      ? { connectionString: config.database }
      : {
          host: '127.0.0.1',
          user: 'flowmind',
          port: config.test ? 55434 : 55433,
          database: config.test ? 'flowmind_test' : 'flowmind_dev',
          password: readFileSync(config.folder + '/db-key', 'utf8').trim(),
        }
  )
  try {
    await platformRole(pool, process.argv[2], process.argv[3])
    console.log('Role updated. Sign in again to continue.')
  } catch {
    console.error(
      'No role changed. Check the command, verified account UUID, database and existing role.'
    )
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
