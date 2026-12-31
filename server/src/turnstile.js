import { ipKeyGenerator, MemoryStore } from 'express-rate-limit'

const endpoint = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const threshold = 3
const unavailable = 'Security check unavailable. Please try again shortly.'

export function createTurnstile({ origin, turnstile }) {
  const hostname = new URL(origin).hostname
  const failures = new MemoryStore()
  if (turnstile) failures.init({ windowMs: 15 * 60 * 1000 })

  // Match the IP grouping used by the request limiter, even across fresh sessions.
  async function loginRequired(req) {
    if (!turnstile) return false
    const record = await failures.get(ipKeyGenerator(req.ip))
    return (record?.totalHits ?? 0) >= threshold
  }

  function guard(action) {
    return async (req, res, next) => {
      if (!turnstile || (action === 'login' && !(await loginRequired(req)))) return next()
      const fail = (status, error) => res.status(status).json({ error, turnstileRequired: true })
      const token = req.get('X-Turnstile-Token')?.trim()
      if (!token || token.length > 2048) return fail(403, 'Please complete the security check.')

      let result
      try {
        // Do not forward credentials, email, link tokens or other form fields.
        const response = await fetch(endpoint, {
          method: 'POST',
          body: new URLSearchParams({ secret: turnstile.secret, response: token }),
          signal: AbortSignal.timeout(6000),
          redirect: 'error',
        })
        if (!response.ok) return fail(503, unavailable)
        result = await response.json()
      } catch {
        return fail(503, unavailable)
      }
      if (typeof result?.success !== 'boolean' || result['error-codes']?.includes('internal-error'))
        return fail(503, unavailable)

      const matches = turnstile.testing
        ? result.hostname === 'example.com'
        : result.hostname === hostname &&
          result.action === action &&
          !result.metadata?.result_with_testing_key
      if (!result.success || !matches)
        return fail(403, 'Security check failed or expired. Please try again.')
      next()
    }
  }

  return {
    guard,
    loginRequired,
    async failedLogin(req) {
      if (!turnstile) return false
      const record = await failures.increment(ipKeyGenerator(req.ip))
      return record.totalHits >= threshold
    },
    async clearLogin(req) {
      if (turnstile) await failures.resetKey(ipKeyGenerator(req.ip))
    },
  }
}
