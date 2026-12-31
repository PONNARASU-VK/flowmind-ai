import { createHmac } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { transaction } from './database.js'
import {
  digest,
  nonce,
  problem,
  email,
  password,
  username,
  name,
  token,
  profileFields,
} from './util.js'
import { sendLink } from './mail.js'
import { createTurnstile } from './turnstile.js'

const hour = 3600000
const invalidLink = () =>
  problem(400, 'This link is invalid or has expired. Please request another one.')

export async function persistSession(req) {
  try {
    await new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())))
  } catch {
    req.session = null
    throw problem(503, 'Session storage is temporarily unavailable.')
  }
}

export function browserState(req, config, loginRequired = false) {
  return {
    user: req.user || null,
    csrf: req.session.csrf,
    localMail: config.mail === 'capture',
    turnstile: config.turnstile && {
      siteKey: config.turnstile.siteKey,
      testing: config.turnstile.testing,
      loginRequired,
    },
  }
}
export function clearSession(req, res) {
  return new Promise((resolve, reject) =>
    req.session.destroy((error) => {
      if (error) return reject(error)
      res.clearCookie('fm.sid', { path: '/' })
      resolve()
    })
  )
}

async function signIn(req, res, config, pool, row, remember = false) {
  await new Promise((resolve, reject) =>
    req.session.regenerate((error) => (error ? reject(error) : resolve()))
  )
  req.session.csrf = nonce()
  req.session.userId = row.id
  req.session.version = row.auth_version
  req.session.created = Date.now()
  req.session.device = (req.get('user-agent') || 'Browser').slice(0, 250)
  const ttl = remember ? 30 * 24 * hour : 12 * hour
  req.session.expires = Date.now() + ttl
  if (remember) req.session.cookie.maxAge = ttl
  req.user = (
    await pool.query(
      'SELECT ' + profileFields + ' FROM users WHERE id=$1 AND NOT suspended AND auth_version=$2',
      [row.id, row.auth_version]
    )
  ).rows[0]
  if (!req.user) {
    await clearSession(req, res)
    throw problem(401, 'Sign in again.')
  }
  await persistSession(req)
  res.json(browserState(req, config))
}

async function issueToken(db, userId, purpose) {
  const raw = nonce()
  await db.query(
    `INSERT INTO account_tokens(user_id,digest,purpose,expires_at)
    VALUES ($1,$2,$3,now()+$4::interval)
    ON CONFLICT (user_id,purpose) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`,
    [userId, digest(raw), purpose, purpose === 'verify' ? '24 hours' : '30 minutes']
  )
  return raw
}
async function consumeToken(db, value, purpose) {
  const result = await db.query(
    `DELETE FROM account_tokens WHERE digest=$1 AND purpose=$2 AND expires_at>now() RETURNING user_id`,
    [digest(value), purpose]
  )
  if (!result.rowCount) throw invalidLink()
  return result.rows[0].user_id
}

export function authRoutes(pool, config) {
  const router = Router()
  const checks = createTurnstile(config)
  const fallbackHash = bcrypt.hashSync(nonce(), config.hashCost)
  const limited = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.loginLimit,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Try again in 15 minutes.' },
  })
  const mailLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.test ? 100 : 12,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many email requests. Please try again later.' },
  })
  router.get('/session', async (req, res) =>
    res.json(browserState(req, config, await checks.loginRequired(req)))
  )
  router.post('/register', mailLimit, checks.guard('register'), async (req, res) => {
    const input = z.strictObject({ email, username, fullName: name, password }).parse(req.body)
    const hash = await bcrypt.hash(input.password, config.hashCost)
    const raw = await transaction(pool, async (db) => {
      const result = await db.query(
        `INSERT INTO users(email,username,full_name,password_hash)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,
        [input.email, input.username, input.fullName, hash]
      )
      if (!result.rowCount) return null
      return issueToken(db, result.rows[0].id, 'verify')
    })
    // Do not identify registered addresses. Only a fresh .test signup gets a local link.
    let preview
    if (raw && config.mail === 'capture') preview = await sendLink(config, input.email, 'verify', raw)
    else if (raw)
      void sendLink(config, input.email, 'verify', raw).catch(() =>
        console.warn('Verification email unavailable')
      )
    res.status(202).json({ accepted: true, preview })
  })
  router.post('/verify', limited, async (req, res) => {
    const body = z.strictObject({ token }).parse(req.body)
    const row = await transaction(pool, async (db) => {
      const id = await consumeToken(db, body.token, 'verify')
      const user = await db.query(
        'UPDATE users SET verified_at=now() WHERE id=$1 AND verified_at IS NULL RETURNING id,auth_version',
        [id]
      )
      if (!user.rowCount) throw invalidLink()
      const space = await db.query(
        "INSERT INTO workspaces(name,kind,owner_id) VALUES ('Personal','personal',$1) RETURNING id",
        [id]
      )
      await db.query("INSERT INTO workspace_members VALUES($1,$2,'owner')", [space.rows[0].id, id])
      return user.rows[0]
    })
    await signIn(req, res, config, pool, row)
  })
  router.post('/login', limited, checks.guard('login'), async (req, res) => {
    const input = z
      .strictObject({
        email,
        password: z.string().min(1).max(256),
        remember: z.boolean().default(false),
      })
      .parse(req.body)
    const key = createHmac('sha256', config.secret).update(input.email).digest('hex')
    const blocked = await pool.query(
      'SELECT 1 FROM login_windows WHERE key=$1 AND expires_at>now() AND attempts>=$2',
      [key, config.loginLimit]
    )
    if (blocked.rowCount) throw problem(429, 'Too many attempts. Try again in 15 minutes.')
    const row = (
      await pool.query(
        'SELECT id,auth_version,password_hash,verified_at,suspended FROM users WHERE email=$1',
        [input.email]
      )
    ).rows[0]
    const ok = await bcrypt.compare(input.password, row?.password_hash || fallbackHash)
    if (!ok || !row || row.suspended || Buffer.byteLength(input.password) > 72) {
      await pool.query(
        `INSERT INTO login_windows(key,expires_at) VALUES($1,now()+interval '15 minutes')
       ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN login_windows.expires_at<=now() THEN 1 ELSE login_windows.attempts+1 END,
       expires_at=CASE WHEN login_windows.expires_at<=now() THEN excluded.expires_at ELSE login_windows.expires_at END`,
        [key]
      )
      return res.status(401).json({
        error: 'Email or password is incorrect.',
        turnstileRequired: await checks.failedLogin(req),
      })
    }
    await pool.query('DELETE FROM login_windows WHERE key=$1', [key])
    if (!row.verified_at)
      return res.status(403).json({ error: 'Verify your email before signing in.', unverified: true })
    await checks.clearLogin(req)
    await signIn(req, res, config, pool, row, input.remember)
  })
  router.post('/logout', async (req, res) => {
    await clearSession(req, res)
    res.sendStatus(204)
  })
  for (const [path, purpose] of [
    ['/forgot', 'reset'],
    ['/resend', 'verify'],
  ]) {
    router.post(path, mailLimit, checks.guard(path.slice(1)), async (req, res) => {
      const input = z.strictObject({ email }).parse(req.body)
      const row = (
        await pool.query('SELECT id,verified_at FROM users WHERE email=$1 AND NOT suspended', [
          input.email,
        ])
      ).rows[0]
      if (row && Boolean(row.verified_at) === (purpose === 'reset')) {
        const raw = await issueToken(pool, row.id, purpose)
        const delivery = sendLink(config, input.email, purpose, raw).catch(() =>
          console.warn('Account email could not be delivered')
        )
        if (config.mail === 'capture') await delivery
      }
      res.status(202).json({ accepted: true })
    })
  }
  router.post('/reset', limited, checks.guard('reset'), async (req, res) => {
    const body = z.strictObject({ token, password }).parse(req.body)
    const hash = await bcrypt.hash(body.password, config.hashCost)
    await transaction(pool, async (db) => {
      const id = await consumeToken(db, body.token, 'reset')
      await db.query(
        'UPDATE users SET password_hash=$2,auth_version=auth_version+1,updated_at=now() WHERE id=$1',
        [id, hash]
      )
      await db.query("DELETE FROM session WHERE sess->>'userId'=$1", [id])
    })
    await clearSession(req, res)
    res.sendStatus(204)
  })
  return router
}
