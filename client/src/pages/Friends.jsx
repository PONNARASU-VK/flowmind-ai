import Report from '../components/Report'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  MessageCircle,
  Ellipsis,
  UserRoundPlus,
  UsersRound,
  ArrowDownWideNarrow,
  Check,
} from 'lucide-react'
import { api } from '../api'
import { useSpace } from '../Space'
import { useSocial } from '../Social'
import { Photo, statusText, Find, Block, SocialState, Confirm } from '../components/SocialUI'
import { PageTitle, Tabs, Empty, Header, useAction } from '../components/Tools'
import { Alert, Dialog } from '../components/UI'

const labels = {
  'All friends': 'No friends here yet',
  Requests: 'No incoming requests',
  Sent: 'No pending requests',
  Blocked: 'No blocked users',
}
export default function Friends({ controls }) {
  const { social, ready, mutate } = useSocial()
  const { friends, sent, received, blocked } = social
  const { notify, user } = useSpace()
  const { error, run, busy, setError } = useAction()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const tab = Object.hasOwn(labels, params.get('tab')) ? params.get('tab') : 'All friends'
  const [filter, setFilter] = useState('')
  const [online, setOnline] = useState(true)
  const [modal, setModal] = useState()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState()
  const close = () => {
    setModal(null)
    setError('')
  }
  const rows = { 'All friends': friends, Requests: received, Sent: sent, Blocked: blocked }[tab].filter(
    (p) =>
      (p.username + ' ' + p.fullName).toLowerCase().includes(filter.toLowerCase().replace(/^@/, ''))
  )
  if (online) rows.sort((a, b) => Number(!!b.online) - Number(!!a.online))
  function add() {
    setError('')
    setQuery('')
    setResults()
    setModal({ type: 'search' })
  }
  async function change(person, action) {
    await mutate('/friends/' + person.id, 'POST', { action })
    if (action === 'request') {
      setResults((old) => old?.filter((p) => p.id !== person.id))
      notify('Request sent to @' + person.username)
    }
  }
  function row(p, type) {
    const button = (label, action, primary = false) => (
      <button
        disabled={busy}
        className={primary ? 'primary' : 'secondary'}
        onClick={() => run(() => change(p, action))}
      >
        {action === 'accept' && <Check size={16} />}
        {label}
      </button>
    )
    return (
      <div className="contact" key={p.id}>
        <Photo person={p} />
        <div className="contact-name">
          <b>{p.fullName}</b>
          <small>@{p.username}</small>
        </div>
        {type === 'All friends' && <small className="presence">{statusText(p)}</small>}
        <div className="contact-controls">
          {type === 'All friends' && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const { id } = await mutate('/messages/direct', 'POST', { peer: p.id })
                  navigate('/messages/' + id)
                })
              }
            >
              <MessageCircle size={16} />
              Message
            </button>
          )}
          {type === 'Requests' && (
            <>
              {button('Decline', 'decline')}
              {button('Accept', 'accept', true)}
            </>
          )}
          {type === 'Sent' && button('Cancel request', 'cancel')}
          {type === 'Blocked' && button('Unblock', 'unblock')}
          {type === 'search' && button('Send request', 'request', true)}
          {type === 'Blocked' && (
            <button className="secondary" onClick={() => setModal({ type: 'report', person: p })}>
              Report
            </button>
          )}
          {type !== 'Blocked' && (
            <button
              className="icon"
              aria-label={'Options for @' + p.username}
              onClick={() =>
                setModal({
                  type: 'options',
                  person: p,
                  reportable: type !== 'search',
                  friend: type === 'All friends',
                })
              }
            >
              <Ellipsis size={20} />
            </button>
          )}
        </div>
      </div>
    )
  }
  const person = modal?.person
  return (
    <>
      <Header
        {...{ controls, filter, setFilter }}
        placeholder="Filter by name"
        label="friend"
        add={add}
      />
      <div className="canvas social-page">
        <PageTitle
          title="Friends"
          subtitle={
            friends.length +
            ' friend' +
            (friends.length === 1 ? '' : 's') +
            ' · ' +
            friends.filter((p) => p.online).length +
            ' online'
          }
        >
          <button className="primary" onClick={add}>
            <UserRoundPlus size={18} />
            Add friend
          </button>
        </PageTitle>
        <Tabs
          value={tab}
          set={(value) => {
            setFilter('')
            setParams({ tab: value })
          }}
          options={[
            'All friends',
            ['Requests', 'Requests', received.length || null],
            ['Sent', 'Sent', sent.length || null],
            'Blocked',
          ]}
        />
        <SocialState />
        {!modal && <Alert>{error}</Alert>}
        {tab === 'All friends' && (
          <>
            <div className="between social-tools">
              <span className="help">
                Your username is <b>@{user.username}</b>
              </span>
              <button className="secondary" aria-pressed={online} onClick={() => setOnline(!online)}>
                <ArrowDownWideNarrow size={16} />
                {online ? 'Online first' : 'Name A–Z'}
              </button>
            </div>
            {received.length > 0 && !filter && (
              <div className="pending-box">{received.slice(0, 2).map((p) => row(p, 'Requests'))}</div>
            )}
          </>
        )}
        {rows.map((p) => row(p, tab))}
        {ready && !rows.length && (
          <Empty
            icon={UsersRound}
            title={filter ? 'No matching people' : labels[tab]}
            detail={
              !filter && tab === 'All friends'
                ? 'Find a friend by username to start a conversation.'
                : ''
            }
            action={!filter && tab === 'All friends' ? add : null}
            label="Find friends"
          />
        )}
        <p className="help privacy-note">
          Username search is {user.discoverable ? 'on' : 'off'} for your account.{' '}
          <Link to="/settings?tab=privacy">Manage visibility</Link>
        </p>
      </div>
      {modal?.type === 'search' && (
        <Dialog title="Add friend" close={close}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              run(async () => {
                const data = await api(
                  '/friends/search?q=' + encodeURIComponent(query.trim().replace(/^@/, ''))
                )
                setResults(data.people)
              })
            }}
          >
            <p className="muted">
              Search by the first two or more letters of a username. Only people who allow discovery
              appear here.
            </p>
            <div className="inline">
              <Find
                label="Find by username"
                value={query}
                set={(v) => {
                  setQuery(v)
                  setResults()
                }}
                limit={25}
              />
              <button className="primary" disabled={busy || query.trim().length < 2}>
                Search
              </button>
            </div>
            <Alert>{error}</Alert>
          </form>
          {results?.length === 0 && (
            <p className="help privacy-note">
              No other matches. Check the username or ask your friend to enable discovery in Settings.
            </p>
          )}
          {results?.map((p) => row(p, 'search'))}
        </Dialog>
      )}
      {modal?.type === 'options' && (
        <Dialog title={'@' + person.username} close={close}>
          <div className="stack">
            {modal.reportable && (
              <button className="secondary" onClick={() => setModal({ type: 'report', person })}>
                Report account
              </button>
            )}
            {modal.friend && (
              <button className="secondary" onClick={() => setModal({ type: 'remove', person })}>
                Remove friend
              </button>
            )}
            <button className="secondary" onClick={() => setModal({ type: 'block', person })}>
              Block
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === 'report' && <Report person={person} close={close} />}
      {modal?.type === 'block' && <Block person={person} close={close} />}
      {modal?.type === 'remove' && (
        <Confirm
          title={'Remove @' + person.username + '?'}
          close={close}
          detail="Your direct chat will be hidden until you become friends again."
          label="Remove friend"
          action={() => change(person, 'remove')}
        />
      )}
    </>
  )
}
