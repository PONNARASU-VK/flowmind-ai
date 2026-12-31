// Developer-only mailbox. Never mounted as a public web route.
import { readFile, readdir } from 'node:fs/promises'
const directory = '.local/development/mail'
const files = await readdir(directory).catch(() => [])
if (!files.length) console.log('No captured mail yet.')
for (const file of files.sort().slice(-5)) {
  const { email, subject, path } = JSON.parse(await readFile(directory + '/' + file, 'utf8'))
  console.log(email, subject, '\nOpen this path on your development origin:', path)
}
