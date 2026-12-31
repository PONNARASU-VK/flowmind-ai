import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Bell,
  CheckCheck,
  Check,
  Trash2,
  SlidersHorizontal,
  MessageCircle,
  UsersRound,
  UserRoundPlus,
  FolderKanban,
  CircleCheck,
  Building2,
  AlarmClock,
  Sparkles,
} from 'lucide-react'
import { api } from '../api'
import { useSocial, useLiveEvent } from '../Social'
import { useSpace } from '../Space'
import { Header, PageTitle, Tabs, Empty, local, useAction } from '../components/Tools'
import { Alert, Busy, Dialog } from '../components/UI'
import { Confirm } from '../components/SocialUI'

const categories = {
  friends: ['Friend requests', UserRoundPlus],
  messages: ['New messages', MessageCircle],
  groups: ['Group invitations', UsersRound],
  workspaces: ['Workspace invitations', Building2],
  tasks: ['Task assignments and completions', CircleCheck],
  projects: ['Project updates', FolderKanban],
  reminders: ['Deadlines and reminders', AlarmClock],
  ai: ['AI action confirmations', Sparkles],
}
function Preferences({ close }) {
  const { social, mutate } = useSocial()
  const { notify } = useSpace()
  const [prefs, setPrefs] = useState(social.preferences)
  const { run, busy, error } = useAction()
  return (
    <Dialog title="Notification preferences" close={close}>
      <div className="stack">
        <p className="help">
          Choose which updates appear here. Reminders run while the server is online. Muted
          conversations stay quiet.
        </p>
        {Object.entries(categories).map(([key, [label]]) => (
          <label key={key} className="between setting-row">
            {label}
            <input
              type="checkbox"
              checked={prefs[key] !== false}
              onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })}
            />
          </label>
        ))}
        <Alert>{error}</Alert>
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await mutate('/notifications/preferences', 'PATCH', prefs)
              notify('Notification preferences saved')
              close()
            })
          }
        >
          Save preferences
        </button>
      </div>
    </Dialog>
  )
}

export default function Notifications({ controls }) {
  const { social, mutate } = useSocial()
  const { user, space, switchTo } = useSpace()
  const [filter, setFilter] = useState('')
  const [tab, setTab] = useState('All')
  const [modal, setModal] = useState(null)
  const [page, setPage] = useState(null)
  const [fetchError, setFetchError] = useState('')
  const { run, busy, error } = useAction()
  const serial = useRef(0)
  const navigate = useNavigate()
  const load = useCallback(async (before) => {
    const version = ++serial.current
    try {
      const data = await api('/notifications' + (before ? '?before=' + before : ''))
      if (version !== serial.current) return
      setPage((old) => (before ? { ...data, items: [...old.items, ...data.items] } : data))
      setFetchError('')
    } catch (e) {
      if (version === serial.current) setFetchError(e.message)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])
  useLiveEvent('sync', () => load())
  useLiveEvent('connect', () => load())
  useLiveEvent('permissions', () => load())
  async function change(row, method = 'PATCH') {
    await mutate('/notifications/' + (row?.id || 'read'), method)
    await load()
  }
  async function open(row) {
    if (!row.opened) await change(row)
    if (row.workspace_id && space.id !== row.workspace_id) await switchTo(row.workspace_id)
    navigate(row.link)
  }
  const rows = page?.items.filter(
    (row) =>
      (tab === 'All' ||
        (tab === 'Unread'
          ? !row.opened
          : tab === 'Messages'
            ? row.category === 'messages'
            : ['groups', 'workspaces', 'friends'].includes(row.category))) &&
      row.title.toLowerCase().includes(filter.trim().toLowerCase())
  )
  return (
    <>
      <Header {...{ controls, filter, setFilter }} placeholder="Filter updates" />
      <div className="canvas social-page">
        <PageTitle
          title="Notifications"
          subtitle={social.unread + ' unread update' + (social.unread === 1 ? '' : 's')}
        >
          <button
            className="secondary"
            disabled={!social.unread || busy}
            onClick={() => run(() => change())}
          >
            <CheckCheck size={18} />
            Mark all as read
          </button>
          <button
            className="icon"
            aria-label="Notification preferences"
            onClick={() => setModal('prefs')}
          >
            <SlidersHorizontal size={19} />
          </button>
        </PageTitle>
        <Tabs
          options={['All', ['Unread', 'Unread', social.unread], 'Messages', 'Invitations']}
          value={tab}
          set={setTab}
        />
        <Alert>{error || fetchError}</Alert>
        {fetchError && (
          <button className="secondary" onClick={() => load()}>
            Retry
          </button>
        )}
        {!page && !fetchError && <Busy />}
        {rows?.map((row) => {
          const [category, Icon] = categories[row.category] || ['Update', Bell]
          const date = local(row.created_at, user.timezone)
          return (
            <div key={row.id} className={'notice' + (row.opened ? '' : ' fresh')}>
              <button className="notice-body" onClick={() => run(() => open(row))}>
                <span className="notice-icon">
                  <Icon size={21} />
                </span>
                <span>
                  {row.title}
                  <small>
                    {category} ·{' '}
                    <time dateTime={row.created_at} title={date.toFormat('d LLL yyyy, h:mm a')}>
                      {date.toRelative()}
                    </time>
                  </small>
                </span>
              </button>
              {!row.opened && (
                <button
                  className="icon"
                  title="Mark as read"
                  aria-label="Mark as read"
                  onClick={() => run(() => change(row))}
                >
                  <Check size={19} />
                </button>
              )}
              <button
                className="icon"
                title="Delete notification"
                aria-label="Delete notification"
                onClick={() => setModal(row)}
              >
                <Trash2 size={17} />
              </button>
            </div>
          )
        })}
        {rows?.length === 0 && (
          <Empty
            icon={Bell}
            title={
              filter
                ? 'No matching updates'
                : tab === 'Unread'
                  ? 'You’re all caught up'
                  : 'No updates here yet'
            }
            detail={page.more ? 'Load older updates to see more.' : 'New activity will appear here.'}
          />
        )}
        {page?.more && (
          <button
            className="secondary privacy-note"
            disabled={busy}
            onClick={() => run(() => load(page.items.at(-1).id))}
          >
            Load older updates
          </button>
        )}
      </div>
      {modal === 'prefs' ? (
        <Preferences close={() => setModal()} />
      ) : (
        modal && (
          <Confirm
            title="Delete notification?"
            detail={modal.title}
            label="Delete"
            close={() => setModal()}
            action={() => change(modal, 'DELETE')}
          />
        )
      )}
    </>
  )
}
