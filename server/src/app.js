import { adminRoutes } from './admin.js'
import express from 'express'
import { assistantRoutes } from './ai/routes.js'
import { friendRoutes } from './friends.js'
import { messageRoutes } from './messages.js'
import { groupRoutes } from './groups.js'
import { notificationRoutes } from './notifications.js'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import session from 'express-session'
import pgSession from 'connect-pg-simple'
import { ZodError } from 'zod'
import { nonce, problem, profileFields } from './util.js'
import { authRoutes, persistSession } from './auth.js'
import { profileRoutes } from './profile.js'
import { plannerRoutes } from './planner.js'
import { spaceRoutes } from './spaces.js'

export function createApp(pool, config) {
  const app = express()
  const challenges = config.turnstile ? ['https://challenges.cloudflare.com'] : []
  if (config.proxy) app.set('trust proxy', 1)
  app.disable('x-powered-by')
  // Collect counters only. URLs, query strings, bodies and errors can contain private data.
  const health = (app.locals.health = { server: 0, unavailable: 0, limited: 0 })
  app.use((req, res, next) => {
    res.on('finish', () => {
      if (res.statusCode === 429) health.limited++
      else if (res.statusCode === 503) health.unavailable++
      else if (res.statusCode >= 500) health.server++
    })
    next()
  })
  app.use(
    helmet({
      strictTransportSecurity: config.prod,
      contentSecurityPolicy: config.dev
        ? false
        : {
            directives: {
              'default-src': ["'self'"],
              'script-src': ["'self'", ...challenges],
              'frame-src': ["'self'", ...challenges],
              'frame-ancestors': ["'none'"],
              'object-src': ["'none'"],
              'base-uri': ["'none'"],
              'img-src': ["'self'", 'data:'],
              'upgrade-insecure-requests': config.secure ? [] : null,
            },
          },
    })
  )
  app.get('/api/health', (req, res) => res.json({ ok: true }))
  app.get('/api/ready', async (req, res) => {
    try {
      await pool.query('SELECT 1')
      res.json({ ready: true })
    } catch {
      res.status(503).json({ ready: false })
    }
  })
  // The hosting proxy must terminate TLS and overwrite forwarded headers.
  if (config.prod)
    app.use((req, res, next) =>
      req.secure ? next() : res.status(400).json({ error: 'HTTPS required.' })
    )
  const api = express.Router()
  app.use('/api', api)
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    const origin = req.get('origin')
    // No cross-origin clients. The SPA and API share a single origin.
    if ((origin && origin !== config.origin) || req.get('sec-fetch-site') === 'cross-site')
      throw problem(403, 'Request origin not allowed.')
    next()
  })
  api.use(
    rateLimit({
      windowMs: 60000,
      limit: config.test ? 3000 : 300,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Try again shortly.' },
    })
  )
  const Store = pgSession(session)
  const store = new Store({
    pool,
    disableTouch: true,
    errorLog: () => console.error('Session storage unavailable'),
    ttl: 43200,
    pruneSessionInterval: config.test ? false : 900,
  })
  app.locals.store = store
  app.locals.sessionMiddleware = session({
    store,
    secret: config.secret,
    resave: false,
    saveUninitialized: false,
    name: 'fm.sid',
    proxy: config.proxy,
    cookie: { httpOnly: true, secure: config.secure, sameSite: 'lax', path: '/' },
  })
  api.use(app.locals.sessionMiddleware)
  api.use(
    express.json({
      limit: '96kb',
      reviver(key, value) {
        if (key.includes('\0') || (typeof value === 'string' && value.includes('\0')))
          throw problem(400, 'Unsupported character.')
        return value
      },
    })
  )
  api.use(async (req, res, next) => {
    const s = req.session
    if (!s) throw problem(503, 'Session store unavailable.')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!s.csrf || req.get('x-csrf-token') !== s.csrf)
        throw problem(403, 'Your session changed. Reload the page and try again.')
    }

    if (s.userId) {
      if (s.expires > Date.now()) {
        req.user = (
          await pool.query(
            'SELECT ' +
              profileFields +
              ' FROM users WHERE id=$1 AND verified_at IS NOT NULL AND NOT suspended AND auth_version=$2',
            [s.userId, s.version]
          )
        ).rows[0]
      }
      if (!req.user) {
        await new Promise((resolve, reject) => s.regenerate((err) => (err ? reject(err) : resolve())))
        if (req.method !== 'GET') throw problem(401, 'Session expired. Sign in again.')
      }
    }
    if (req.method === 'GET' && req.path === '/auth/session' && !req.session.csrf) {
      req.session.csrf = nonce()
      await persistSession(req)
    }
    next()
  })
  api.use((req, res, next) => {
    if (req.method !== 'GET' && (req.path.startsWith('/auth/') || req.path.startsWith('/users/me'))) {
      const user = req.user?.id
      res.once('finish', () => {
        if (res.statusCode < 300) app.locals.live?.account(user)
      })
    }
    next()
  })
  api.use('/auth', authRoutes(pool, config))
  api.use('/users/me', profileRoutes(pool, config))
  api.use('/ai', assistantRoutes(pool, config.ai))
  api.use('/messages', messageRoutes(pool))
  api.use('/groups', groupRoutes(pool))
  api.use('/notifications', notificationRoutes(pool))
  api.use(adminRoutes(pool, config))
  api.use(friendRoutes(pool))
  api.use(spaceRoutes(pool))
  api.use(plannerRoutes(pool))
  api.use((req, res) => res.status(404).json({ error: 'Page not found.' }))
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err)
    if (err instanceof ZodError) return res.status(400).json({ error: err.issues[0].message })
    if (err.code === '23505')
      return res.status(409).json({
        error:
          err.constraint === 'users_username_key'
            ? 'That username is unavailable.'
            : 'This item already exists.',
      })
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' })
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' })
    if (err.expose && err.status && !err.type)
      return res.status(err.status).json({ error: err.message })
    if (
      [
        '57P01',
        '57P02',
        '57P03',
        '53300',
        'ECONNREFUSED',
        'ECONNRESET',
        'ETIMEDOUT',
        'EPIPE',
        '08006',
      ].includes(err.code) ||
      /connection timeout|timeout exceeded when trying to connect|Connection terminated/.test(
        err.message || ''
      )
    )
      return res.status(503).json({ error: 'Service temporarily unavailable. Please try again.' })
    console.error('Request failed')
    res.status(500).json({ error: 'Something went wrong. Try again shortly.' })
  })
  return app
}
