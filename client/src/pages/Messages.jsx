import { useState } from 'react'
import { Link, useParams, useNavigate } from 'react-router-dom'
import { SquarePen, BellOff, MessageCircle } from 'lucide-react'
import { useSpace } from '../Space'
import { useSocial } from '../Social'
import { Empty, local, useAction } from '../components/Tools'
import { Alert } from '../components/UI'
import { Find, Photo, SocialState } from '../components/SocialUI'
import { StartChat } from '../components/ChatDialogs'
import Conversation from '../components/Conversation'

export default function Messages({ controls }) {
  const { conversationId } = useParams()
  const { social, connected, mutate, ready } = useSocial()
  const { user } = useSpace()
  const [filter, setFilter] = useState('')
  const [modal, setModal] = useState(false)
  const { error, run, busy } = useAction()
  const navigate = useNavigate()
  const chat = social.conversations.find((row) => row.id === conversationId)
  const list = social.conversations.filter((row) =>
    (row.name + ' ' + (row.preview || '')).toLowerCase().includes(filter.toLowerCase())
  )
  function respond(invite, accept) {
    run(async () => {
      const { id } = await mutate('/groups/invitations/' + invite.id, 'POST', { accept })
      if (id) navigate('/messages/' + id)
    })
  }
  const start = () => setModal(true)
  return (
    <>
      <header className="bar">
        {controls}
        {!connected && (
          <small className="live-state" role="status">
            Reconnecting…
          </small>
        )}
      </header>
      <div className={'inbox' + (conversationId ? ' has-chat' : '')}>
        <section className="chat-list">
          <div className="between">
            <h1>Messages</h1>
            <button className="icon compose" aria-label="New message" onClick={start}>
              <SquarePen size={19} />
            </button>
          </div>
          <Find value={filter} set={setFilter} label="Search conversations" />
          <div className="inbox-scroll">
            <SocialState />
            <Alert>{error}</Alert>
            {social.invites.map((invite) => (
              <div className="pending-box group-invite" key={invite.id}>
                <div className="contact">
                  <Photo person={invite} />
                  <div className="contact-name">
                    <b>{invite.name}</b>
                    <small>Invited by @{invite.username}</small>
                  </div>
                </div>
                <div className="contact-controls">
                  <button className="secondary" disabled={busy} onClick={() => respond(invite, false)}>
                    Decline
                  </button>
                  <button className="primary" disabled={busy} onClick={() => respond(invite, true)}>
                    Join group
                  </button>
                </div>
              </div>
            ))}
            {list.map((c) => {
              const time = local(c.updatedAt, user.timezone)
              const peer = social.friends.find((p) => p.id === c.peer)
              return (
                <Link
                  key={c.id}
                  to={'/messages/' + c.id}
                  className="chat-link"
                  aria-current={c.id === conversationId ? 'page' : undefined}
                >
                  <Photo person={peer || c} />
                  <div className="contact-name">
                    <div className="between">
                      <b>{c.name}</b>
                      <time>
                        {time.toFormat(
                          time.hasSame(local(new Date().toISOString(), user.timezone), 'day')
                            ? 'HH:mm'
                            : 'd LLL'
                        )}
                      </time>
                    </div>
                    <div className="between">
                      <small>
                        {c.deleted
                          ? 'Message deleted'
                          : c.system
                            ? 'Group activity'
                            : c.preview || 'Start a conversation'}
                      </small>
                      {c.muted && <BellOff size={13} />}
                      {c.unread > 0 && <strong className="nav-count">{c.unread}</strong>}
                    </div>
                  </div>
                </Link>
              )
            })}
            {ready && !list.length && !social.invites.length && (
              <p className="help">
                {filter ? 'No matching conversations.' : 'Your conversations will appear here.'}
              </p>
            )}
          </div>
        </section>
        {chat ? (
          <Conversation key={chat.id} chat={chat} />
        ) : (
          <div className="chat-placeholder">
            {ready && (
              <Empty
                icon={MessageCircle}
                title={conversationId ? 'Conversation unavailable' : 'Your messages'}
                detail={
                  conversationId
                    ? 'This conversation may have been removed or access has changed.'
                    : 'Choose a conversation or start a new one.'
                }
                action={conversationId ? () => navigate('/messages') : start}
                label={conversationId ? 'Back to messages' : 'Start a conversation'}
              />
            )}
          </div>
        )}
      </div>
      {modal && <StartChat close={() => setModal(false)} />}
    </>
  )
}
