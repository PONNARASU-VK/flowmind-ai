import express from 'express'
import { attachLive } from './live.js'
import { resolve } from 'node:path'
import { configuration } from './config.js'
import { openDatabase } from './database.js'
import { createApp } from './app.js'

const config = configuration()
config.dev = process.argv.includes('--dev') && !config.prod
const db = await openDatabase(config).catch(() => {
  console.error('Database startup failed. Check connectivity, TLS and migration permissions.')
  process.exit(1)
})
async function cleanup() {
  try {
    await db.pool.query('DELETE FROM login_windows WHERE expires_at<=now()')
    await db.pool.query('DELETE FROM account_tokens WHERE expires_at<=now()')
    await db.pool.query("DELETE FROM abuse_reports WHERE closed_at<now()-interval '90 days'")
  } catch {
    console.warn('Scheduled cleanup unavailable')
  }
}
const housekeeping = setInterval(cleanup, 3600000)
housekeeping.unref()
void cleanup()
const app = createApp(db.pool, config)
let vite
if (config.dev) {
  const { createServer } = await import('vite')
  vite = await createServer({
    root: resolve('client'),
    server: {
      middlewareMode: true,
      hmr: false,
      fs: { allow: [resolve('client'), resolve('node_modules')] },
    },
    appType: 'spa',
  })
  app.use(vite.middlewares)
} else {
  const folder = resolve('client/dist')
  app.use(express.static(folder, { index: false }))
  app.get('/{*path}', (req, res) => res.sendFile(resolve(folder, 'index.html')))
}
const host = config.prod || process.env.CODEX_PREVIEW_HOST ? '0.0.0.0' : '127.0.0.1'
const server = app.listen(config.port, host, () => console.log('FlowMind AI ready at', config.origin))
const stopLive = attachLive(server, app, db.pool, config)
let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  clearInterval(housekeeping)
  setTimeout(() => process.exit(1), 15000).unref()
  server.closeIdleConnections()
  await stopLive()
  await vite?.close()
  await app.locals.store.close()
  await db.close()
  process.exit(0)
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
