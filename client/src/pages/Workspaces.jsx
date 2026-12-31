import { useState } from 'react'
import { UserPlus, UsersRound, Mail, Check, LogOut, Settings2, Trash2, X } from 'lucide-react'
import { useSpace } from '../Space'
import { Alert, Busy, Dialog, Field, Avatar } from '../components/UI'
import { Select, Header, PageTitle, Empty, useAction } from '../components/Tools'
import Wire from '../components/Wire'

const kinds = { student: 'Student', team: 'Team', project: 'Project', organization: 'Organization' }
const roles = { member: 'Member', viewer: 'Viewer', admin: 'Administrator' }
function Manage({ action, target, close }) {
  const { space, user, change, notify } = useSpace()
  const { busy, run, error } = useAction()
  const create = action === 'New workspace',
    edit = action === 'Edit workspace',
    invite = action === 'Invite people'
  const transfer = action === 'Transfer ownership',
    remove = action === 'Remove member',
    leave = action === 'Leave workspace'
  const deletion = action === 'Delete workspace'
  const role = action === 'Change role'
  const needsName = deletion || transfer
  function submit(e) {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.currentTarget))
    run(async () => {
      if (create) await change('/workspaces', 'POST', data)
      else if (edit) await change('/space', 'PATCH', data)
      else if (invite)
        await change('/space/invitations', 'POST', {
          ...data,
          username: data.username.trim().replace(/^@/, ''),
        })
      else if (deletion) await change('/space', 'DELETE', data)
      else if (remove || leave)
        await change('/space/members/' + (leave ? user.id : target.id), 'DELETE', {})
      else if (role || transfer)
        await change(
          '/space/members/' + target.id,
          'PATCH',
          transfer ? { ...data, role: 'owner' } : data
        )
      else if (action === 'Cancel invitation')
        await change('/space/invitations/' + target.id, 'DELETE', {})
      close()
      notify(
        create
          ? 'Workspace created'
          : invite
            ? 'Invitation sent'
            : deletion
              ? 'Workspace deleted'
              : leave
                ? 'Workspace left'
                : 'Workspace updated'
      )
    })
  }
  return (
    <Dialog title={action} close={close}>
      <form className="stack" onSubmit={submit}>
        {(create || edit) && (
          <>
            <Field
              name="name"
              label="Workspace name"
              placeholder="MCA Studio"
              defaultValue={edit ? space.name : ''}
              maxLength={72}
              required
              autoFocus
            />
            <Select
              label="Workspace type"
              name="kind"
              values={kinds}
              defaultValue={edit ? space.kind : 'student'}
            />
          </>
        )}
        {invite && (
          <>
            <Field
              label="Username"
              name="username"
              placeholder="@username"
              required
              autoFocus
              maxLength={25}
            />
            <small>
              Use the exact username of a verified account. Invitations appear in Workspaces and expire
              in 7 days.
            </small>
          </>
        )}
        {role && <p>Change access for @{target.username}.</p>}
        {(invite || role) && (
          <Select
            label="Role"
            name="role"
            values={space.role === 'owner' ? roles : { member: 'Member', viewer: 'Viewer' }}
            defaultValue={target?.role || 'member'}
          />
        )}
        {transfer && <p>@{target.username} will own this workspace. You’ll become an administrator.</p>}
        {deletion && (
          <p>
            Deleting this workspace permanently removes its projects, tasks, events and notes, along
            with every member’s goals, habits and focus history.
          </p>
        )}
        {needsName && (
          <Field
            label={'Type “' + space.name + '” to confirm'}
            name="confirmation"
            required
            autoFocus
          />
        )}
        {remove && (
          <p>
            Remove @{target.username} from {space.name}? This also permanently deletes their goals,
            habits and focus history in this workspace.
          </p>
        )}
        {leave && (
          <p>
            Leave {space.name}? You’ll lose access to this workspace and its private notes. Your goals,
            habits and focus history here will be permanently deleted. Export your data in Settings
            first if you want a copy.
          </p>
        )}
        {action === 'Cancel invitation' && <p>Withdraw the invitation to @{target.username}?</p>}
        <Alert>{error}</Alert>
        <div className="actions">
          <button className="muted" type="button" onClick={close}>
            Cancel
          </button>
          <button
            disabled={busy}
            className={create || edit || invite || role ? 'primary' : 'secondary'}
          >
            {busy ? (
              <Busy />
            ) : create ? (
              'Create workspace'
            ) : invite ? (
              'Send invitation'
            ) : edit || role ? (
              'Save changes'
            ) : (
              action
            )}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export default function Workspaces({ controls }) {
  const {
    spaces,
    invitations,
    space,
    canManage,
    user,
    members,
    outgoing,
    switchTo,
    change,
    refresh,
    notify,
  } = useSpace()
  const [filter, setFilter] = useState('')
  const [modal, show] = useState()
  const { busy, error, run } = useAction()
  const owner = space.role === 'owner'
  const showForm = (action, target) => show({ action, target })
  const add = () => showForm('New workspace')
  const rows = spaces.filter((w) => w.name.toLowerCase().includes(filter.toLowerCase()))
  const respond = (item, accept) =>
    run(async () => {
      await change('/invitations/' + item.id, 'POST', { accept })
      notify(accept ? 'Workspace joined' : 'Invitation declined')
    })
  return (
    <>
      <Header
        {...{ controls, filter, setFilter, add }}
        label="workspace"
        placeholder="Search workspaces"
      />
      <div className="canvas">
        <PageTitle
          title="Workspaces"
          subtitle="Switch workspaces or manage your team."
          add={add}
          label="workspace"
        />
        <Alert>{error}</Alert>
        {invitations.map((i) => (
          <section className="invite-line between wrap" key={i.id}>
            <div className="inline">
              <Mail size={22} />
              <div>
                <b>{i.name}</b>
                <small>
                  {i.sender} invited you as {roles[i.role].toLowerCase()}.
                </small>
              </div>
            </div>
            <div className="inline">
              <button className="muted" disabled={busy} onClick={() => respond(i, false)}>
                Decline
              </button>
              <button className="primary" disabled={busy} onClick={() => respond(i, true)}>
                <Check size={17} />
                Accept invite
              </button>
            </div>
          </section>
        ))}
        <div className="between section-title">
          <h3>Your workspaces</h3>
          <button className="text-link" onClick={() => refresh()}>
            Refresh
          </button>
        </div>
        {!rows.length && <Empty icon={UsersRound} title="No matching workspaces" />}
        {rows.map((w, i) => (
          <div className="space-line between" key={w.id}>
            <div className="inline">
              <Wire index={i} />
              <div>
                <b>{w.name}</b>
                <small>
                  {w.kind === 'personal'
                    ? 'Personal · Only you'
                    : kinds[w.kind] + ' · ' + w.people + (w.people === 1 ? ' member' : ' members')}
                </small>
              </div>
            </div>
            <div className="inline">
              <small>{roles[w.role] || 'Owner'}</small>
              {space.id === w.id ? (
                <span className="green inline">
                  <Check size={16} /> Current
                </span>
              ) : (
                <button className="secondary" onClick={() => switchTo(w.id)}>
                  Switch
                </button>
              )}
            </div>
          </div>
        ))}
        <section className="panel member-panel">
          <div className="between wrap">
            <h3>{space.name} members</h3>
            {canManage && (
              <div className="inline">
                <button
                  className="icon"
                  aria-label="Edit workspace"
                  onClick={() => showForm('Edit workspace')}
                >
                  <Settings2 size={19} />
                </button>
                <button className="secondary" onClick={() => showForm('Invite people')}>
                  <UserPlus size={18} />
                  Invite people
                </button>
              </div>
            )}
          </div>
          {members.map((m) => (
            <div key={m.id} className="between wrap member-line">
              <div className="inline">
                <Avatar user={m} />
                <div>
                  <b>
                    {m.fullName}
                    {user.id === m.id ? ' (you)' : ''}
                  </b>
                  <small>@{m.username}</small>
                </div>
              </div>
              <div className="inline wrap">
                <small>{roles[m.role] || 'Owner'}</small>
                {owner && user.id !== m.id && (
                  <>
                    <button className="text-link" onClick={() => showForm('Change role', m)}>
                      Change role
                    </button>
                    <button className="muted" onClick={() => showForm('Transfer ownership', m)}>
                      Transfer ownership
                    </button>
                  </>
                )}
                {canManage &&
                  m.id !== user.id &&
                  m.role !== 'owner' &&
                  (owner || m.role !== 'admin') && (
                    <button
                      className="icon"
                      aria-label={'Remove ' + m.username}
                      onClick={() => showForm('Remove member', m)}
                    >
                      <X size={17} />
                    </button>
                  )}
              </div>
            </div>
          ))}
          {outgoing.map((i) => (
            <div key={i.id} className="member-line between wrap">
              <div>
                @{i.username}
                <small>Invited · {roles[i.role]}</small>
              </div>
              {(owner || i.role !== 'admin') && (
                <button className="muted" onClick={() => showForm('Cancel invitation', i)}>
                  Cancel invitation
                </button>
              )}
            </div>
          ))}
        </section>
        {space.kind !== 'personal' && (
          <button
            className="muted inline space-action"
            onClick={() => showForm(owner ? 'Delete workspace' : 'Leave workspace')}
          >
            {owner ? <Trash2 size={16} /> : <LogOut size={16} />}
            {owner ? 'Delete workspace' : 'Leave workspace'}
          </button>
        )}
      </div>
      {modal && <Manage {...modal} close={() => show(null)} />}
    </>
  )
}
