// Loaded only by the isolated Playwright server, never by the app entry point.
import assert from 'node:assert/strict'
assert.equal(process.env.NODE_ENV, 'test')
assert.equal(process.env.TURNSTILE_SECRET_KEY, 'offline-secret')

globalThis.fetch = async (url, { body }) => {
  assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
  assert.equal(body.get('secret'), 'offline-secret')
  const [marker, action] = body.get('response').split('.')
  return Response.json({ success: marker === 'offline', hostname: '127.0.0.1', action })
}
