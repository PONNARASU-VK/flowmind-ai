import { useState, useEffect } from 'react'
import {
  ArrowUpRight,
  ShieldCheck,
  RotateCw,
  LockKeyhole,
  Search,
  CircleCheck,
  CalendarDays,
} from 'lucide-react'
import { DateTime } from 'luxon'
import { api } from '../api'
import { useSpace } from '../Space'
import { Tabs, PageTitle, Empty, Select, useAction } from '../components/Tools'
import { Password, Alert, Busy, Dialog } from '../components/UI'
import { reasons } from '../components/Report'
import '../styles/admin.css'

const actions = {
  grant: 'Granted operator role',
  revoke: 'Revoked operator role',
  review: 'Viewed report',
  resolved: 'Resolved report',
  dismissed: 'Dismissed report',
  suspend: 'Suspended account',
  restore: 'Restored account',
}
const when = (value) => DateTime.fromISO(value).toFormat('d LLL yyyy, h:mm a')
const handle = (name) => (name ? '@' + name : 'Deleted account')
const reasonNames = { ...reasons, appeal: 'Appeal accepted', mistake: 'Correction' }
function usePage(url, epoch) {
  const [state, setState] = useState({})
  useEffect(() => {
    let live = true
    api('/admin' + url)
      .then((data) => {
        if (live) setState({ url, epoch, data })
      })
      .catch((e) => {
        if (live) setState({ url, epoch, error: e.message })
      })
    return () => {
      live = false
    }
  }, [url, epoch])
  return state.url === url && state.epoch === epoch ? state : {}
}
function Overview({ summary: s, list, review, show }) {
  const services = s.services
  const rows = [
    ['API', 'Ready', 'Request succeeded'],
    [
      'PostgreSQL',
      'Ready',
      services.connections +
        ' of ' +
        services.maximum +
        ' pool connections · ' +
        services.waiting +
        ' waiting',
    ],
    ['Live updates', services.live ? 'Running' : 'Unavailable', 'Socket.IO on this server'],
    [
      'FlowMind AI',
      { gemini: 'Configured', demo: 'Local demo', off: 'Off' }[services.ai],
      s.gemini + ' Gemini requests · ' + s.failed + ' failed AI requests',
    ],
    [
      'Cloudflare',
      services.challenge === 'test'
        ? 'Test keys'
        : services.challenge === 'configured'
          ? 'Configured'
          : 'Off',
      'Turnstile',
    ],
    [
      'Email',
      services.mail === 'capture' ? 'Local mailbox' : 'Configured',
      'Verification and recovery',
    ],
  ]
  return (
    <>
      <div className="pm-numbers">
        {[
          ['Verified users', s.accounts, s.joined + ' new in ' + s.days + ' days'],
          ['Workspaces', s.workspaces, s.shared + ' shared'],
          ['AI requests', s.requests, 'Last ' + s.days + ' days'],
          ['Open reports', s.reports, 'Awaiting review'],
        ].map(([title, value, detail]) => (
          <div key={title}>
            <span className="pm-label">{title}</span>
            <strong>{value}</strong>
            <small>{detail}</small>
          </div>
        ))}
      </div>
      <div className="ops-grid">
        <section className="ops-services">
          <h2>Service status</h2>
          {rows.map(([title, status, detail]) => (
            <div className="ops-line between" key={title}>
              <div>
                <b>{title}</b>
                <small>{detail}</small>
              </div>
              <span className="inline">
                {status === 'Ready' && <CircleCheck size={15} />}
                {status}
              </span>
            </div>
          ))}
          <p className="help">External services show configuration only.</p>
        </section>
        <div className="stack">
          <section className="pm-detail">
            <div className="between">
              <h2>Reports to review</h2>
              <button className="text-link" onClick={show}>
                View all
              </button>
            </div>
            {list.error ? (
              <Alert>{list.error}</Alert>
            ) : !list.data ? (
              <Busy />
            ) : list.data.items.length ? (
              list.data.items.slice(0, 3).map((r) => (
                <button className="ops-line between" key={r.id} onClick={() => review(r)}>
                  <div>
                    <b>{reasons[r.category]}</b>
                    <small>
                      Report #{r.id} · {when(r.created_at)}
                    </small>
                  </div>
                  <ArrowUpRight size={17} />
                </button>
              ))
            ) : (
              <div className="ops-line">No reports awaiting review.</div>
            )}
            <p className="inline help">
              <LockKeyhole size={16} />
              Private chats and notes stay hidden.
            </p>
          </section>
          <section className="pm-detail">
            <h2>Request errors</h2>
            <p className="help">Since this server started · {Math.floor(s.uptime / 60)} min uptime</p>
            {[
              ['Server errors', s.errors.server],
              ['Unavailable', s.errors.unavailable],
              ['Rate limited', s.errors.limited],
            ].map(([label, n]) => (
              <div className="ops-line between" key={label}>
                {label}
                <b>{n}</b>
              </div>
            ))}
          </section>
        </div>
      </div>
    </>
  )
}
function ChangeAccess({ account, close, saved }) {
  const { run, busy, error } = useAction()
  const restore = account.suspended
  const verb = restore ? 'Restore' : 'Suspend'
  return (
    <Dialog title={verb + ' @' + account.username + '?'} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.currentTarget))
          run(async () => {
            await api('/admin/accounts/' + account.id, 'PATCH', {
              ...data,
              version: account.version,
              action: restore ? 'restore' : 'suspend',
            })
            saved(restore ? 'Account restored.' : 'Account suspended. Active sessions revoked.')
          })
        }}
      >
        <p>
          {restore
            ? 'They can sign in again with their existing account.'
            : 'This signs them out on all devices and prevents new sign-ins. Their work remains stored.'}
        </p>
        <Select
          label="Moderation reason"
          name="reason"
          values={restore ? { appeal: 'Appeal accepted', mistake: 'Correction' } : reasons}
        />
        <Password label="Your current password" name="current" current />
        <Alert>{error}</Alert>
        <div className="between wrap">
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {verb} account
          </button>
        </div>
      </form>
    </Dialog>
  )
}
function Review({ row, close, saved, moderate }) {
  const { busy, error, run } = useAction()
  function resolve(action) {
    run(async () => {
      await api('/admin/reports/' + row.id, 'PATCH', { action })
      saved('Report ' + action + '.')
    })
  }
  return (
    <Dialog title={'Report #' + row.id} close={close}>
      <div className="stack">
        <div className="between wrap">
          <b>
            {reasons[row.category]} · {handle(row.account.username)}
          </b>
          {!row.account.protected && (
            <button className="secondary" onClick={() => moderate(row.account)}>
              {row.account.suspended ? 'Restore' : 'Suspend'}
            </button>
          )}
        </div>
        <p dir="auto" className="ops-text">
          {row.details}
        </p>
        <p className="help">
          Closing this report erases the description. Account access changes are separate and logged.
        </p>
        <Alert>{error}</Alert>
        <div className="between wrap">
          <button className="secondary" disabled={busy} onClick={() => resolve('dismissed')}>
            Dismiss
          </button>
          <button className="primary" disabled={busy} onClick={() => resolve('resolved')}>
            Resolve report
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export default function Admin({ controls }) {
  const { notify } = useSpace()
  const [tab, setTab] = useState('Overview')
  const [days, setDays] = useState('7')
  const [state, setState] = useState('open')
  const [epoch, setEpoch] = useState(0)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState([])
  const [account, setAccount] = useState()
  const [report, setReport] = useState()
  const { run, busy, error, setError } = useAction()
  const accounts = tab === 'Accounts',
    reports = tab === 'Reports'
  const [filter, setFilter] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilter(query.trim().replace(/^@/, '').toLowerCase())
      setCursor([])
    }, 250)
    return () => clearTimeout(timer)
  }, [query])
  const base = accounts
    ? '/accounts?q=' + encodeURIComponent(filter)
    : tab === 'Audit log'
      ? '/audit?'
      : '/reports?state=' + (reports ? state : 'open')
  const summary = usePage('?days=' + days, epoch)
  const page = usePage(
    base +
      (cursor.length
        ? '&' + (accounts ? 'after' : 'before') + '=' + encodeURIComponent(cursor.at(-1))
        : ''),
    epoch
  )
  const list = page.data?.items
  function switchTab(value) {
    setTab(value)
    setCursor([])
    setError('')
  }
  function refresh() {
    setEpoch((e) => e + 1)
    setCursor([])
    setError('')
  }
  function saved(msg) {
    setAccount(null)
    setReport(null)
    notify(msg)
    refresh()
  }
  const review = (r) =>
    run(async () => setReport(await api('/admin/reports/' + r.id + '/review', 'POST', {})))
  return (
    <>
      <header className="bar">{controls}</header>
      <div className="canvas pm-canvas ops">
        <PageTitle title="Platform overview" subtitle="Administrator access · System totals only">
          <button className="icon" aria-label="Refresh platform data" onClick={refresh}>
            <RotateCw size={17} />
          </button>
          {tab === 'Overview' && (
            <label className="pm-range">
              <CalendarDays size={17} />
              <select
                aria-label="Statistics period"
                value={days}
                onChange={(e) => setDays(e.target.value)}
              >
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
              </select>
            </label>
          )}
        </PageTitle>
        <Tabs options={['Overview', 'Reports', 'Accounts', 'Audit log']} value={tab} set={switchTab} />
        <Alert>{error || summary.error || page.error}</Alert>
        {tab === 'Overview' ? (
          summary.data ? (
            <Overview
              summary={summary.data}
              list={page}
              review={review}
              show={() => switchTab('Reports')}
            />
          ) : (
            !summary.error && <Busy />
          )
        ) : (
          <>
            <div className="between wrap toolbar">
              <h2>
                {accounts ? 'Verified accounts' : reports ? 'Abuse reports' : 'Administrator actions'}
              </h2>
              {accounts && (
                <label className="input ops-search">
                  <Search size={16} />
                  <input
                    type="search"
                    aria-label="Find an account"
                    placeholder="Find by username"
                    maxLength={25}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
              )}
              {reports && (
                <select
                  aria-label="Report status"
                  value={state}
                  onChange={(e) => {
                    setState(e.target.value)
                    setCursor([])
                  }}
                >
                  <option value="open">Open</option>
                  <option value="closed">Closed</option>
                </select>
              )}
            </div>
            {!list ? (
              !page.error && <Busy />
            ) : !list.length ? (
              <Empty
                icon={ShieldCheck}
                title={reports ? 'No ' + state + ' reports' : 'No matching records'}
              />
            ) : (
              list.map((r) => (
                <div className="ops-line between wrap" key={r.id}>
                  {accounts ? (
                    <>
                      <div>
                        <b>{handle(r.username)}</b>
                        <small>
                          {r.protected
                            ? 'Platform administrator'
                            : r.suspended
                              ? 'Suspended'
                              : 'Active'}
                        </small>
                      </div>
                      {!r.protected && (
                        <button className="secondary" onClick={() => setAccount(r)}>
                          {r.suspended ? 'Restore' : 'Suspend'}
                        </button>
                      )}
                    </>
                  ) : reports ? (
                    <>
                      <div>
                        <b>
                          #{r.id} · {reasons[r.category]}
                        </b>
                        <small>
                          {handle(r.username)} · {when(r.created_at)}
                        </small>
                      </div>
                      {r.state === 'open' ? (
                        <button className="secondary" disabled={busy} onClick={() => review(r)}>
                          Review
                        </button>
                      ) : (
                        <span>{r.state}</span>
                      )}
                    </>
                  ) : (
                    <>
                      <div>
                        <b>
                          {actions[r.action]} · {handle(r.subject)}
                        </b>
                        <small>
                          {['grant', 'revoke'].includes(r.action)
                            ? 'Operator console'
                            : handle(r.actor)}
                          {r.reason ? ' · ' + reasonNames[r.reason] : ''}
                          {r.report_id ? ' · Report #' + r.report_id : ''}
                        </small>
                      </div>
                      <small>{when(r.created_at)}</small>
                    </>
                  )}
                </div>
              ))
            )}
            <div className="inline toolbar">
              {cursor.length > 0 && (
                <button className="secondary" onClick={() => setCursor(cursor.slice(0, -1))}>
                  Previous
                </button>
              )}
              {page.data?.more && (
                <button
                  className="secondary"
                  onClick={() =>
                    setCursor([...cursor, accounts ? list.at(-1).username : list.at(-1).id])
                  }
                >
                  Next
                </button>
              )}
            </div>
          </>
        )}
      </div>
      {account ? (
        <ChangeAccess account={account} close={() => setAccount(null)} saved={saved} />
      ) : report ? (
        <Review row={report} close={() => setReport(null)} saved={saved} moderate={setAccount} />
      ) : null}
    </>
  )
}
