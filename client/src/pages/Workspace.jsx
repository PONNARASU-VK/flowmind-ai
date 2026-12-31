import { Fragment, useState, useContext, useEffect, lazy, Suspense } from 'react'
import { NavLink, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import {
  House,
  ShieldCheck,
  Target,
  Timer,
  ChartNoAxesColumn,
  Sparkles,
  MessageCircle,
  UserRoundCheck,
  FolderKanban,
  NotebookPen,
  UsersRound,
  ChevronDown,
  Bell,
  X,
  CircleCheckBig,
  CalendarDays,
  Settings2,
  ChevronsUpDown,
  PanelLeft,
  LogOut,
  Menu,
} from 'lucide-react'
import { DateTime } from 'luxon'
import { api } from '../api'
import { Session } from '../main'
import { Brand, Avatar, initialsOf, Busy, Dialog } from '../components/UI'
import Planner from './Planner'
import { SpaceProvider, useSpace } from '../Space'
import '../styles/progress.css'
const Admin = lazy(() => import('./Admin'))
const Goals = lazy(() => import('./Goals'))
const Focus = lazy(() => import('./Focus'))
const Analytics = lazy(() => import('./Analytics'))
const Workspaces = lazy(() => import('./Workspaces'))
const Projects = lazy(() => import('./Projects'))
const Tasks = lazy(() => import('./Tasks'))
const Notes = lazy(() => import('./Notes'))
const Calendar = lazy(() => import('./Calendar'))
import '../styles/workspace.css'
import '../styles/productivity.css'
import '../styles/social.css'
import { SocialProvider, useSocial } from '../Social'
const Friends = lazy(() => import('./Friends'))
const Messages = lazy(() => import('./Messages'))
const Notifications = lazy(() => import('./Notifications'))

const Assistant = lazy(() => import('../ai/Assistant'))
const Settings = lazy(() => import('./Settings'))
const nav = [
  ['/', 'Home', House],
  ['/tasks', 'My tasks', CircleCheckBig],
  ['/projects', 'Projects', FolderKanban],
  ['/calendar', 'Calendar', CalendarDays],
  ['/notes', 'Notes', NotebookPen],
  ['/goals', 'Goals', Target],
  ['/focus', 'Focus mode', Timer],
  ['/analytics', 'Analytics', ChartNoAxesColumn],
  ['/friends', 'Friends', UserRoundCheck],
  ['/messages', 'Messages', MessageCircle],
  ['/workspaces', 'Workspaces', UsersRound],
  ['/ai', 'FlowMind AI', Sparkles],
  ['/notifications', 'Notifications', Bell],
  ['/settings', 'Settings', Settings2],
]

export default function Workspace() {
  return (
    <SocialProvider>
      <SpaceProvider>
        <Shell />
      </SpaceProvider>
    </SocialProvider>
  )
}
function Shell() {
  const { social, connected } = useSocial()
  const { focus, receivedAt } = useSpace()
  const [ended, setEnded] = useState(null)
  const quiet = !!focus.remainingQuiet && focus.remainingQuiet !== ended
  const counts = quiet
    ? {}
    : {
        '/friends': social.received.length,
        '/messages': social.invites.length + social.conversations.reduce((n, c) => n + c.unread, 0),
        '/notifications': social.unread,
      }

  const { space, spaces, invitations, switchTo, refresh: reload } = useSpace()
  const [panel, setPanel] = useState(false)
  const [picker, setPicker] = useState(false)
  const { user, refresh, notify } = useContext(Session)
  const sections = user.platformAdmin
    ? [...nav.slice(0, -1), ['/admin', 'Administration', ShieldCheck], nav.at(-1)]
    : nav
  const [lost, setLost] = useState(false)
  useEffect(() => {
    if (connected) {
      setLost(false)
      return
    }
    const timer = setTimeout(() => setLost(true), 2500)
    return () => clearTimeout(timer)
  }, [connected])
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [busy, setBusy] = useState(false)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [date, setDate] = useState(null)
  const [now, setNow] = useState(() => DateTime.now())
  useEffect(() => {
    const tick = () => setNow(DateTime.now())
    const timer = setInterval(tick, 30000)
    window.addEventListener('focus', tick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', tick)
    }
  }, [])
  useEffect(() => {
    setDrawer(false)
    setPanel(false)
    window.scrollTo(0, 0)
  }, [pathname])
  const clock = now.setZone(user.timezone)
  const today = clock.toISODate()
  useEffect(() => {
    if (today !== DateTime.fromMillis(focus.now, { zone: user.timezone }).toISODate()) reload()
  }, [today, user.timezone])
  useEffect(() => {
    const end = focus.runningUntil
    if (!end) return
    function finish() {
      setEnded(end)
      if (focus.current)
        notify(
          focus.current.mode === 'focus'
            ? 'Focus session complete. Time for a break.'
            : 'Break complete. Ready to focus?'
        )
      reload()
    }
    const timer = setTimeout(finish, Math.max(0, end - focus.now + receivedAt - Date.now()) + 50)
    return () => clearTimeout(timer)
  }, [focus, receivedAt])
  const day = pathname === '/' ? clock.toISODate() : date || clock.toISODate()
  async function logout() {
    setBusy(true)
    try {
      await api('/auth/logout', 'POST')
      await refresh(true)
      navigate('/login', { replace: true })
    } catch (e) {
      notify(e.message)
      setBusy(false)
    }
  }
  function navigation(compact = false) {
    return (
      <>
        <NavLink
          to="/"
          aria-label="FlowMind AI home"
          className="brand-link"
          onClick={() => {
            setDate(null)
            setDrawer(false)
          }}
        >
          <Brand />
        </NavLink>
        <div className="eyebrow">Workspace</div>
        {sections.map(([path, label, Icon]) => (
          <Fragment key={path}>
            {path === '/friends' && <div className="eyebrow">Connect</div>}
            <NavLink
              title={compact ? label : undefined}
              aria-label={label}
              key={path}
              to={path}
              onClick={() => {
                setDrawer(false)
                setDate(null)
              }}
              className={'nav-item' + (path === '/settings' ? ' bottom' : '')}
            >
              <Icon size={20} />
              <span>
                {label}
                {path === '/focus' && (focus.current || focus.other) && (
                  <span className="green">
                    {' '}
                    · {focus.current?.state === 'paused' ? 'Paused' : 'On'}
                  </span>
                )}
                {counts[path] > 0 && <b className="nav-count">{counts[path]}</b>}
                {!quiet && path === '/workspaces' && invitations.length > 0 && (
                  <b className="green"> · {invitations.length}</b>
                )}
              </span>
            </NavLink>
          </Fragment>
        ))}
        <button
          className="nav-item"
          aria-label="Sign out"
          title="Sign out"
          disabled={busy}
          onClick={logout}
        >
          <LogOut size={20} />
          <span>Sign out</span>
        </button>
        <NavLink
          className="account"
          to="/settings"
          title="Open profile"
          aria-label={
            compact
              ? [
                  user.avatar === 'initials' ? initialsOf(user) : '',
                  user.fullName,
                  '@' + user.username,
                  'Open profile',
                ]
                  .join(' ')
                  .trim()
              : undefined
          }
          onClick={() => setDrawer(false)}
        >
          <Avatar user={user} decorative={false} />
          <div>
            <b>{user.fullName}</b>
            <p>@{user.username}</p>
          </div>
          <ChevronsUpDown size={16} />
        </NavLink>
      </>
    )
  }
  const controls = (
    <>
      <button
        type="button"
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        className="desktop-only icon"
        onClick={() => setCollapsed(!collapsed)}
      >
        <PanelLeft size={20} />
      </button>
      <button
        className="phone-only icon mobile-menu"
        aria-label="Open navigation"
        onClick={() => setDrawer(true)}
      >
        <Menu size={22} />
        {(counts['/messages'] > 0 || counts['/friends'] > 0 || counts['/notifications'] > 0) && (
          <i aria-label="New updates" />
        )}
      </button>
      <span className="divider" />
      <button
        className="space-button inline"
        aria-label={'Switch workspace, ' + space.name}
        onClick={() => {
          setPicker(true)
          reload()
        }}
      >
        <b>{space.name}</b>
        <ChevronDown size={16} />
      </button>
      {!pathname.startsWith('/ai') && (
        <button
          type="button"
          aria-label="Ask FlowMind"
          className="inline ask-flow"
          aria-expanded={!!panel}
          onClick={() => setPanel(panel ? false : true)}
        >
          <Sparkles size={18} />
          <span>Ask FlowMind</span>
        </button>
      )}
    </>
  )
  return (
    <div className={'shell' + (collapsed ? ' compact' : '') + (panel ? ' with-assistant' : '')}>
      <aside>
        <nav>{navigation(collapsed)}</nav>
      </aside>
      {drawer && (
        <Dialog title="Navigation" close={() => setDrawer(false)}>
          <nav className="mobile-nav">{navigation()}</nav>
        </Dialog>
      )}
      <main className="content">
        {lost && navigator.onLine && (
          <div className="reconnecting" role="status">
            Reconnecting to live updates…
          </div>
        )}
        <Suspense
          fallback={
            <div className="waiting">
              <Busy />
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<Planner {...{ day, clock, setDate, controls }} />} />
            <Route path="/tasks" element={<Tasks {...{ day, clock, setDate, controls }} />} />
            <Route path="/projects" element={<Projects {...{ day, clock, controls }} />} />
            <Route path="/projects/:projectId" element={<Projects {...{ day, clock, controls }} />} />
            <Route path="/calendar" element={<Calendar {...{ day, clock, setDate, controls }} />} />
            <Route path="/notes" element={<Notes {...{ day, clock, controls }} />} />
            {user.platformAdmin && <Route path="/admin" element={<Admin controls={controls} />} />}
            <Route path="/goals" element={<Goals controls={controls} />} />
            <Route path="/focus" element={<Focus controls={controls} />} />
            <Route path="/analytics" element={<Analytics controls={controls} />} />
            <Route path="/ai/:chatId?" element={<Assistant controls={controls} />} />
            <Route path="/friends" element={<Friends controls={controls} />} />
            <Route path="/messages/:conversationId?" element={<Messages controls={controls} />} />
            <Route path="/notifications" element={<Notifications controls={controls} />} />
            <Route path="/workspaces" element={<Workspaces controls={controls} />} />
            <Route path="/settings" element={<Settings controls={controls} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
      {panel && (
        <section className="assistant-dock" aria-label="Assistant panel">
          <Suspense fallback={<Busy />}>
            <Assistant dock close={() => setPanel(false)} />
          </Suspense>
        </section>
      )}
      {picker && (
        <Dialog title="Switch workspace" close={() => setPicker(false)}>
          <div className="stack">
            {spaces.map((w) => (
              <button
                className="between pick"
                key={w.id}
                onClick={() => {
                  setPicker(false)
                  navigate('/')
                  switchTo(w.id)
                }}
              >
                <b>{w.name}</b>
                <small>{space.id === w.id ? 'Current' : w.role}</small>
              </button>
            ))}
            <button
              className="secondary"
              onClick={() => {
                setPicker(false)
                navigate('/workspaces')
              }}
            >
              Manage workspaces{invitations.length ? ' · ' + invitations.length + ' pending' : ''}
            </button>
          </div>
        </Dialog>
      )}
      <Reminders clock={clock} quiet={quiet} />
      <nav aria-label="Quick links" className="phone-tabs">
        {nav.slice(0, 5).map(([path, label, Icon]) => (
          <NavLink key={path} to={path} onClick={() => setDate(null)}>
            <Icon size={20} />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

function Reminders({ clock, quiet }) {
  const { activeTasks, events, user } = useSpace()
  const [dismissed, setDismissed] = useState([])
  const reminders = [...activeTasks, ...events].filter((item) => {
    if (item.reminder == null || item.completed_at) return false
    const time = Date.parse(item.due_at || item.starts_at)
    const key = item.id + time
    return (
      !dismissed.includes(key) &&
      clock.toMillis() >= time - item.reminder * 60000 &&
      clock.toMillis() < time + 60000
    )
  })
  const { social } = useSocial()
  if (quiet || social.preferences.reminders === false || !reminders.length) return null
  const item = reminders[0],
    time = item.due_at || item.starts_at
  return (
    <div role="status" className="reminder inline">
      <Bell size={17} />
      <span>
        {item.title} · {DateTime.fromISO(time, { zone: user.timezone }).toFormat('d LLL, h:mm a')}
      </span>
      <button
        className="icon"
        aria-label="Dismiss reminder"
        onClick={() => setDismissed((rows) => [...rows, item.id + Date.parse(time)])}
      >
        <X size={17} />
      </button>
    </div>
  )
}
