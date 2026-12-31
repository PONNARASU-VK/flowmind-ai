import { randomBytes, createHash } from 'node:crypto'
import { z } from 'zod'

export const nonce = () => randomBytes(32).toString('hex')
export const digest = (value) => createHash('sha256').update(value).digest('hex')
export function problem(status, message) {
  return Object.assign(new Error(message), { status, expose: true })
}
export function requireUser(req, res, next) {
  if (!req.user) throw problem(401, 'Sign in to continue.')
  next()
}
export const id = z.uuid('Invalid record ID.')
export const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address.').max(254))
export const name = z.string().trim().min(1, 'Enter your name.').max(70, 'Use 70 characters or fewer.')
export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,24}$/, 'Use 3–24 letters, numbers or underscores for your username.')
export const password = z
  .string()
  .min(12, 'Use at least 12 characters.')
  .refine((v) => Buffer.byteLength(v) <= 72, 'Use 72 bytes or fewer for your password.')
export const token = z.string().regex(/^[0-9a-f]{64}$/, 'This link is invalid or has expired.')
export const profileFields =
  'id,platform_admin AS "platformAdmin",full_name AS "fullName", username,email,timezone,avatar,discoverable,show_presence AS "showPresence",show_profile AS "showProfile",show_last_seen AS "showLastSeen",created_at AS "joinedAt"'
