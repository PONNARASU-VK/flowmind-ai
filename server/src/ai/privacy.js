import { z } from 'zod'
import { DateTime } from 'luxon'
import { id, problem, digest } from '../util.js'
import { getTarget, kinds } from './actions.js'

export const categories = ['tasks', 'projects', 'deadlines', 'statistics', 'notes', 'profile']
export const preferences = z.strictObject({
  ...Object.fromEntries(categories.map((key) => [key, z.boolean()])),
  style: z.enum(['Concise', 'Step by step', 'In depth']),
})
export const defaults = Object.fromEntries([...categories.map((k) => [k, false]), ['style', 'Concise']])
export const question = z.strictObject({
  prompt: z.string().trim().min(1).max(4000),
  kind: z.enum(kinds),
  chatId: id.optional(),
  share: z.array(z.enum(categories)).max(6).default([]),
  noteId: id.optional(),
  targetId: id.optional(),
  recent: z.boolean().default(false),
})
export const generation = question.extend({
  requestId: id,
  review: z.string().length(64).optional(),
  confirmed: z.boolean().optional(),
})

// A backstop for recognizable secrets, financial and personal data. The user
// must also inspect the exact payload, since free text cannot be classified perfectly.
export function checkText(value) {
  const text = value.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '')
  const unsafe = [
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[A-Za-z0-9_-]{40,}\b/i,
    /\0|-----BEGIN [^\n]*PRIVATE KEY|(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\//i,
    /\b(?:api[_ -]?key|password|passwd|client[_ -]?secret|access[_ -]?token|session[_ -]?(?:id|token)|token|authorization|cookie|secret)\s*(?:is\b|[:=])\s*\S/i,
    /\b(?:bearer\s+\S+|AIza[\w-]{20,}|sk-[\w-]{15,}|gh[pousr]_\w{15,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)|\$2[aby]\$\d\d\$|fm\.sid=|\/(verify|reset)[?#]/i,
    /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ .()-]?){10,}|\b\d{3}-\d{2}-\d{4}\b|\b[A-Z]{2}\d{2}[A-Z\d]{11,30}\b/i,
    /\b(?:credit card|debit card|bank account|routing number|social security number|passport number|salary|my address|my diagnosis|confidential|strictly private)\b|[$€₹£]\s*\d/i,
  ]
  if (unsafe.some((rule) => rule.test(text)))
    throw problem(
      400,
      'Remove personal, financial or confidential details and credentials from your prompt or selected context.'
    )
}
export async function owned(db, space, user, chatId) {
  const row = (
    await db.query('SELECT id,title FROM ai_chats WHERE id=$1 AND workspace_id=$2 AND user_id=$3', [
      chatId,
      space.id,
      user.id,
    ])
  ).rows[0]
  if (!row) throw problem(404, 'Conversation unavailable in this workspace.')
  return row
}
export async function stats(db, space, user) {
  // Match the seven local calendar dates in Analytics. Only task totals are shared.
  const from = DateTime.now().setZone(user.timezone).startOf('day').minus({ days: 6 })
  return (
    await db.query(
      `SELECT count(*)::int AS total,count(*) FILTER(WHERE completed_at IS NOT NULL)::int AS completed,
 count(*) FILTER(WHERE completed_at IS NULL AND due_at<now())::int AS overdue,
 count(*) FILTER(WHERE completed_at>=$2 AND completed_at<=now())::int AS "completedLastWeek",
 count(*) FILTER(WHERE completed_at>=$3 AND completed_at<$2)::int AS "previousSevenDays",
 count(*) FILTER(WHERE completed_at>=$2 AND completed_at<=now() AND completed_at<=due_at)::int AS "onTimeLastWeek"
 FROM tasks t WHERE workspace_id=$1 AND NOT archived AND NOT EXISTS
 (SELECT 1 FROM projects p WHERE p.workspace_id=$1 AND p.id=t.project_id AND p.archived)`,
      [space.id, from.toJSDate(), from.minus({ days: 7 }).toJSDate()]
    )
  ).rows[0]
}
export async function prepare(db, space, user, data) {
  if (data.chatId) await owned(db, space, user, data.chatId)
  if (data.kind !== 'chat' && space.role === 'viewer')
    throw problem(403, 'Viewers can ask questions but cannot create action drafts.')
  const target = await getTarget(db, space, data.kind, data.targetId)
  const prefs = (await db.query('SELECT ai_preferences FROM users WHERE id=$1', [user.id])).rows[0]
    .ai_preferences
  const enabled = (k) => data.share.includes(k)
  if (data.share.some((k) => !prefs[k]))
    throw problem(403, 'Enable this category in AI privacy before selecting it.')
  if (enabled('notes') !== !!data.noteId) throw problem(400, 'Choose exactly one permitted note.')
  if (data.kind === 'report' && !enabled('statistics'))
    throw problem(400, 'Select productivity statistics for the report.')
  if (
    ['assign', 'report'].includes(data.kind) &&
    (data.recent || data.share.some((k) => k !== 'statistics' || data.kind !== 'report'))
  )
    throw problem(400, 'Clear unrelated context for this local action.')
  const context = {}
  if (target && enabled(data.kind === 'milestones' ? 'projects' : 'tasks'))
    context.selectedItem = target.title
  const date = (v) =>
    v ? DateTime.fromJSDate(v, { zone: user.timezone }).toFormat("yyyy-MM-dd'T'HH:mm") : null
  if (enabled('tasks') || enabled('deadlines')) {
    const tasks = await db.query(
      `SELECT title,priority,status,due_at FROM tasks t WHERE workspace_id=$1 AND NOT archived
    AND completed_at IS NULL AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.workspace_id=$1 AND p.id=t.project_id AND p.archived)
    ORDER BY due_at,id LIMIT 12`,
      [space.id]
    )
    context.tasks = tasks.rows.map((t, i) => ({
      ...(enabled('tasks')
        ? { title: t.title, priority: t.priority, status: t.status }
        : { label: 'Task ' + (i + 1) }),
      ...(enabled('deadlines') && { due: date(t.due_at) }),
    }))
  }
  if (enabled('projects') || enabled('deadlines')) {
    const projects = await db.query(
      `SELECT name,status,to_char(deadline,'YYYY-MM-DD') AS deadline FROM projects WHERE workspace_id=$1
   AND NOT archived AND status<>'completed' ORDER BY deadline,id LIMIT 8`,
      [space.id]
    )
    context.projects = projects.rows.map((p, i) => ({
      ...(enabled('projects') ? { name: p.name, status: p.status } : { label: 'Project ' + (i + 1) }),
      ...(enabled('deadlines') && { deadline: p.deadline }),
    }))
  }
  if (enabled('notes')) {
    const note = await db.query(
      `SELECT title,left(body,2400) AS excerpt FROM notes WHERE id=$1 AND workspace_id=$2 AND NOT archived
    AND (author_id=$3 OR shared)`,
      [data.noteId, space.id, user.id]
    )
    if (!note.rowCount) throw problem(403, 'Choose an accessible, unarchived note in this workspace.')
    context.note = note.rows[0]
  }
  if (enabled('statistics')) context.statistics = await stats(db, space, user)
  if (enabled('profile')) context.responseStyle = prefs.style
  if (data.recent) {
    if (!data.chatId) throw problem(400, 'Choose a conversation first.')
    const turns = await db.query(
      `SELECT left(prompt,700) AS question,left(answer,1200) AS reply FROM ai_turns
    WHERE chat_id=$1 AND cardinality(shared)=0 AND kind='chat' ORDER BY id DESC LIMIT 2`,
      [data.chatId]
    )
    if (!turns.rowCount) throw problem(400, 'There are no prompt-only replies to include yet.')
    context.previous = turns.rows.reverse()
  }
  const input = { prompt: data.prompt, kind: data.kind, context }
  if (
    ['tasks', 'project', 'milestones', 'events', 'study', 'deadline'].includes(data.kind) ||
    enabled('deadlines')
  )
    input.today = DateTime.now().setZone(user.timezone).toISODate()
  // Inspect values only. A username could itself be a key like “context”.
  function inspect(v) {
    if (typeof v === 'string') {
      checkText(v)
      for (const name of [user.fullName, user.username]) {
        if (name.length >= 6 && v.toLowerCase().includes(name.toLowerCase()))
          throw problem(400, 'Remove your name or username from the prompt and context before sending.')
      }
    } else if (v && typeof v === 'object') Object.values(v).forEach(inspect)
  }
  inspect(data.prompt)
  inspect(context)
  if (JSON.stringify(input).length > 12000) throw problem(400, 'Select less context and try again.')
  const review = digest(JSON.stringify([space.id, user.id, data.chatId, input, target]))
  return { input, review, target }
}
