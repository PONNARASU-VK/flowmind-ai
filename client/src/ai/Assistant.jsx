import { chatConsent, plainChat } from './chatConsent'
import { useState, useEffect, useRef, useCallback } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import Markdown from 'react-markdown'
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  Expand,
  History,
  ListChecks,
  BookOpen,
  CalendarDays,
  ChartNoAxesCombined,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
  SquarePen,
  X,
} from 'lucide-react'
import { api } from '../api'
import { useSpace } from '../Space'
import { Dialog, Alert, Busy, Field } from '../components/UI'
import { Select, useAction, local } from '../components/Tools'
import { Find } from '../components/SocialUI'
import { Privacy, ChooseContext, Consent } from './Privacy'
import Draft, { kinds, existing } from './Draft'
import '../styles/assistant.css'

const none = { share: [] }
const suggestions = [
  [ListChecks, 'Plan React practice', 'Plan three days of React practice starting tomorrow.', 'tasks'],
  [BookOpen, 'Explain React state', 'Explain React state with a code example.', 'chat'],
  [CalendarDays, 'Build a study schedule', 'Schedule three study sessions starting tomorrow.', 'study'],
  [ChartNoAxesCombined, 'Review my week', 'Create my weekly productivity report.', 'report'],
]
function intent(text) {
  if (
    !/\b(add|create|make|draft|build|plan|schedule|change|update|set|assign|generate|organize|write)\b/i.test(
      text
    )
  )
    return 'chat'
  const matches = [
    [/milestone/i, 'milestones'],
    [/report/i, 'report'],
    [/assign/i, 'assign'],
    [/priority/i, 'priority'],
    [/deadline/i, 'deadline'],
    [/study (schedule|sessions?|plan)/i, 'study'],
    [/\b(event|events|meeting|calendar)\b/i, 'events'],
    [/\bnotes?\b/i, 'note'],
    [/\bproject\b/i, 'project'],
    [/\b(tasks?|plan|roadmap|checklist|practice)\b/i, 'tasks'],
  ]
  return matches.find(([test]) => test.test(text))?.[1] || 'chat'
}
function Response({ text }) {
  return (
    <div className="answer">
      <Markdown
        skipHtml
        allowedElements={[
          'p',
          'strong',
          'em',
          'h1',
          'h2',
          'h3',
          'h4',
          'blockquote',
          'code',
          'pre',
          'ul',
          'ol',
          'li',
          'br',
          'hr',
          'a',
        ]}
        components={{
          a: ({ href, children }) =>
            /^https:\/\//i.test(href || '') ? (
              <a href={href} rel="noreferrer noopener" target="_blank">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
function Audit({ close }) {
  const { request, user } = useSpace()
  const [rows, setRows] = useState([])
  const [more, setMore] = useState(false)
  const { busy, error, run } = useAction()
  const load = (before) =>
    run(async () => {
      const data = await request('/ai/audit' + (before ? '?before=' + before : ''))
      setRows((old) => (before ? [...old, ...data.entries] : data.entries))
      setMore(data.more)
    })
  useEffect(() => {
    load()
  }, [])
  return (
    <Dialog title="Action history" close={close}>
      <div className="stack">
        <Alert>{error}</Alert>
        {!busy && !rows.length && <p className="help">No decisions in this workspace yet.</p>}
        {rows.map((r) => (
          <div className="between wrap" key={r.id}>
            <div>
              <b>{kinds[r.kind]}</b>
              <p className="help">
                {local(r.created_at, user.timezone).toFormat('d LLL yyyy, h:mm a')}
              </p>
            </div>
            <span className="ai-state">{r.outcome}</span>
          </div>
        ))}
        {more && (
          <button className="secondary" disabled={busy} onClick={() => load(rows.at(-1).id)}>
            Older actions
          </button>
        )}
      </div>
    </Dialog>
  )
}

export default function Assistant({ controls, dock = false, close }) {
  const { space, user, request, activeProjects, activeTasks, canEdit, notify } = useSpace()
  const { chatId } = useParams()
  const { state } = useLocation()
  const [starter, setStarter] = useState(
    !dock && !chatId && state?.workspace === space.id ? state.intent : null
  )
  const started = useRef(false)
  const navigate = useNavigate()
  const [localId, setLocalId] = useState()
  const current = dock ? localId : chatId
  const [meta, setMeta] = useState()
  const [page, setPage] = useState()
  const [filter, setFilter] = useState('')
  const [modal, setModal] = useState()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [choice, setChoice] = useState('auto')
  const [target, setTarget] = useState('')
  const [selection, setSelection] = useState(none)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [partial, setPartial] = useState('')
  const [review, setReview] = useState()
  const [copied, setCopied] = useState()
  const [title, setTitle] = useState('')
  const input = useRef()
  const log = useRef()
  const controller = useRef()
  const version = useRef(0)
  const directory = useRef(0)
  const sending = useRef(false)
  const kind = choice === 'auto' ? (canEdit ? intent(draft) : 'chat') : choice
  const count = selection.share.length + (selection.recent ? 1 : 0)
  const amount = meta ? meta.remaining + ' of ' + meta.limit + ' requests left' : ''
  const mode = meta?.mode
  const localOnly = ['assign', 'report'].includes(kind)
  const ready = meta && !loading && !busy
  const summary = mode === 'demo' ? 'Local demo' : mode === 'gemini' ? 'Gemini' : 'AI offline'
  const dialogClose = () => {
    setModal(null)
    setReview(null)
    setStarter(null)
  }
  function scroll() {
    requestAnimationFrame(() => {
      if (log.current) log.current.scrollTop = log.current.scrollHeight
    })
  }
  const list = useCallback(
    async (before) => {
      const order = ++directory.current
      try {
        const data = await request(
          '/ai?q=' + encodeURIComponent(filter) + (before ? '&before=' + before : '')
        )
        if (directory.current === order)
          setMeta((old) => (before ? { ...data, chats: [...old.chats, ...data.chats] } : data))
      } catch (e) {
        if (directory.current === order) setError(e.message)
      }
    },
    [request, filter]
  )
  const read = useCallback(
    async (before) => {
      const order = ++version.current
      if (!current) {
        setPage(null)
        setLoading(false)
        return
      }
      setLoading(true)
      try {
        const data = await request('/ai/chats/' + current + (before ? '?before=' + before : ''))
        if (order !== version.current) return
        const height = log.current?.scrollHeight || 0
        setPage((old) => (before && old ? { ...data, turns: [...data.turns, ...old.turns] } : data))
        if (before)
          requestAnimationFrame(() => {
            if (log.current) log.current.scrollTop = log.current.scrollHeight - height
          })
        else
          requestAnimationFrame(() => {
            const node = log.current
            const last = node?.querySelector('.ai-exchange:last-child')
            if (node && last)
              node.scrollTop += last.getBoundingClientRect().top - node.getBoundingClientRect().top - 8
          })
      } catch (e) {
        if (order === version.current) {
          setPage(null)
          setError(e.message)
        }
      } finally {
        if (order === version.current) setLoading(false)
      }
    },
    [request, current]
  )
  useEffect(() => {
    const timer = setTimeout(() => list(), filter ? 160 : 0)
    return () => {
      clearTimeout(timer)
      directory.current++
    }
  }, [list])
  useEffect(() => {
    setError('')
    setPage(null)
    setSelection(none)
    setHistoryOpen(false)
    read()
    return () => {
      version.current++
      controller.current?.abort()
    }
  }, [read])
  useEffect(() => {
    if (partial) scroll()
  }, [partial])
  useEffect(() => {
    const keyboard = (e) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        if (historyOpen) setHistoryOpen(false)
        else if (dock) close()
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [historyOpen, dock, close])
  function startWith(prefs) {
    if (!starter) return
    const note = starter.noteId
    const keys = starter.statistics ? ['statistics'] : note ? ['notes'] : ['tasks', 'deadlines']
    setDraft(
      starter.statistics
        ? 'Explain the workspace task statistics for the past seven days. Use only the provided figures and suggest two practical next steps.'
        : note
          ? 'Summarize this selected note and list the next steps.'
          : 'Brief me on today’s tasks, overdue items and upcoming deadlines. Suggest what to do first.'
    )
    setChoice('chat')
    if (keys.every((key) => prefs[key])) {
      setSelection({ share: keys, noteId: note })
      setStarter(null)
      setError('')
    } else {
      setError(
        starter.statistics
          ? 'Enable productivity statistics and review the task counts before sending.'
          : note
            ? 'Enable selected notes in AI privacy and review this note before sending.'
            : 'Enable tasks and deadlines in AI privacy to attach them to this briefing.'
      )
      setModal('privacy')
    }
  }
  useEffect(() => {
    if (!starter || started.current || !meta) return
    started.current = true
    navigate('/ai', { replace: true, state: null })
    startWith(meta.preferences)
  }, [meta, starter])
  function switchChat(key) {
    controller.current?.abort()
    setDraft('')
    setTarget('')
    setChoice('auto')
    setSelection(none)
    setError('')
    setHistoryOpen(false)
    dialogClose()
    if (dock) setLocalId(key)
    else navigate(key ? '/ai/' + key : '/ai')
    if (!key) requestAnimationFrame(() => input.current?.focus())
  }
  function prompt(text, action) {
    resetContext()
    setDraft(text)
    setChoice(action)
    setError('')
    setTarget('')
    if (action === 'report') {
      if (meta?.preferences.statistics) setSelection({ share: ['statistics'] })
      else setModal('privacy')
    }
    input.current?.focus()
  }
  function resetContext() {
    setSelection(none)
  }
  function reviewOrSend(item) {
    if (plainChat(item) && chatConsent(user, space)) return send(item.data, item.preview)
    setReview(item)
    setModal('review')
  }

  async function send(data, preview) {
    if (sending.current) return
    sending.current = true
    dialogClose()
    setError('')
    setBusy(true)
    setPartial('')
    const abort = new AbortController()
    controller.current = abort
    scroll()
    try {
      const result = await api(
        '/ai/generate',
        'POST',
        {
          ...data,
          requestId: crypto.randomUUID(),
          ...(preview ? { review: preview.review, confirmed: true } : {}),
        },
        { space: space.id, signal: abort.signal, onDelta: (part) => setPartial((old) => old + part) }
      )
      if (abort.signal.aborted) return
      setDraft('')
      setChoice('auto')
      setTarget('')
      resetContext()
      setFilter('')
      if (current === result.chatId) await read()
      else switchChat(result.chatId)
    } catch (e) {
      setError(
        abort.signal.aborted ? 'Generation stopped. Check your history before retrying.' : e.message
      )
    } finally {
      controller.current = null
      setBusy(false)
      setPartial('')
      sending.current = false
      list()
    }
  }
  async function submit(e) {
    e.preventDefault()
    if (!ready || !draft.trim()) return
    if (kind === 'assign' && count) {
      resetContext()
      setError(
        'Assignments use a local workload count. The unrelated context was cleared. Send again to continue.'
      )
      return
    }
    setError('')
    const data = {
      prompt: draft.trim(),
      kind,
      chatId: current,
      ...selection,
      targetId: existing.includes(kind) ? target || undefined : undefined,
    }
    if (kind === 'report' && !selection.share.includes('statistics')) {
      if (!meta.preferences.statistics) setModal('privacy')
      else setSelection({ share: ['statistics'] })
      setError('Enable and select productivity statistics, then send again.')
      return
    }
    if (existing.includes(kind) && !target) {
      setError('Choose the item to update first.')
      return
    }
    const live = mode === 'gemini' && !localOnly
    if (live || count) {
      setLoading(true)
      try {
        const preview = await request('/ai/preview', 'POST', data)
        await reviewOrSend({ data, preview, live })
      } catch (e) {
        setError(e.message)
      } finally {
        setLoading(false)
      }
    } else await send(data)
  }
  async function manage(action) {
    try {
      if (action === 'rename') {
        await request('/ai/chats/' + current, 'PATCH', { title })
        await read()
      } else {
        await request('/ai/chats/' + current, 'DELETE', {})
        switchChat()
      }
      dialogClose()
      list()
    } catch (e) {
      setError(e.message)
      dialogClose()
    }
  }
  function chooseKind(value) {
    setChoice(value)
    setTarget('')
    setError('')
    if (value === 'report') setSelection({ share: meta?.preferences.statistics ? ['statistics'] : [] })
    if (value === 'assign') resetContext()
  }
  const sidebar = (
    <div className="ai-history">
      <div className="between">
        <span className="inline">
          <History size={17} />
          History
        </span>
        <button className="text-link inline" onClick={() => switchChat()}>
          <SquarePen size={16} />
          New chat
        </button>
      </div>
      <Find label="Find a chat" value={filter} set={setFilter} />
      <div className="ai-chats">
        {meta && !meta.chats.length && (
          <p className="help">
            {filter ? 'No matching chats.' : 'Your chats in ' + space.name + ' will appear here.'}
          </p>
        )}
        {meta?.chats.map((c, i) => {
          const day = local(c.updated_at, user.timezone).toFormat('d LLL yyyy')
          const prev = i
            ? local(meta.chats[i - 1].updated_at, user.timezone).toFormat('d LLL yyyy')
            : null
          return (
            <div key={c.id}>
              {day !== prev && <div className="eyebrow">{day}</div>}
              <button
                className="chat-title"
                aria-current={current === c.id ? 'page' : undefined}
                onClick={() => switchChat(c.id)}
              >
                {c.title}
              </button>
            </div>
          )
        })}
        {meta?.more && (
          <button className="text-link" onClick={() => list(meta.chats.at(-1).cursor)}>
            Older chats
          </button>
        )}
      </div>
      <div className="ai-privacy-box">
        <ShieldCheck size={22} />
        <b>{count ? count + ' selected' : 'Prompt only'}</b>
        <p>
          {count
            ? 'Review your selection before sending.'
            : 'Workspace data sharing is off for this request.'}
        </p>
        <button className="text-link" onClick={() => setModal('privacy')}>
          Privacy settings <ArrowUpRight size={15} />
        </button>
      </div>
    </div>
  )
  return (
    <>
      {!dock && (
        <header className="bar">
          {controls}
          <button className="inline ai-bar-button" onClick={() => setModal('privacy')}>
            <ShieldCheck size={18} />
            AI privacy
          </button>
        </header>
      )}
      <div className={'ai-layout' + (dock ? ' compact-ai' : '')}>
        {!dock && sidebar}
        <section className="ai-main" aria-label="FlowMind assistant">
          <header className="ai-top">
            {dock ? (
              <>
                <img src="/brand.svg" alt="" width="27" />
                <b>FlowMind AI</b>
                <button className="icon" aria-label="New chat" onClick={() => switchChat()}>
                  <SquarePen size={17} />
                </button>
              </>
            ) : (
              <>
                <button
                  className="icon ai-mobile"
                  aria-label="Chat history"
                  onClick={() => setHistoryOpen(true)}
                >
                  <History size={19} />
                </button>
                <h1>{page?.chat.title || 'New chat'}</h1>
                <button className="icon ai-mobile" aria-label="New chat" onClick={() => switchChat()}>
                  <SquarePen size={17} />
                </button>
              </>
            )}
            {dock ? (
              <Link
                to={current ? '/ai/' + current : '/ai'}
                aria-label="Expand assistant"
                aria-disabled={busy}
                onClick={(e) => {
                  if (busy) e.preventDefault()
                }}
                className="icon"
              >
                <Expand size={17} />
              </Link>
            ) : (
              <small>{mode !== 'off' && amount}</small>
            )}
            <button className="icon" aria-label="Chat options" onClick={() => setModal('options')}>
              <Ellipsis size={20} />
            </button>
            {dock && (
              <button className="icon" aria-label="Close assistant" onClick={close}>
                <X size={20} />
              </button>
            )}
          </header>
          <div className="ai-scroll" ref={log}>
            <div className="ai-feed">
              {loading && !page && <Busy />}
              {page?.more && (
                <button className="text-link" onClick={() => read(page.turns[0].id)}>
                  Load older responses
                </button>
              )}
              {!current && !busy && meta && (
                <div className="ai-welcome">
                  <img src="/brand.svg" alt="" width="53" />
                  <h2>What’s on your mind?</h2>
                  <p className="muted">
                    {mode === 'demo'
                      ? 'Try a local example. You can review and save real changes.'
                      : mode === 'gemini'
                        ? 'Ask Gemini a question or turn a plan into workspace actions.'
                        : 'Gemini is offline. Local reports and assignment suggestions are available.'}
                  </p>
                  <div className="ai-ideas">
                    {suggestions
                      .filter(
                        ([, , , action]) =>
                          (mode !== 'off' || action === 'report') && (canEdit || action === 'chat')
                      )
                      .map(([Icon, label, text, action]) => (
                        <button key={label} onClick={() => prompt(text, action)}>
                          <Icon size={19} />
                          <span>{label}</span>
                          <ArrowUpRight size={15} />
                        </button>
                      ))}
                  </div>
                </div>
              )}
              {page?.turns.map((t) => (
                <article className="ai-exchange" key={t.id}>
                  <div className="ai-question">{t.prompt}</div>
                  {t.shared.length > 0 && (
                    <small className="ai-attached">
                      <ShieldCheck size={14} /> Included{' '}
                      {t.shared.map((k) => (k === 'recent' ? 'recent exchanges' : k)).join(', ')}
                    </small>
                  )}
                  <div className="inline ai-author">
                    <img src="/brand.svg" width="25" alt="" />
                    FlowMind AI{' '}
                    <small>
                      {t.source === 'demo'
                        ? 'Local demo'
                        : t.source === 'local'
                          ? 'Workspace calculation'
                          : 'Gemini'}
                    </small>
                  </div>
                  <Response text={t.answer} />
                  {t.draft && <Draft turn={t} key={t.draft.version} updated={() => read()} />}
                  <div className="inline ai-reply-actions">
                    <button
                      className="icon"
                      title="Copy response"
                      aria-label="Copy response"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(
                            t.answer +
                              (t.draft
                                ? '\n\n' +
                                  t.draft.items
                                    .map((i) =>
                                      i.member ? 'Suggested assignment' : Object.values(i).join(' · ')
                                    )
                                    .join('\n')
                                : '')
                          )
                          setCopied(t.id)
                          setTimeout(() => setCopied(null), 2000)
                        } catch {
                          notify('Copy is unavailable in this browser.')
                        }
                      }}
                    >
                      {copied === t.id ? <Check size={16} /> : <Copy size={16} />}
                    </button>
                    <button
                      className="icon"
                      disabled={busy}
                      title="Regenerate"
                      aria-label="Regenerate"
                      onClick={() => {
                        resetContext()
                        prompt(t.prompt, t.kind)
                        setTarget(t.draft?.target?.id || '')
                        if (!existing.includes(t.kind) && !t.shared.length) {
                          const data = { prompt: t.prompt, kind: t.kind, chatId: current }
                          if (mode === 'demo') send(data)
                          else if (mode === 'gemini') {
                            setLoading(true)
                            request('/ai/preview', 'POST', data)
                              .then((preview) => {
                                return reviewOrSend({ data, preview, live: true })
                              })
                              .catch((e) => setError(e.message))
                              .finally(() => setLoading(false))
                          }
                        } else notify('Review the prompt and select any context again before sending.')
                      }}
                    >
                      <RotateCcw size={16} />
                    </button>
                    <small>{local(t.created_at, user.timezone).toFormat('d LLL, h:mm a')}</small>
                  </div>
                </article>
              ))}
              {busy && (
                <div className="ai-exchange">
                  <div className="ai-question">{draft}</div>
                  <div className="inline ai-author">
                    <Busy /> {localOnly ? 'Preparing' : 'Generating'}…
                  </div>
                  {partial && <Response text={partial} />}
                </div>
              )}
            </div>
          </div>
          <div className="ai-bottom">
            <Alert>{error}</Alert>
            {error && !meta && (
              <button
                className="text-link"
                onClick={() => {
                  setError('')
                  list()
                }}
              >
                Retry
              </button>
            )}
            {existing.includes(kind) && (
              <Select
                label={kind === 'milestones' ? 'Project to update' : 'Task to update'}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                disabled={busy}
              >
                <option value="">Choose {kind === 'milestones' ? 'a project' : 'a task'}</option>
                {(kind === 'milestones' ? activeProjects : activeTasks).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title || t.name}
                  </option>
                ))}
              </Select>
            )}
            <form className="ai-composer" onSubmit={submit}>
              <div className="composer-line">
                <button
                  type="button"
                  title="Add context"
                  aria-label="Add context"
                  className="icon"
                  disabled={!ready}
                  onClick={() => setModal('context')}
                >
                  <Plus size={20} />
                </button>
                <textarea
                  rows="1"
                  ref={input}
                  maxLength={4000}
                  aria-label="Ask FlowMind AI"
                  placeholder={current ? 'Ask a follow-up…' : 'Ask FlowMind…'}
                  value={draft}
                  readOnly={busy}
                  onChange={(e) => {
                    setDraft(e.target.value)
                    setError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e)
                  }}
                />
                {busy ? (
                  <button
                    type="button"
                    className="icon stop-ai"
                    aria-label="Stop generating"
                    onClick={(e) => {
                      e.preventDefault()
                      controller.current?.abort()
                    }}
                    key="cancel"
                  >
                    <Square size={16} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    key="send"
                    type="submit"
                    className="primary round"
                    aria-label="Send prompt"
                    disabled={!ready || !draft.trim() || (mode === 'off' && !localOnly)}
                  >
                    <ArrowUp size={21} />
                  </button>
                )}
              </div>
              <div className="ai-tools">
                <label className="ai-pill">
                  <span>{choice === 'auto' && kind === 'chat' ? 'Auto' : kinds[kind]}</span>
                  <ChevronDown size={14} />
                  <select
                    aria-label="Response type"
                    value={choice}
                    disabled={busy}
                    onChange={(e) => chooseKind(e.target.value)}
                  >
                    <option value="auto">Auto</option>
                    {Object.entries(kinds)
                      .filter(([k]) => canEdit || k === 'chat')
                      .map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="ai-pill"
                  disabled={!ready}
                  onClick={() => setModal('context')}
                >
                  <ShieldCheck size={14} />
                  {count ? count + ' selected' : 'Prompt only'}
                </button>
                <small className="ai-provider">{localOnly ? 'Local' : meta ? summary : ''}</small>
              </div>
            </form>
            <p className="ai-disclosure">
              {mode === 'gemini' && !localOnly
                ? 'Keep personal and confidential data out. Google may review unpaid requests.'
                : mode === 'demo' && !localOnly
                  ? 'Sample responses · No data sent to Google'
                  : 'Runs locally · No data sent to Google'}
            </p>
          </div>
        </section>
      </div>
      {historyOpen && (
        <Dialog title="Conversation history" close={() => setHistoryOpen(false)}>
          {sidebar}
        </Dialog>
      )}
      {modal === 'options' && (
        <Dialog title="Chat options" close={dialogClose}>
          <div className="stack">
            <p className="help">
              {summary}
              {mode !== 'off' && ' · ' + amount + ' · Resets at midnight UTC'}
            </p>
            {current && page && (
              <>
                <button
                  className="secondary"
                  onClick={() => {
                    setTitle(page.chat.title)
                    setModal('rename')
                  }}
                >
                  Rename chat
                </button>
                <button className="secondary" onClick={() => setModal('delete')}>
                  Delete chat
                </button>
              </>
            )}
            {dock && (
              <button
                className="secondary"
                onClick={() => {
                  dialogClose()
                  setHistoryOpen(true)
                }}
              >
                Conversation history
              </button>
            )}
            <button className="secondary" onClick={() => setModal('privacy')}>
              AI privacy
            </button>
            <button className="secondary" onClick={() => setModal('audit')}>
              Action history
            </button>
          </div>
        </Dialog>
      )}
      {modal === 'rename' && (
        <Dialog title="Rename chat" close={dialogClose}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              manage('rename')
            }}
          >
            <Field
              label="Chat title"
              required
              maxLength={90}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <button className="primary">Save title</button>
          </form>
        </Dialog>
      )}
      {modal === 'delete' && (
        <Dialog title="Delete chat?" close={dialogClose}>
          <div className="stack">
            <p>
              This removes this chat and its drafts. Approved workspace items, action records and usage
              counts stay intact.
            </p>
            <button className="primary" onClick={() => manage('delete')}>
              Delete permanently
            </button>
          </div>
        </Dialog>
      )}
      {modal === 'privacy' && (
        <Dialog title="AI privacy" close={dialogClose}>
          <Privacy
            saved={async (prefs) => {
              setMeta((old) => ({ ...old, preferences: prefs }))
              setSelection(kind === 'report' && prefs.statistics ? { share: ['statistics'] } : none)
              dialogClose()
              setError('')
              if (starter) startWith(prefs)
            }}
          />
        </Dialog>
      )}
      {modal === 'context' && (
        <ChooseContext
          meta={meta}
          selection={selection}
          hasChat={!!current}
          privacy={() => setModal('privacy')}
          apply={(next) => {
            setSelection(next)
            dialogClose()
            setError('')
          }}
          close={dialogClose}
        />
      )}
      {modal === 'review' && review && (
        <Consent review={review} send={() => send(review.data, review.preview)} close={dialogClose} />
      )}
      {modal === 'audit' && <Audit close={dialogClose} />}
    </>
  )
}
