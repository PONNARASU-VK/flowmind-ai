import Report from './Report'
import { Fragment, useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowLeft,
  Flag,
  Search,
  EllipsisVertical,
  Reply,
  Pencil,
  Trash2,
  SendHorizontal,
  X,
  CheckCheck,
  Check,
  BellOff,
  ArrowDown,
} from 'lucide-react'
import { api } from '../api'
import { useLiveEvent, useRoom, useSocial } from '../Social'
import { useSpace } from '../Space'
import { Photo, Find, Confirm, statusText } from './SocialUI'
import { ChatDetails } from './ChatDialogs'
import { Alert, Busy } from './UI'
import { local, useAction } from './Tools'

function useTyping(id) {
  const { socket } = useSocial()
  const [typing, setTyping] = useState([])
  const timers = useRef(new Map())
  const last = useRef(0)
  useLiveEvent('typing', (event) => {
    if (event.id !== id) return
    const user = event.user
    clearTimeout(timers.current.get(user))
    const clear = () => {
      timers.current.delete(user)
      setTyping((old) => old.filter((p) => p !== user))
    }
    if (event.active) {
      setTyping((old) => [...new Set([...old, user])])
      timers.current.set(user, setTimeout(clear, 3500))
    } else clear()
  })
  const signal = useCallback(
    (active) => {
      if (!socket.connected || (active ? Date.now() - last.current < 1200 : !last.current)) return
      last.current = active ? Date.now() : 0
      socket.volatile.emit('typing', { id, active })
    },
    [socket, id]
  )
  useEffect(
    () => () => {
      signal(false)
      timers.current.forEach(clearTimeout)
    },
    [signal]
  )
  return { typing, signal }
}

function useHistory(chat, query) {
  const { reload } = useSocial()
  const [history, setHistory] = useState(null)
  const [problem, setProblem] = useState('')
  const serial = useRef(0)
  const timeline = useRef()
  const position = useRef()
  const [bottom, setBottom] = useState(true)
  const load = useCallback(
    async (mode = 'reset', before) => {
      const seq = ++serial.current
      const params = new URLSearchParams({ q: query })
      if (before) params.set('before', before)
      try {
        const data = await api('/messages/' + chat.id + '?' + params)
        if (seq !== serial.current) return
        const node = timeline.current
        if (!node) return
        const nearEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 64
        position.current = before
          ? { distance: node.scrollHeight - node.scrollTop }
          : mode === 'reset' || nearEnd
            ? 'end'
            : null
        setHistory((old) => {
          if (before) return { ...data, items: [...data.items, ...old.items] }
          if (
            old &&
            mode === 'recent' &&
            old.items.length &&
            data.items.length &&
            old.items.some((m) => m.id === data.items[0].id)
          ) {
            const prefix = old.items.slice(
              0,
              old.items.findIndex((m) => m.id === data.items[0].id)
            )
            return { ...data, more: old.more, items: [...prefix, ...data.items] }
          }
          return data
        })
        setProblem('')
      } catch (e) {
        if (seq !== serial.current) return
        setProblem(e.message)
        if ([403, 404].includes(e.status)) {
          setHistory(null)
          reload()
        }
      }
    },
    [chat.id, query, reload]
  )
  const timer = useRef()
  useEffect(() => {
    const refresh = () => load('recent')
    const initial = setTimeout(() => load(), query ? 220 : 0)
    window.addEventListener('focus', refresh)
    return () => {
      serial.current++
      clearTimeout(initial)
      clearTimeout(timer.current)
      window.removeEventListener('focus', refresh)
    }
  }, [load])
  useRoom('chat', chat.id, load)
  useLiveEvent('permissions', () => load())
  useLiveEvent('chat:changed', (event) => {
    if (event.id !== chat.id) return
    clearTimeout(timer.current)
    if (event.kind === 'edit' || event.kind === 'members') load()
    else timer.current = setTimeout(() => load('recent'), 45)
  })
  function onScroll() {
    const el = timeline.current
    if (el) setBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 45)
  }
  function scrollDown() {
    const el = timeline.current
    if (el) el.scrollTop = el.scrollHeight
    setBottom(true)
  }
  useLayoutEffect(() => {
    const node = timeline.current
    if (!node || !history) return
    if (position.current === 'end') scrollDown()
    else if (position.current) node.scrollTop = node.scrollHeight - position.current.distance
    onScroll()
  }, [history])
  const latest = history?.items.at(-1)?.id
  const marked = useRef()
  useEffect(() => {
    if (!bottom || query || !latest || BigInt(latest) <= BigInt(chat.lastRead)) return
    function mark() {
      if (document.hidden || marked.current === latest) return
      marked.current = latest
      api('/messages/' + chat.id + '/read', 'PATCH', { through: latest }).catch(() => {
        marked.current = null
      })
    }
    mark()
    document.addEventListener('visibilitychange', mark)
    window.addEventListener('focus', mark)
    return () => {
      document.removeEventListener('visibilitychange', mark)
      window.removeEventListener('focus', mark)
    }
  }, [latest, bottom, chat.id, chat.lastRead, query, history])
  return { history, load, problem, timeline, onScroll, scrollDown, bottom }
}

async function deliver(socket, id, message) {
  let ack
  if (socket.connected) {
    try {
      ack = await socket.timeout(6000).emitWithAck('message:send', { id, ...message })
    } catch {
      /* The acknowledgement may have been lost after the commit. */
    }
  }
  if (!ack) return api('/messages/' + id, 'POST', message)
  if (!ack.ok) throw Error(ack.error)
  return ack
}

export default function Conversation({ chat }) {
  const { user } = useSpace()
  const { socket, social, reload } = useSocial()
  const { error, run, busy, setError } = useAction()
  const [details, setDetails] = useState(false)
  const [search, setSearch] = useState(false)
  const [q, setQ] = useState('')
  const { history, load, problem, timeline, onScroll, scrollDown, bottom } = useHistory(chat, q.trim())
  const [draft, setDraft] = useState('')
  const [edit, setEdit] = useState()
  const [reply, setReply] = useState()
  const [report, setReport] = useState()
  const [remove, setRemove] = useState()
  const input = useRef()
  const retry = useRef()
  const { typing, signal } = useTyping(chat.id)
  const members = history?.members || []
  const peer = social.friends.find((p) => p.id === chat.peer)
  const url = '/messages/' + chat.id
  const text = edit ? edit.body : draft
  const focus = () => requestAnimationFrame(() => input.current?.focus())
  function compose(msg, editing) {
    setSearch(false)
    setQ('')
    setError('')
    setEdit(editing ? msg : null)
    setReply(editing ? null : msg)
    focus()
  }
  function send(event) {
    event.preventDefault()
    if (!text.trim() || busy || !history) return
    signal(false)
    run(async () => {
      if (edit) {
        await api(url + '/' + edit.id, 'PATCH', { version: edit.version, body: text })
        setEdit(null)
      } else {
        const body = text.trim()
        if (!retry.current || retry.current.body !== body || retry.current.replyTo !== reply?.id)
          retry.current = { clientId: crypto.randomUUID(), body, replyTo: reply?.id }
        await deliver(socket, chat.id, retry.current)
        retry.current = null
        setDraft('')
        setReply(null)
      }
      await load(edit ? 'reset' : 'recent')
      scrollDown()
      focus()
      if (!socket.connected) reload()
    })
  }
  const typists = members.filter((m) => typing.includes(m.id)).map((m) => m.fullName)
  let day = ''
  return (
    <section className="conversation" aria-label="Conversation">
      <div className="chat-heading">
        <Link to="/messages" aria-label="Back to messages" className="back-chat icon">
          <ArrowLeft size={20} />
        </Link>
        <Photo person={peer || chat} />
        <div className="contact-name">
          <h2>{chat.name}</h2>
          <small>
            {chat.group
              ? members.length + ' member' + (members.length === 1 ? '' : 's')
              : statusText(peer) || '@' + (peer?.username || '')}
          </small>
        </div>
        {chat.muted && <BellOff size={16} aria-label="Muted" />}
        <button
          className="icon"
          aria-label="Search messages"
          onClick={() => {
            setSearch(!search)
            setQ('')
          }}
        >
          <Search size={19} />
        </button>
        <button
          className="icon"
          disabled={!history}
          aria-label="Conversation options"
          onClick={() => setDetails(true)}
        >
          <EllipsisVertical size={21} />
        </button>
      </div>
      {search && (
        <div className="inline history-search">
          <Find value={q} set={setQ} label="Search messages" />
          <button
            className="icon"
            aria-label="Close message search"
            onClick={() => {
              setQ('')
              setSearch(false)
            }}
          >
            <X size={18} />
          </button>
        </div>
      )}
      {problem && (
        <div className="between">
          <Alert>{problem}</Alert>
          <button className="secondary" onClick={() => load()}>
            Retry
          </button>
        </div>
      )}
      <div className="timeline" ref={timeline} onScroll={onScroll} role="log" aria-label="Messages">
        {!history && !problem && <Busy />}
        {history?.more && (
          <button className="text-link earlier" onClick={() => load('before', history.items[0].id)}>
            Load older messages
          </button>
        )}
        {history?.items.length === 0 && (
          <p className="day-line">{q ? 'No matching messages' : 'Start the conversation'}</p>
        )}
        {history?.items.map((m) => {
          const self = user.id === m.sender
          const date = local(m.createdAt, user.timezone)
          const dateString = date.toFormat('cccc, d LLL yyyy')
          const divider = day !== dateString
          day = dateString
          const read =
            self &&
            members.some((p) => p.id !== user.id && p.lastRead && BigInt(p.lastRead) >= BigInt(m.id))
          return (
            <Fragment key={m.id}>
              {divider && <div className="day-line">{day}</div>}
              {m.system ? (
                <p className="group-line">
                  @{m.username} {m.body} · {date.toFormat('h:mm a')}
                </p>
              ) : (
                <article className={'message' + (self ? ' outgoing' : '')}>
                  <div className="message-main">
                    <div className="bubble">
                      {chat.group && !self && <b>@{m.username}</b>}
                      {!m.deleted && m.reply && (
                        <blockquote>
                          @{m.reply.username} · {m.reply.deleted ? 'Message deleted' : m.reply.body}
                        </blockquote>
                      )}
                      {m.deleted ? <em>Message deleted</em> : <p dir="auto">{m.body}</p>}
                    </div>
                    <div className="message-time">
                      <time dateTime={m.createdAt}>{date.toFormat('h:mm a')}</time>
                      {m.editedAt && !m.deleted && ' · Edited'}
                      {self && !m.deleted && (
                        <>
                          {read ? <CheckCheck size={14} /> : <Check size={14} />}
                          {read ? 'Read' : 'Sent'}
                        </>
                      )}
                    </div>
                  </div>
                  {!m.deleted && (
                    <div className="bubble-actions">
                      <button
                        className="icon"
                        aria-label="Reply"
                        title="Reply"
                        onClick={() => compose(m, false)}
                      >
                        <Reply size={16} />
                      </button>
                      {!self && (
                        <button
                          className="icon"
                          aria-label={'Report @' + m.username}
                          title="Report account"
                          onClick={() => setReport({ id: m.sender, username: m.username })}
                        >
                          <Flag size={15} />
                        </button>
                      )}
                      {self && (
                        <>
                          <button
                            className="icon"
                            aria-label="Edit message"
                            title="Edit"
                            onClick={() => compose(m, true)}
                          >
                            <Pencil size={15} />
                          </button>
                          <button
                            className="icon"
                            aria-label="Delete message"
                            title="Delete"
                            onClick={() => setRemove(m)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </article>
              )}
            </Fragment>
          )
        })}
      </div>
      {!bottom && (
        <button className="icon jump-end" aria-label="Jump to latest" onClick={scrollDown}>
          <ArrowDown size={17} />
        </button>
      )}
      <div className="chat-foot">
        <Alert>{error}</Alert>
        {q.trim() ? (
          <button
            className="text-link"
            onClick={() => {
              setQ('')
              setSearch(false)
            }}
          >
            Return to conversation
          </button>
        ) : (
          <>
            <div className="typing" role="status">
              {typists.length > 0 &&
                typists.join(', ') + (typists.length === 1 ? ' is' : ' are') + ' typing…'}
            </div>
            {(edit || reply) && (
              <div className="quote-bar between">
                <span>
                  {edit ? 'Editing message' : 'Replying to @' + reply.username + ' · ' + reply.body}
                </span>
                <button
                  className="icon"
                  aria-label="Cancel message action"
                  onClick={() => compose(null, false)}
                >
                  <X size={16} />
                </button>
              </div>
            )}
            <form className="composer" onSubmit={send}>
              <textarea
                aria-label="Write a message"
                placeholder={'Message ' + chat.name}
                rows={1}
                maxLength={4000}
                readOnly={busy}
                ref={input}
                value={text}
                onBlur={() => signal(false)}
                onChange={(e) => {
                  const value = e.target.value
                  if (edit) setEdit({ ...edit, body: value })
                  else setDraft(value)
                  signal(!!value.trim())
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e)
                }}
              />
              <button
                aria-label={edit ? 'Save edit' : 'Send message'}
                className="primary round"
                disabled={!text.trim() || busy || !history}
              >
                {busy ? <Busy /> : edit ? <Check size={19} /> : <SendHorizontal size={18} />}
              </button>
            </form>
          </>
        )}
      </div>
      {details && history && (
        <ChatDetails {...{ chat, history, peer }} update={load} close={() => setDetails(false)} />
      )}
      {report && <Report person={report} close={() => setReport(null)} />}
      {remove && (
        <Confirm
          title="Delete message?"
          label="Delete"
          detail="Everyone in the conversation will see that you deleted this message."
          close={() => setRemove()}
          action={async () => {
            await api(url + '/' + remove.id, 'DELETE', { version: remove.version })
            if (edit?.id === remove.id || reply?.id === remove.id) compose(null, false)
            await load()
          }}
        />
      )}
    </section>
  )
}
