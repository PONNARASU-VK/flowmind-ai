import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { BellOff, Bell, UsersRound } from 'lucide-react'
import { useSocial } from '../Social'
import { useSpace } from '../Space'
import { useAction } from './Tools'
import { Photo, Confirm, Find, Block } from './SocialUI'
import { Avatar, Field, Dialog, Alert } from './UI'

function GroupFields({ chat }) {
  const [name, setName] = useState(chat?.name || '')
  const [avatar, setAvatar] = useState(chat?.avatar || 'initials')
  return (
    <>
      <Field
        label="Group name"
        name="name"
        maxLength={80}
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <fieldset className="avatars">
        <legend>Group avatar</legend>
        {['initials', 'orbit', 'wave', 'loop'].map((icon) => (
          <button
            type="button"
            key={icon}
            aria-pressed={avatar === icon}
            aria-label={icon + ' avatar'}
            onClick={() => setAvatar(icon)}
          >
            <Avatar user={{ fullName: name.trim() || 'Group', avatar: icon }} />
          </button>
        ))}
      </fieldset>
      <input type="hidden" name="avatar" value={avatar} />
    </>
  )
}

export function StartChat({ close, chat, history, update }) {
  const { social, mutate } = useSocial()
  const { busy, run, error } = useAction()
  const [filter, setFilter] = useState('')
  const [group, setGroup] = useState(!!chat)
  const [selected, setSelected] = useState([])
  const navigate = useNavigate()
  const available = social.friends.filter(
    (person) =>
      !history?.members.some((p) => p.id === person.id) &&
      !history?.invitations.some((i) => i.recipient === person.id)
  )
  const friends = available.filter((p) =>
    (p.fullName + ' ' + p.username).toLowerCase().includes(filter.toLowerCase())
  )
  function open(id) {
    close()
    navigate('/messages/' + id)
  }
  function submit(e) {
    e.preventDefault()
    if (!group || !selected.length) return
    const data = Object.fromEntries(new FormData(e.currentTarget))
    run(async () => {
      if (chat) {
        await mutate('/groups/' + chat.id + '/invitations', 'POST', { people: selected })
        await update()
        close()
      } else open((await mutate('/groups', 'POST', { ...data, people: selected })).id)
    })
  }
  return (
    <Dialog title={chat ? 'Invite friends' : group ? 'New group' : 'New message'} close={close}>
      <form className="stack" onSubmit={submit}>
        {!group && available.length > 0 && (
          <button className="secondary" type="button" onClick={() => setGroup(true)}>
            <UsersRound size={18} />
            New group
          </button>
        )}
        {group && !chat && <GroupFields />}
        {group && (
          <p className="help">
            Choose up to 30 friends. Invites expire after seven days. Members see messages from the time
            they join.
          </p>
        )}
        {available.length === 0 ? (
          <p className="muted">
            No friends available. <Link to="/friends">Find friends</Link>
          </p>
        ) : (
          <>
            <Find label="Find a friend" value={filter} set={setFilter} />
            <div className="chat-choices">
              {friends.map((p) => {
                const summary = (
                  <>
                    <Photo person={p} />
                    <span className="contact-name">
                      <b>{p.fullName}</b>
                      <small>@{p.username}</small>
                    </span>
                  </>
                )
                return group ? (
                  <label className="contact" key={p.id}>
                    {summary}
                    <input
                      type="checkbox"
                      aria-label={'Invite @' + p.username}
                      checked={selected.includes(p.id)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id)
                        )
                      }
                    />
                  </label>
                ) : (
                  <button
                    key={p.id}
                    type="button"
                    className="contact"
                    disabled={busy}
                    onClick={() =>
                      run(async () =>
                        open((await mutate('/messages/direct', 'POST', { peer: p.id })).id)
                      )
                    }
                  >
                    {summary}
                  </button>
                )
              })}
              {!friends.length && <p className="help">No matching friends</p>}
            </div>
          </>
        )}
        <Alert>{error}</Alert>
        {group && (
          <button className="primary" disabled={busy || !selected.length || selected.length > 30}>
            {chat ? 'Send invitations' : 'Create group'}
          </button>
        )}
      </form>
    </Dialog>
  )
}

export function ChatDetails({ chat, history, update, close, peer }) {
  const { user } = useSpace()
  const { mutate } = useSocial()
  const { error, busy, run } = useAction()
  const [view, setView] = useState()
  const navigate = useNavigate()
  const group = '/groups/' + chat.id
  const back = () => setView()
  const inbox = () => navigate('/messages', { replace: true })
  async function change(path, method, data) {
    await mutate(path, method, data)
    await update()
  }
  function membership(p, action, label) {
    setView({
      label,
      title: label + (action === 'leave' ? '?' : ' · @' + p.username + '?'),
      detail:
        action === 'leave'
          ? 'You’ll need an invitation to rejoin. If you’re the last member, this group and its messages will be deleted.'
          : action === 'remove'
            ? 'This member will lose access to the conversation.'
            : 'Administrators can edit the group, invite friends and manage members.',
      action: async () => {
        await mutate(group + '/members/' + p.id, 'POST', { action })
        if (action === 'leave') inbox()
        else await update()
      },
    })
  }
  if (view === 'block') return <Block person={peer} close={back} done={inbox} />
  if (view === 'invite') return <StartChat {...{ chat, history, update }} close={back} />
  if (view) return <Confirm {...view} close={back} />
  return (
    <Dialog title={chat.group ? 'Group details' : 'Conversation details'} close={close}>
      <div className="stack">
        {chat.admin && chat.group ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              const data = Object.fromEntries(new FormData(e.currentTarget))
              run(async () => {
                await change(group, 'PATCH', data)
                close()
              })
            }}
          >
            <GroupFields chat={chat} />
            <button className="secondary" disabled={busy}>
              Save group
            </button>
          </form>
        ) : (
          <div className="contact">
            <Photo person={peer || chat} />
            <div className="contact-name">
              <b>{chat.name}</b>
              {peer && <small>@{peer.username}</small>}
            </div>
          </div>
        )}
        <Alert>{error}</Alert>
        <button
          className="secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await mutate('/messages/' + chat.id + '/mute', 'PATCH', { muted: !chat.muted })
              close()
            })
          }
        >
          {chat.muted ? <Bell size={17} /> : <BellOff size={17} />}
          {chat.muted ? 'Unmute conversation' : 'Mute conversation'}
        </button>
        {!chat.group && peer && (
          <button className="secondary" onClick={() => setView('block')}>
            Block
          </button>
        )}
        {chat.group && (
          <>
            <div className="between">
              <h4>Members · {history.members.length}</h4>
              {chat.admin && (
                <button className="text-link" onClick={() => setView('invite')}>
                  Invite friends
                </button>
              )}
            </div>
            <div>
              {history.members.map((p) => (
                <div className="contact" key={p.id}>
                  <Photo person={p} />
                  <div className="contact-name">
                    <b>@{p.username}</b>
                    <small>
                      {p.admin ? 'Admin' : 'Member'}
                      {p.id === user.id ? ' · You' : ''}
                    </small>
                  </div>
                  {chat.admin && p.id !== user.id && (
                    <div className="contact-controls">
                      <button
                        className="secondary"
                        onClick={() =>
                          membership(
                            p,
                            p.admin ? 'demote' : 'promote',
                            p.admin ? 'Revoke admin' : 'Make admin'
                          )
                        }
                      >
                        {p.admin ? 'Revoke admin' : 'Make admin'}
                      </button>
                      <button
                        className="secondary"
                        onClick={() => membership(p, 'remove', 'Remove member')}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {history.invitations.length > 0 && (
              <div>
                <h4>Pending invitations</h4>
                {history.invitations.map((i) => (
                  <div className="contact" key={i.id}>
                    <span className="contact-name">@{i.username}</span>
                    <button
                      className="text-link"
                      disabled={busy}
                      onClick={() => run(() => change(group + '/invitations/' + i.id, 'DELETE'))}
                    >
                      Cancel invite
                    </button>
                  </div>
                ))}
              </div>
            )}
            <button className="secondary" onClick={() => membership(user, 'leave', 'Leave group')}>
              Leave group
            </button>
          </>
        )}
      </div>
    </Dialog>
  )
}
