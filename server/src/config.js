import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

function turnstileConfig(env, prod) {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim()
  const secret = env.TURNSTILE_SECRET_KEY?.trim()
  if (!prod && !siteKey && !secret) return null
  if (!siteKey || !secret) throw Error('Set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY')

  // Cloudflare's public test credentials return a fixed hostname and no action.
  const testing = /^[123]x0{20}(AA|AB|BB|FF)$/.test(siteKey)
  const testSecret = /^[123]x0{31}AA$/.test(secret)
  if (prod && (testing || testSecret)) throw Error('Turnstile test keys cannot be used in production')
  if (testing !== testSecret) throw Error('Cannot mix test and live Turnstile keys')
  return { siteKey, secret, testing }
}

export function localSecret(folder, name) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = resolve(folder, name)
  if (!existsSync(file))
    writeFileSync(file, randomBytes(36).toString('hex'), { mode: 0o600, flag: 'wx' })
  return readFileSync(file, 'utf8').trim()
}

export function configuration(env = process.env, mode = env.NODE_ENV || 'development') {
  const prod = mode === 'production'
  const test = mode === 'test'
  z.enum(['production', 'test', 'development']).parse(mode)
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(env.PORT || 3000)
  const folder = resolve('.local', test ? 'test' : 'development')
  const origin = new URL(
    env.FRONTEND_URL ||
      (env.CODEX_PREVIEW_HOST ? 'https://' + env.CODEX_PREVIEW_HOST : 'http://localhost:' + port)
  ).origin
  const database = test ? env.TEST_DATABASE_URL : env.DATABASE_URL
  if (database && !/^postgres(ql)?:\/\//.test(database))
    throw Error('Expected a PostgreSQL connection URL')
  if (
    test &&
    database &&
    (!new URL(database).pathname.endsWith('_test') || database === env.DATABASE_URL)
  )
    throw Error('A separate database ending in _test is required')
  if (prod && (!env.FRONTEND_URL || !origin.startsWith('https://') || !database || !env.SESSION_SECRET))
    throw Error('Set DATABASE_URL, SESSION_SECRET and an HTTPS FRONTEND_URL in production')
  if (prod) {
    const url = new URL(database)
    if (
      url.searchParams.getAll('sslmode').length !== 1 ||
      url.searchParams.get('sslmode') !== 'verify-full' ||
      [...url.searchParams.keys()].some(
        (k) => k !== 'sslmode' && k !== 'application_name' && k !== 'channel_binding'
      )
    )
      throw Error('Production PostgreSQL requires sslmode=verify-full and a trusted certificate.')
    if (env.TRUST_PROXY !== '1') throw Error('Production requires one trusted TLS proxy.')
    if (env.FRONTEND_URL !== origin && env.FRONTEND_URL !== origin + '/')
      throw Error('Use a single HTTPS origin without a path.')
    if (env.SESSION_SECRET.trim().length < 32) throw Error('Use a random session secret.')
  }
  const mail = test ? 'capture' : env.EMAIL_PROVIDER || 'capture'
  if (prod && mail !== 'brevo') throw Error('Configure a production mail provider')
  if (mail === 'brevo' && (!env.BREVO_API_KEY || !z.email().safeParse(env.EMAIL_FROM).success))
    throw Error('Configure the Brevo sender and key')
  return {
    port,
    folder,
    origin,
    prod,
    test,
    secure: origin.startsWith('https://'),
    proxy: Boolean(env.CODEX_PREVIEW_HOST || env.TRUST_PROXY === '1'),
    database,
    secret: z
      .string()
      .min(32)
      .parse(env.SESSION_SECRET || localSecret(folder, 'session-key')),
    poolMax: z.coerce
      .number()
      .int()
      .positive()
      .max(50)
      .parse(env.PG_POOL_MAX || 5),
    loginLimit: z.coerce
      .number()
      .int()
      .positive()
      .parse(env.LOGIN_LIMIT_MAX || 15),
    turnstile: turnstileConfig(env, prod),
    ai: assistantConfig(env, prod, test),
    mail: z.enum(['capture', 'brevo']).parse(mail),
    from: env.EMAIL_FROM,
    mailKey: env.BREVO_API_KEY,
    hashCost: test ? 4 : 12,
  }
}

function assistantConfig(env, prod, test) {
  const requested = test ? 'demo' : env.AI_MODE || (prod ? 'off' : 'demo')
  const live =
    requested === 'gemini' && env.AI_ELIGIBILITY_CONFIRMED === 'true' && !!env.GEMINI_API_KEY?.trim()
  const limit = (key, fallback) =>
    z.coerce
      .number()
      .int()
      .positive()
      .max(1000000)
      .catch(fallback)
      .parse(test ? fallback : env[key])
  const model = env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite'
  const enabled = live && /^gemini-[a-z0-9.-]{1,65}$/.test(model)
  return {
    mode: enabled ? 'gemini' : requested === 'demo' && !prod ? 'demo' : 'off',
    key: enabled ? env.GEMINI_API_KEY.trim() : undefined,
    model,
    daily: limit('AI_USER_DAILY_LIMIT', 10),
    global: limit('AI_GLOBAL_DAILY_LIMIT', test ? 100000 : 100),
    minute: limit('AI_USER_MINUTE_LIMIT', 5),
    globalMinute: limit('AI_GLOBAL_MINUTE_LIMIT', test ? 100000 : 15),
    timeout: 35000,
  }
}
