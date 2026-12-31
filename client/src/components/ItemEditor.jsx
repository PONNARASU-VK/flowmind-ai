import { useState } from 'react'
import { DateTime } from 'luxon'
import { Archive, ArchiveRestore, Plus, Trash2, X } from 'lucide-react'
import { useSpace } from '../Space'
import { Alert, Field, Busy, Dialog } from './UI'
import { Select, ProjectSelect, splitLabels, Thread, stages, useAction } from './Tools'

const reminders = {
  '': 'Off',
  0: 'At the time',
  5: '5 minutes before',
  15: '15 minutes before',
  60: '1 hour before',
  1440: '1 day before',
}
const repeats = { none: 'Does not repeat', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }
const format = "yyyy-MM-dd'T'HH:mm"

function Steps({ rows, set, type, disabled }) {
  const name = type === 'subtask' ? 'subtask' : 'checklist item'
  const edit = (i, changes) => set(rows.map((r, j) => (i === j ? { ...r, ...changes } : r)))
  return (
    <div className="small-stack">
      <b>{type === 'subtask' ? 'Subtasks' : 'Checklist'}</b>
      {rows.map(
        (row, i) =>
          row.type === type && (
            <div className="inline" key={i}>
              <input
                type="checkbox"
                aria-label={'Complete ' + name + ' ' + (i + 1)}
                checked={row.done}
                onChange={(e) => edit(i, { done: e.target.checked })}
              />
              <input
                className="input"
                placeholder={type === 'subtask' ? 'Subtask' : 'Checklist item'}
                required
                maxLength={180}
                aria-label={name + ' ' + (i + 1)}
                value={row.title}
                onChange={(e) => edit(i, { title: e.target.value })}
              />
              {!disabled && (
                <button
                  type="button"
                  aria-label={'Remove ' + name}
                  className="icon"
                  onClick={() => set(rows.filter((_, j) => i !== j))}
                >
                  <X size={16} />
                </button>
              )}
            </div>
          )
      )}
      {!disabled && (
        <button
          type="button"
          className="text-link inline"
          onClick={() => set([...rows, { title: '', done: false, type }])}
        >
          <Plus size={16} />
          Add {name}
        </button>
      )}
    </div>
  )
}

export default function ItemEditor({ item, day, clock, close, updated = () => {} }) {
  const { user, canEdit, members, change, notify, projects } = useSpace()
  const task = item.kind === 'task',
    editing = !!item.id
  const readOnly = !canEdit || projects.some((p) => p.id === item.project_id && p.archived)
  const [confirm, setConfirm] = useState(false)
  const [checklist, setChecklist] = useState(item.checklist || [])
  const [repeat, setRepeat] = useState(item.recurrence || 'none')
  const [requestId] = useState(() => crypto.randomUUID())
  const { error, busy, run, setError } = useAction()
  const zone = user.timezone
  const parse = (value) => DateTime.fromISO(value, { zone })
  const defaultTime =
    day === clock.toISODate()
      ? clock.hour === 23
        ? clock.endOf('day').startOf('minute')
        : clock.plus({ hours: 1 }).startOf('hour')
      : parse(day).set({ hour: 10 })
  const start = editing ? parse(task ? item.due_at : item.starts_at) : defaultTime
  const end = item.ends_at ? parse(item.ends_at) : start.plus({ hours: 1 })
  const path = (task ? '/tasks' : '/calendar') + (editing ? '/' + item.id : '')
  const heading = (confirm ? 'Delete ' : readOnly ? 'View ' : editing ? 'Edit ' : 'New ') + item.kind
  function toUTC(value) {
    const result = parse(value)
    if (!result.isValid || result.toFormat(format) !== value)
      throw Error('Choose a valid local time for your time zone.')
    return result.toUTC().toISO()
  }
  function submit(e) {
    e.preventDefault()
    if (readOnly) return
    const fields = new FormData(e.currentTarget)
    const form = Object.fromEntries(fields)
    const archive = e.nativeEvent.submitter?.value === 'archive'
    run(async () => {
      if (confirm) await change(path, 'DELETE', { version: item.version, series: !!form.series })
      else {
        const common = {
          title: form.title,
          version: item.version,
          reminder: form.reminder === '' ? null : Number(form.reminder),
        }
        const data = task
          ? {
              ...common,
              requestId: editing ? undefined : requestId,
              dueAt: toUTC(form.start),
              status: form.status,
              description: form.description,
              startsOn: form.startsOn || null,
              category: form.category,
              priority: form.priority,
              labels: splitLabels(form.labels),
              assignees: fields.getAll('assignee'),
              projectId: form.project || null,
              checklist,
              recurrence: repeat,
              archived: archive ? !item.archived : !!item.archived,
            }
          : {
              ...common,
              startsAt: toUTC(form.start),
              endsAt: toUTC(form.end),
              location: form.location,
              category: form.category,
              ...(!editing && { recurrence: repeat, count: Number(form.count || 1) }),
            }
        await change(path, editing ? 'PUT' : 'POST', data)
      }
      close()
      notify(
        (task ? 'Task' : 'Event') +
          (confirm
            ? ' deleted'
            : archive
              ? item.archived
                ? ' restored'
                : ' archived'
              : editing
                ? ' updated'
                : ' added')
      )
      updated(confirm || archive ? null : form.start.slice(0, 10))
    })
  }
  return (
    <Dialog title={heading} close={() => !busy && close()}>
      <form onSubmit={submit} className="stack item-form">
        <fieldset className="stack reset-field" disabled={confirm || readOnly} hidden={confirm}>
          {item.fromNote && (
            <p className="help">
              Review the title before saving. Everyone in this workspace can read the task. The note
              stays unchanged.
            </p>
          )}
          <Field
            label="Title"
            name="title"
            autoFocus
            placeholder={task ? 'What needs to get done?' : 'What’s scheduled?'}
            defaultValue={item.title}
            maxLength={180}
            required
          />
          {task && (
            <div className="pair">
              <ProjectSelect value={item.project_id} />
              <Select
                label="Status"
                name="status"
                defaultValue={item.status || 'todo'}
                values={stages}
              />
            </div>
          )}
          <div className="pair">
            <Field
              label={task ? 'Due date and time' : 'Starts'}
              type="datetime-local"
              name="start"
              defaultValue={start.toFormat(format)}
              required
            />
            {task ? (
              <Select
                name="priority"
                label="Priority"
                defaultValue={item.priority || 'medium'}
                values={{ low: 'Low', medium: 'Medium', high: 'High' }}
              />
            ) : (
              <Field
                label="Ends"
                type="datetime-local"
                name="end"
                defaultValue={end.toFormat(format)}
                required
              />
            )}
          </div>
          {!task && (
            <div className="pair">
              <Field
                label="Location (optional)"
                name="location"
                defaultValue={item.location}
                maxLength={120}
              />
              <Select
                label="Type"
                name="category"
                defaultValue={item.category || 'event'}
                values={{ event: 'Event', study: 'Study session' }}
              />
            </div>
          )}
          {task && (
            <fieldset className="reset-field">
              <legend>Assign to</legend>
              <div className="inline wrap">
                {members.map((m) => (
                  <label className="inline option" key={m.id}>
                    <input
                      type="checkbox"
                      name="assignee"
                      value={m.id}
                      defaultChecked={item.assignees?.includes(m.id)}
                    />{' '}
                    {m.username}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <details
            open={
              !task ||
              !!item.description ||
              !!checklist.length ||
              item.reminder != null ||
              repeat !== 'none'
            }
          >
            <summary>{task ? 'Details, checklists and reminders' : 'Repeat and reminders'}</summary>
            <div className="stack">
              {task && (
                <>
                  <label className="field">
                    <span>Description</span>
                    <textarea
                      rows={3}
                      name="description"
                      maxLength={3000}
                      defaultValue={item.description}
                    />
                  </label>
                  <div className="pair">
                    <Field
                      type="date"
                      name="startsOn"
                      label="Start date"
                      defaultValue={item.starts_on || ''}
                    />
                    <Field
                      label="Category"
                      name="category"
                      maxLength={50}
                      defaultValue={item.category}
                    />
                  </div>
                  <Field
                    name="labels"
                    label="Labels"
                    placeholder="Design, Study"
                    defaultValue={item.labels?.join(', ')}
                  />
                  {['subtask', 'check'].map((type) => (
                    <Steps
                      key={type}
                      rows={checklist}
                      set={setChecklist}
                      type={type}
                      disabled={readOnly}
                    />
                  ))}
                </>
              )}
              <div className="pair">
                <Select
                  label="Reminder"
                  name="reminder"
                  defaultValue={item.reminder ?? ''}
                  values={reminders}
                />
                {(task || !editing) && (
                  <Select
                    label="Repeat"
                    values={repeats}
                    value={repeat}
                    onChange={(e) => setRepeat(e.target.value)}
                  />
                )}
              </div>
              {!task && repeat !== 'none' && (
                <Field
                  label="Occurrences"
                  type="number"
                  min="2"
                  max="52"
                  required
                  name="count"
                  defaultValue="4"
                />
              )}
              {task && repeat !== 'none' && (
                <small>Completing a task schedules its next occurrence once.</small>
              )}
              {item.series_id && <small>Changes apply to this occurrence only.</small>}
              <small>Reminders appear while this workspace is open.</small>
            </div>
          </details>
          <p className="help">Times are shown in {zone}.</p>
        </fieldset>
        {confirm && (
          <>
            <p>Delete “{item.title}”? This cannot be undone.</p>
            {item.series_id && (
              <label className="inline">
                <input type="checkbox" name="series" />
                Delete the entire series
              </label>
            )}
          </>
        )}
        <Alert>{error}</Alert>
        {!readOnly && (
          <div className="actions wrap">
            {editing && !confirm && (
              <>
                <button
                  type="button"
                  className="icon"
                  aria-label={'Delete ' + item.kind}
                  onClick={() => {
                    setConfirm(true)
                    setError('')
                  }}
                >
                  <Trash2 size={20} />
                </button>
              </>
            )}
            <button
              type="button"
              className="muted"
              onClick={() => (confirm ? setConfirm(false) : close())}
            >
              Cancel
            </button>
            <button className={confirm ? 'secondary' : 'primary'} disabled={busy}>
              {busy ? (
                <Busy />
              ) : confirm ? (
                'Confirm deletion'
              ) : editing ? (
                'Save changes'
              ) : (
                'Create ' + item.kind
              )}
            </button>
            {task && editing && !confirm && (
              <button
                className="inline muted archive-task"
                type="submit"
                value="archive"
                disabled={busy}
              >
                {item.archived ? <ArchiveRestore size={17} /> : <Archive size={17} />}
                {item.archived ? 'Restore' : 'Archive'}
              </button>
            )}
          </div>
        )}
      </form>
      {task && editing && !confirm && (
        <details>
          <summary>Comments and history</summary>
          <Thread path={path} readOnly={readOnly || item.archived} />
        </details>
      )}
    </Dialog>
  )
}
