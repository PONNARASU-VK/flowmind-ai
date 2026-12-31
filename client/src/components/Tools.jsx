import { useWorkspaceUpdates } from '../Social'
import { useState, useEffect, useRef } from 'react'
import { Plus, Search, X, ArrowUpRight } from 'lucide-react'
import { DateTime } from 'luxon'
import { useSpace } from '../Space'
import { Alert, Busy } from './UI'

export const stages = { todo: 'To do', doing: 'In progress', review: 'In review', done: 'Completed' }
export const splitLabels = (value) => [
  ...new Set(
    value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  ),
]
export const named = (rows, key) => rows.find((r) => r.id === key)?.name
export const local = (iso, zone) => DateTime.fromISO(iso, { zone })

export function Header({ controls, filter, setFilter, placeholder, add, label }) {
  const [open, setOpen] = useState(false)
  const ref = useRef()
  function focus() {
    setOpen(true)
    requestAnimationFrame(() => ref.current?.focus())
  }
  function clear() {
    setOpen(false)
    setFilter('')
  }
  useEffect(() => {
    function shortcut(e) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        focus()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  return (
    <header className={'bar' + (open ? ' searching' : '')}>
      {controls}
      <button className="phone-only icon search-open" aria-label="Open search" onClick={focus}>
        <Search size={19} />
      </button>
      <div className="search">
        <Search size={18} />
        <input
          type="search"
          ref={ref}
          aria-label="Search this view"
          placeholder={placeholder}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') clear()
          }}
        />
        <kbd>Ctrl K</kbd>
        <button className="phone-only icon" aria-label="Close search" onClick={clear}>
          <X size={19} />
        </button>
      </div>
      {add && (
        <>
          <span className="divider" />
          <button className="primary round" aria-label={'Quick add ' + label} onClick={add}>
            <Plus size={21} />
          </button>
        </>
      )}
    </header>
  )
}
export function PageTitle({ title, subtitle, label, add, children }) {
  return (
    <div className="between page-title">
      <div>
        <h1>{title}</h1>
        {subtitle && <div className="subline">{subtitle}</div>}
      </div>
      <div className="inline wrap">
        {children}
        {add && (
          <button className="primary" onClick={add}>
            <Plus size={18} />
            New {label}
          </button>
        )}
      </div>
    </div>
  )
}
export function Tabs({ value, set, options }) {
  return (
    <div className="view-tabs">
      {options.map((o) => {
        const [key, label, count] = Array.isArray(o) ? o : [o, o]
        return (
          <button type="button" key={key} aria-pressed={value === key} onClick={() => set(key)}>
            {label}
            {count != null && <span>{count}</span>}
          </button>
        )
      })}
    </div>
  )
}
export function Empty({ icon: Icon, title, detail, action, label }) {
  return (
    <section className="empty">
      <Icon size={32} />
      <h4>{title}</h4>
      {detail && <p className="help">{detail}</p>}
      {action && (
        <button className="text-link inline" onClick={action}>
          {label}
          <ArrowUpRight size={17} />
        </button>
      )}
    </section>
  )
}
export function Select({ label, values, children, ...props }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select aria-label={label} {...props}>
        {children}
        {Object.entries(values || {}).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}
export function ProjectSelect({ value, disabled }) {
  const { projects } = useSpace()
  return (
    <Select name="project" label="Project" defaultValue={value || ''} disabled={disabled}>
      <option value="">No project</option>
      {projects
        .filter((p) => !p.archived || p.id === value)
        .map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
    </Select>
  )
}
export function People({ members }) {
  return (
    <div className="people" aria-label="Workspace members">
      {members.slice(0, 4).map((m) => (
        <span key={m.id} title={m.fullName}>
          {m.fullName
            .split(/\s+/)
            .map((w) => w[0])
            .slice(0, 2)
            .join('')
            .toUpperCase()}
        </span>
      ))}
      {members.length > 4 && <span>+{members.length - 4}</span>}
    </div>
  )
}
export function useAction() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  async function run(action) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
      pending.current = false
    }
  }
  return { busy, error, run, setError }
}
export function Thread({ path, comments, readOnly }) {
  const { request, user } = useSpace()
  const [messages, setMessages] = useState([])
  const [more, setMore] = useState(false)
  const [text, setText] = useState('')
  const { run, busy, error } = useAction()
  const url = path + '/activity'
  useWorkspaceUpdates(() => load().catch(() => setMessages([])))
  async function load(before) {
    const params = new URLSearchParams()
    if (comments != null) params.set('comments', comments)
    if (before) params.set('before', before)
    const { entries } = await request(url + '?' + params)
    setMore(entries.length === 40)
    setMessages((old) => (before ? [...old, ...entries] : entries))
  }
  useEffect(() => {
    run(() => load())
  }, [path, comments])
  return (
    <section className="thread">
      {!readOnly && comments !== false && (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault()
            run(async () => {
              await request(url, 'POST', { message: text })
              setText('')
              await load()
            })
          }}
        >
          <input
            className="input"
            aria-label="Comment"
            placeholder="Write a comment"
            value={text}
            maxLength={2000}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="secondary" disabled={busy || !text.trim()}>
            Post
          </button>
        </form>
      )}
      <Alert>{error}</Alert>
      {messages.map((m) => (
        <div className="entry" key={m.id}>
          <small>
            {m.username ? '@' + m.username : 'Former user'} ·{' '}
            {local(m.created_at, user.timezone).toFormat('d LLL yyyy, h:mm a')}
          </small>
          <p>{m.message}</p>
        </div>
      ))}
      {busy ? (
        <Busy />
      ) : !messages.length ? (
        <p className="help">{comments === false ? 'No activity yet.' : 'No comments yet.'}</p>
      ) : (
        more && (
          <button className="text-link" onClick={() => run(() => load(messages.at(-1).id))}>
            Load earlier entries
          </button>
        )
      )}
    </section>
  )
}
