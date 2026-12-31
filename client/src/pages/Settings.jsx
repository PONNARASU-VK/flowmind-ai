import { Privacy } from '../ai/Privacy'
import { useSearchParams, useNavigate } from 'react-router-dom'
import { useState, useEffect, useContext } from 'react'
import { LockKeyhole, UserRound, Database, Eye, Monitor, Download, AtSign } from 'lucide-react'
import { Session } from '../main'
import { api } from '../api'
import { Alert, Field, Password, Busy, Dialog, Avatar, initialsOf } from '../components/UI'

const sections = [
  ['Profile', UserRound],
  ['Security', LockKeyhole],
  ['Visibility', Eye],
  ['Your data', Database],
  ['AI privacy', LockKeyhole],
]
const zones = Array.from(new Set(['Asia/Kolkata', 'UTC', ...Intl.supportedValuesOf('timeZone')])).sort()
const settingsOf = ({
  fullName,
  username,
  timezone,
  avatar,
  discoverable,
  showPresence,
  showProfile,
  showLastSeen,
}) => ({
  fullName,
  username,
  timezone,
  avatar,
  discoverable,
  showPresence,
  showProfile,
  showLastSeen,
})

function Profile({ privacy }) {
  const { user, setUser, notify } = useContext(Session)
  const [draft, setDraft] = useState(() => settingsOf(user))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const change = (key, value) => setDraft({ ...draft, [key]: value })
  async function save(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await api('/users/me', 'PATCH', draft)
      setUser(result.user)
      setDraft(settingsOf(result.user))
      notify('Changes saved')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="stack" onSubmit={save}>
      {privacy ? (
        <>
          <h3>Profile visibility</h3>
          <p className="muted">
            Your email address stays private. These preferences apply to other FlowMind AI users.
          </p>
          {[
            ['discoverable', 'Let people find me by username'],
            [
              'showProfile',
              'Show my name and avatar to people outside my friends list in social features',
            ],
            ['showPresence', 'Show my online status to friends'],
            ['showLastSeen', 'Show friends when I was last online'],
          ].map(([key, label]) => (
            <label className="between setting-row" key={key}>
              {label}
              <input
                type="checkbox"
                checked={draft[key]}
                onChange={(e) => change(key, e.target.checked)}
              />
            </label>
          ))}
        </>
      ) : (
        <>
          <h3>Profile</h3>
          <div className="inline">
            <Avatar user={user} />
            <p className="profile-email">
              {user.email}
              <small>Verified email</small>
            </p>
          </div>
          <fieldset className="avatars">
            <legend>Choose an avatar</legend>
            {['initials', 'orbit', 'wave', 'loop'].map((choice) => (
              <button
                type="button"
                key={choice}
                aria-pressed={choice === draft.avatar}
                aria-label={(choice === 'initials' ? initialsOf(user) + ' ' : '') + choice + ' avatar'}
                onClick={() => change('avatar', choice)}
              >
                <Avatar user={user} choice={choice} />
              </button>
            ))}
          </fieldset>
          <div className="pair">
            <Field
              icon={UserRound}
              label="Full name"
              autoComplete="name"
              value={draft.fullName}
              onChange={(e) => change('fullName', e.target.value)}
              required
              maxLength={70}
            />
            <Field
              icon={AtSign}
              label="Username"
              autoComplete="username"
              value={draft.username}
              onChange={(e) => change('username', e.target.value)}
              required
              pattern="[a-zA-Z0-9_]{3,24}"
              maxLength={24}
            />
          </div>
          <label className="field">
            <span>Time zone</span>
            <select value={draft.timezone} onChange={(e) => change('timezone', e.target.value)}>
              {zones.map((zone) => (
                <option key={zone}>{zone}</option>
              ))}
            </select>
          </label>
        </>
      )}
      <Alert>{error}</Alert>
      <div className="actions">
        <button type="submit" disabled={busy} className="primary">
          {busy ? <Busy /> : 'Save changes'}
        </button>
      </div>
    </form>
  )
}
function AccountAction({ remove, close }) {
  const { user, refresh, notify } = useContext(Session)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const data = Object.fromEntries(new FormData(e.currentTarget))
      if (!remove && data.password !== data.confirm) throw Error('The passwords do not match.')
      await api(remove ? '/users/me' : '/users/me/password', remove ? 'DELETE' : 'POST', data)
      await refresh(true)
      navigate('/login', { replace: true })
      notify(remove ? 'Account deleted' : 'Password updated. Sign in again.')
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }
  return (
    <Dialog title={remove ? 'Delete account?' : 'Change password'} close={() => !busy && close()}>
      <form onSubmit={submit} className="stack">
        <p className="muted">
          {remove
            ? 'This permanently deletes your account, personal workspace and all messages and notes you authored, including shared notes.'
            : 'Changing your password signs you out on every device.'}
        </p>
        <Password current label="Current password" name="current" />
        {remove ? (
          <Field
            label={'Type ' + user.username + ' to confirm'}
            required
            name="confirmation"
            autoComplete="off"
          />
        ) : (
          <>
            <Password label="New password" />
            <Password label="Confirm new password" name="confirm" />
            <p className="help">Use 12 or more characters.</p>
          </>
        )}
        <Alert>{error}</Alert>
        <div className="actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button disabled={busy} className={remove ? 'secondary' : 'primary'}>
            {busy ? <Busy /> : remove ? 'Delete permanently' : 'Change password'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
function Security({ open }) {
  const [sessions, setSessions] = useState(null)
  const [error, setError] = useState('')
  const { notify } = useContext(Session)
  async function load() {
    try {
      setSessions((await api('/users/me/sessions')).sessions)
    } catch (err) {
      setError(err.message)
    }
  }
  useEffect(() => {
    load()
  }, [])
  async function signOutOthers() {
    try {
      await api('/users/me/sessions', 'DELETE')
      await load()
      notify('Other devices signed out')
    } catch (err) {
      setError(err.message)
    }
  }
  return (
    <div className="stack">
      <div className="between">
        <h3>Password</h3>
        <button className="secondary" onClick={open}>
          Change password
        </button>
      </div>
      <h3>Active sessions</h3>
      <Alert>{error}</Alert>
      {!sessions && !error && <Busy />}
      {sessions?.map(({ device, current, created }, i) => (
        <div key={created + i} className="inline setting-row">
          <Monitor size={23} />
          <div>
            <b>
              {current ? 'This browser' : device?.match(/Firefox|Edg|Chrome|Safari/)?.[0] || 'Browser'}
            </b>
            <small>Signed in {new Date(Number(created)).toLocaleString()}</small>
          </div>
        </div>
      ))}
      {sessions?.length > 1 && (
        <button className="secondary" onClick={signOutOthers}>
          Sign out other devices
        </button>
      )}
    </div>
  )
}
export default function Settings({ controls }) {
  const [params] = useSearchParams()
  const [tab, setTab] = useState(
    params.get('tab') === 'privacy' ? 2 : params.get('tab') === 'ai' ? 4 : 0
  )
  const [action, setAction] = useState(null)
  return (
    <>
      <header className="bar">{controls}</header>
      <div className="canvas">
        <h1>Settings</h1>
        <div className="settings">
          <nav aria-label="Settings categories">
            {sections.map(([title, Icon], i) => (
              <button
                key={title}
                className={'nav-item' + (tab === i ? ' active' : '')}
                aria-current={tab === i ? 'page' : undefined}
                onClick={() => setTab(i)}
              >
                <Icon size={19} />
                {title}
              </button>
            ))}
          </nav>
          <div className="settings-body">
            {(tab === 0 || tab === 2) && <Profile key={tab} privacy={tab === 2} />}
            {tab === 1 && <Security open={() => setAction('password')} />}
            {tab === 4 && <Privacy />}
            {tab === 3 && (
              <div className="stack">
                <h3>Export your data</h3>
                <p className="muted">
                  Download your profile, personal plan, AI history, messages, notes and comments you
                  authored in current workspaces as JSON.
                </p>
                <a download className="secondary" href="/api/users/me/export">
                  <Download size={18} />
                  Download my data
                </a>
                <h3>Delete account</h3>
                <p className="muted">
                  Transfer or delete shared workspaces you own first. Deletion also removes your notes,
                  including shared ones.
                </p>
                <button className="secondary" onClick={() => setAction('delete')}>
                  Delete account
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      {action && <AccountAction remove={action === 'delete'} close={() => setAction(null)} />}
    </>
  )
}
