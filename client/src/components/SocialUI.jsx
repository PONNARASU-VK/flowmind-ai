import { DateTime } from 'luxon'
import { Search } from 'lucide-react'
import { Avatar, Alert, Dialog, Busy } from './UI'
import { useAction } from './Tools'
import { useSocial } from '../Social'

export function Photo({ person }) {
  return (
    <span className="chat-photo">
      <Avatar user={{ fullName: person.fullName || person.name, avatar: person.avatar }} />
      {person.online && <i aria-label="Online" />}
    </span>
  )
}

export function statusText(person) {
  if (person?.online) return 'Online'
  if (person?.lastSeen) return 'Last seen ' + DateTime.fromISO(person.lastSeen).toRelative()
  return person?.online === false ? 'Offline' : ''
}

export function Find({ label, value, set, limit = 100 }) {
  return (
    <label className="chat-search">
      <Search size={17} />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        maxLength={limit}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}

export function SocialState() {
  const { error, ready, reload } = useSocial()
  if (error)
    return (
      <div className="between">
        <Alert>{error}</Alert>
        <button className="secondary" onClick={reload}>
          Retry
        </button>
      </div>
    )
  return ready ? null : <Busy />
}

export function Confirm({ title, detail, action, close, label }) {
  const { busy, error, run } = useAction()
  return (
    <Dialog title={title} close={() => !busy && close()}>
      <div className="stack">
        <p className="muted">{detail}</p>
        <Alert>{error}</Alert>
        <div className="actions">
          <button className="secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await action()
                close()
              })
            }
          >
            {label}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function Block({ person, close, done }) {
  const { mutate } = useSocial()
  return (
    <Confirm
      title={'Block @' + person.username + '?'}
      detail="This ends your friendship and hides your direct chat and each other’s group messages. Shared workspace access stays the same."
      label="Block user"
      close={close}
      action={async () => {
        await mutate('/friends/' + person.id, 'POST', { action: 'block' })
        done?.()
      }}
    />
  )
}
