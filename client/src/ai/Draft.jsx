import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Pencil, ArrowUpRight } from 'lucide-react'
import { DateTime } from 'luxon'
import { useSpace } from '../Space'
import { Dialog, Alert, Field } from '../components/UI'
import { useAction, Select } from '../components/Tools'

export const kinds = {
  chat: 'Ask a question',
  tasks: 'Create tasks',
  project: 'Create a project',
  milestones: 'Add milestones',
  events: 'Create events',
  study: 'Schedule study sessions',
  note: 'Create a private note',
  assign: 'Suggest an assignee',
  priority: 'Change priority',
  deadline: 'Change a deadline',
  report: 'Productivity report',
}
export const existing = ['assign', 'priority', 'deadline', 'milestones']
const names = {
  title: 'Title',
  name: 'Project name',
  description: 'Description',
  body: 'Note',
  priority: 'Priority',
  dueAt: 'Due date and time',
  deadline: 'Project deadline',
  date: 'Milestone date',
  startsAt: 'Starts',
  endsAt: 'Ends',
  member: 'Assign to',
}
const types = {
  date: 'date',
  deadline: 'date',
  dueAt: 'datetime-local',
  startsAt: 'datetime-local',
  endsAt: 'datetime-local',
}
function editLabel(kind, n) {
  const unit = { tasks: 'task', study: 'study session', events: 'event', milestones: 'milestone' }[kind]
  if (unit) return (kind === 'milestones' ? 'Add ' : 'Create ') + n + ' ' + unit + (n !== 1 ? 's' : '')
  return {
    note: 'Create note',
    project: 'Create project',
    assign: 'Assign task',
    deadline: 'Update deadline',
    priority: 'Update priority',
    report: 'Save report',
  }[kind]
}

function EditItem({ row, save, close }) {
  const { members } = useSpace()
  const [data, setData] = useState(row)
  return (
    <Dialog title="Edit draft item" close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          save(data)
        }}
      >
        {Object.keys(names)
          .filter((k) => k in row)
          .map((k) => {
            const props = {
              value: data[k],
              required: k !== 'description',
              onChange: (e) => setData({ ...data, [k]: e.target.value }),
            }
            if (k === 'priority' || k === 'member')
              return (
                <Select
                  key={k}
                  label={names[k]}
                  {...props}
                  values={
                    k === 'priority'
                      ? { low: 'Low', medium: 'Medium', high: 'High' }
                      : Object.fromEntries(members.map((p) => [p.id, p.fullName + ' · @' + p.username]))
                  }
                />
              )
            if (['description', 'body'].includes(k))
              return (
                <label className="field" key={k}>
                  <span>{names[k]}</span>
                  <textarea {...props} rows={5} maxLength={k === 'body' ? 6000 : 1500} />
                </label>
              )
            return (
              <Field
                key={k}
                {...props}
                type={types[k] || 'text'}
                label={names[k]}
                maxLength={k === 'name' ? 100 : 180}
              />
            )
          })}
        <div className="actions">
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary">Apply edit</button>
        </div>
      </form>
    </Dialog>
  )
}

export default function Draft({ turn, updated }) {
  const { space, request, refresh, canEdit, members } = useSpace()
  const { draft, kind } = turn
  const [rows, setRows] = useState(draft.items)
  const [excluded, setExcluded] = useState([])
  const [editing, setEditing] = useState(null)
  const [confirm, setConfirm] = useState(false)
  const [version, setVersion] = useState(draft.version)
  const { busy, error, run } = useAction()
  const items = rows.filter((_, i) => !excluded.includes(i))
  const edited = JSON.stringify(items) !== JSON.stringify(draft.items)
  const pending = draft.state === 'pending'
  const enabled = pending && !draft.expired && canEdit
  const label = editLabel(kind, items.length)
  const target = draft.target?.title
  const post = (action, data = {}) =>
    request('/ai/proposals/' + draft.id, 'POST', { action, version, ...data })
  async function decide(action, confirmed = false) {
    setConfirm(false)
    let current = version
    if (edited && action !== 'reject') {
      const response = await post('edit', { items })
      current = response.version
      setVersion(current)
    }
    if (action !== 'edit') await post(action, { confirmed, version: current })
    if (action === 'approve') await refresh()
    await updated()
  }
  const status =
    draft.state === 'approved'
      ? 'Saved'
      : draft.state === 'rejected'
        ? 'Discarded'
        : draft.expired
          ? 'Expired'
          : 'Draft'
  function time(value) {
    return DateTime.fromISO(value, { zone: draft.zone }).toFormat(
      value.includes('T') ? 'd LLL yyyy, h:mm a' : 'd LLL yyyy'
    )
  }
  return (
    <section className="ai-draft" aria-label="Action proposal">
      <div className="between">
        <h3>{target || kinds[kind]}</h3>
        <span className="ai-state">{status}</span>
      </div>
      <p className="help">
        {target ? kinds[kind] + ' · ' : ''}
        {space.name} · {draft.zone}
      </p>
      {rows.map((row, i) => {
        const picked = !excluded.includes(i)
        const member = members.find((m) => m.id === row.member)
        const primary =
          row.title ||
          row.name ||
          (row.member
            ? member
              ? '@' + member.username
              : 'Member unavailable'
            : row.priority || time(row.dueAt))
        const detail = [
          row.title && row.dueAt && time(row.dueAt),
          row.startsAt && time(row.startsAt) + ' – ' + time(row.endsAt),
          row.date && time(row.date),
          row.deadline && time(row.deadline),
          row.title && row.priority,
        ].filter(Boolean)
        return (
          <div key={i} className={'ai-draft-row' + (picked ? '' : ' unchecked')}>
            {enabled && rows.length > 1 && (
              <input
                type="checkbox"
                aria-label={'Include ' + primary}
                checked={picked}
                disabled={busy}
                onChange={() =>
                  setExcluded(picked ? [...excluded, i] : excluded.filter((j) => j !== i))
                }
              />
            )}
            <div>
              <b>{primary}</b>
              {row.description && <p>{row.description}</p>}
              {row.body && <p>{row.body}</p>}
              {detail.length > 0 && <small>{detail.join(' · ')}</small>}
            </div>
            {enabled && kind !== 'report' && (
              <button
                className="icon"
                disabled={busy}
                aria-label={'Edit item ' + (i + 1)}
                onClick={() => setEditing(i)}
              >
                <Pencil size={16} />
              </button>
            )}
          </div>
        )
      })}
      <Alert>{error}</Alert>
      {pending ? (
        <>
          <p className="help">
            {draft.expired
              ? 'This draft expired. Regenerate it to start over.'
              : !canEdit
                ? 'Your role no longer allows changes.'
                : kind === 'note' || kind === 'report'
                  ? 'Only you can see this note.'
                  : space.kind !== 'personal'
                    ? 'Changes will be visible to workspace members.'
                    : 'Nothing has been changed yet.'}
          </p>
          <div className="between wrap ai-draft-controls">
            <button className="text-link" disabled={busy} onClick={() => run(() => decide('reject'))}>
              Discard
            </button>
            {enabled && edited && (
              <button
                className="secondary"
                disabled={!items.length || busy}
                onClick={() => run(() => decide('edit'))}
              >
                Save draft
              </button>
            )}
            {enabled && (
              <button
                className="primary"
                disabled={!items.length || busy}
                onClick={() =>
                  existing.includes(kind) ? setConfirm(true) : run(() => decide('approve'))
                }
              >
                <Check size={17} />
                {label}
              </button>
            )}
          </div>
        </>
      ) : (
        draft.result && (
          <div className="between wrap ai-result">
            <span>
              <Check size={17} /> Saved {draft.result.count}{' '}
              {draft.result.count === 1 ? 'change' : 'changes'} in {space.name}
            </span>
            <Link to={draft.result.link}>
              View result <ArrowUpRight size={15} />
            </Link>
          </div>
        )
      )}
      {editing !== null && (
        <EditItem
          row={rows[editing]}
          close={() => setEditing(null)}
          save={(data) => {
            setRows(rows.map((r, i) => (editing === i ? data : r)))
            setEditing(null)
          }}
        />
      )}
      {confirm && (
        <Dialog title={label + '?'} close={() => setConfirm(false)}>
          <div className="stack">
            <p>
              This changes “{target}” in {space.name}.{' '}
              {kind === 'assign'
                ? 'The selected member will be added to this task.'
                : 'Existing workspace data will be updated.'}
            </p>
            <div className="actions">
              <button className="secondary" onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button className="primary" onClick={() => run(() => decide('approve', true))}>
                Confirm change
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  )
}
