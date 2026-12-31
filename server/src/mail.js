import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { problem } from './util.js'

export async function sendLink(config, email, purpose, token) {
  const verify = purpose === 'verify'
  // Fragments are read by the client and never sent in the HTTP request URL.
  const path = '/' + purpose + '#' + token
  const subject = verify ? 'Verify your FlowMind AI email' : 'Reset your FlowMind AI password'
  const textContent =
    subject +
    ' within ' +
    (verify ? '24 hours' : '30 minutes') +
    '.\n\n' +
    config.origin +
    path +
    '\n\nIf you didn’t request this, you can ignore this message.'
  if (config.mail === 'capture') {
    const dir = resolve(config.folder, 'mail')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(
      resolve(dir, Date.now() + '-' + randomUUID() + '.json'),
      JSON.stringify({ email, subject, path }),
      { mode: 0o600 }
    )
    // Browser delivery is restricted to synthetic addresses at initial signup.
    if (verify && email.endsWith('.test')) return path
    return
  }
  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      signal: AbortSignal.timeout(8500),
      headers: { 'content-type': 'application/json', 'api-key': config.mailKey },
      body: JSON.stringify({
        sender: { email: config.from, name: 'FlowMind AI' },
        to: [{ email }],
        subject,
        textContent,
      }),
    })
    if (!response.ok) throw Error()
  } catch {
    throw problem(503, 'Email delivery is unavailable. Please try again later.')
  }
}
