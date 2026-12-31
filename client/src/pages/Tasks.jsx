import { useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  Plus,
  Check,
  ClipboardCheck,
  SlidersHorizontal,
  GripVertical,
  LayoutList,
  Columns3,
} from 'lucide-react'
import { useSpace } from '../Space'
import ItemEditor from '../components/ItemEditor'
import { Alert } from '../components/UI'
import {
  Header,
  PageTitle,
  Empty,
  Tabs,
  stages,
  local,
  named,
  People,
  useAction,
} from '../components/Tools'

function Tick({ row, move, disabled }) {
  return (
    <button
      className="check-btn"
      role="checkbox"
      aria-label={row.title}
      aria-checked={!!row.completed_at}
      disabled={disabled}
      onClick={() => move(row, row.completed_at ? 'todo' : 'done')}
    >
      <span>{row.completed_at && <Check size={15} />}</span>
    </button>
  )
}
export function TaskView({ rows, board, edit, add, locked = false, clock }) {
  const { canEdit, members, projects, user, change } = useSpace()
  const { busy, error, run } = useAction()
  const [drag, setDrag] = useState(null)
  const [over, setOver] = useState(null)
  const disabled = locked || busy || !canEdit
  function move(row, status, beforeId) {
    if (disabled || row.archived || beforeId === row.id) return
    run(() => change('/tasks/' + row.id + '/move', 'PATCH', { version: row.version, status, beforeId }))
  }
  function date(row) {
    const due = local(row.due_at, user.timezone)
    return (
      <time dateTime={row.due_at} className="due">
        {!row.completed_at && due < clock ? <strong>Overdue · </strong> : null}
        {due.hasSame(clock, 'day') ? due.toFormat('h:mm a') : due.toFormat('d LLL, h:mm a')}
      </time>
    )
  }
  const assignees = (row) => members.filter((m) => row.assignees.includes(m.id))
  const stepCount = (row) =>
    row.checklist.length > 0 && (
      <small>
        {row.checklist.filter((c) => c.done).length}/{row.checklist.length} steps
      </small>
    )
  function drop(e, key) {
    e.preventDefault()
    if (!drag) return
    const before = [...e.currentTarget.querySelectorAll('[data-card]')].find((node) => {
      const rect = node.getBoundingClientRect()
      return (
        e.clientY < rect.top + rect.height / 2 &&
        node.dataset.card !== drag.id &&
        node.dataset.group === (drag.project_id || '')
      )
    })
    move(drag, key, before?.dataset.card)
    setDrag(null)
    setOver(null)
  }
  if (board)
    return (
      <>
        <Alert>{error}</Alert>
        <div className="board">
          {Object.entries(stages).map(([key, label]) => {
            const cards = rows.filter((r) => r.status === key)
            return (
              <section
                className={'lane' + (over === key ? ' over' : '')}
                key={key}
                aria-label={label}
                onDragOver={(e) => {
                  if (drag) {
                    e.preventDefault()
                    setOver(key)
                  }
                }}
                onDrop={(e) => drop(e, key)}
              >
                <div className="between">
                  <h4>
                    {label}
                    <span>{cards.length}</span>
                  </h4>
                  {add && (
                    <button
                      className="icon"
                      aria-label={'Add task in ' + label}
                      onClick={() => add(key)}
                    >
                      <Plus size={18} />
                    </button>
                  )}
                </div>
                {cards.map((row) => {
                  const peers = cards.filter((t) => t.project_id === row.project_id)
                  const index = peers.indexOf(row)
                  return (
                    <article
                      key={row.id}
                      data-card={row.id}
                      data-group={row.project_id || ''}
                      className={'task-card' + (drag?.id === row.id ? ' dragging' : '')}
                      draggable={!disabled}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', row.id)
                        e.dataTransfer.effectAllowed = 'move'
                        setDrag(row)
                      }}
                      onDragEnd={() => {
                        setDrag(null)
                        setOver(null)
                      }}
                    >
                      <div className="between">
                        <div className="inline">
                          <Tick row={row} move={move} disabled={disabled} />
                          <small>{row.priority} priority</small>
                        </div>
                        {!disabled && <GripVertical size={16} />}
                      </div>
                      <button
                        className={'task-open' + (row.completed_at ? ' completed' : '')}
                        onClick={() => edit(row)}
                      >
                        {row.title}
                      </button>
                      {row.labels.length > 0 && <small>{row.labels.join(' · ')}</small>}
                      {stepCount(row)}
                      <div className="between">
                        {date(row)}
                        <People members={assignees(row)} />
                      </div>
                      {!disabled && (
                        <div className="card-actions">
                          <select
                            aria-label={'Move ' + row.title}
                            value={key}
                            onChange={(e) => move(row, e.target.value)}
                          >
                            {Object.entries(stages).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </select>
                          <button
                            className="icon"
                            aria-label={'Move up ' + row.title}
                            disabled={index === 0}
                            onClick={() => move(row, key, peers[index - 1].id)}
                          >
                            <ArrowUp size={15} />
                          </button>
                          <button
                            className="icon"
                            aria-label={'Move down ' + row.title}
                            disabled={index === peers.length - 1}
                            onClick={() => move(row, key, peers[index + 2]?.id)}
                          >
                            <ArrowDown size={15} />
                          </button>
                        </div>
                      )}
                    </article>
                  )
                })}
                {add && (
                  <button className="inline muted lane-add" onClick={() => add(key)}>
                    <Plus size={16} />
                    Add task
                  </button>
                )}
                {!cards.length && !add && <small>No tasks</small>}
              </section>
            )
          })}
        </div>
      </>
    )
  return (
    <>
      <Alert>{error}</Alert>
      {!rows.length ? (
        <Empty icon={ClipboardCheck} title="No tasks in this view" />
      ) : (
        <div className="task-table">
          <div className="list-grid table-header">
            <span>Task</span>
            <span>Project</span>
            <span>Priority</span>
            <span>Status</span>
            <span>Due</span>
          </div>
          {rows.map((row) => (
            <div className="list-grid table-row" key={row.id}>
              <div className="inline">
                <Tick row={row} move={move} disabled={disabled || row.archived} />
                <button className="task-open" onClick={() => edit(row)}>
                  <span className={row.completed_at ? 'completed' : ''}>{row.title}</span>
                  {stepCount(row)}
                  {row.labels.length > 0 && <small>{row.labels.join(' · ')}</small>}
                </button>
                <People members={assignees(row)} />
              </div>
              <span>{named(projects, row.project_id) || '—'}</span>
              <span className="cap">{row.priority}</span>
              <span>{row.archived ? 'Archived' : stages[row.status]}</span>
              {date(row)}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
export function matchesTask(t, filter) {
  return [t.title, t.description, t.category, ...t.labels, ...t.checklist.map((c) => c.title)]
    .join(' ')
    .toLowerCase()
    .includes(filter.trim().toLowerCase())
}
export function DayPicker({ date, setDate, unit = 'day', zone }) {
  const shift = (n) => setDate(date.plus({ [unit + 's']: n }).toISODate())
  return (
    <div className="day-controls">
      <button className="icon" aria-label={'Previous ' + unit} onClick={() => shift(-1)}>
        <ChevronLeft size={20} />
      </button>
      <input
        type="date"
        aria-label="Selected date"
        min="0001-01-01"
        max="9999-12-31"
        value={date.toISODate()}
        onChange={(e) => {
          if (e.target.value && e.target.validity.valid) setDate(e.target.value)
        }}
      />
      <button className="icon" aria-label={'Next ' + unit} onClick={() => shift(1)}>
        <ChevronRight size={20} />
      </button>
      <button className="text-link" onClick={() => setDate(null)}>
        Today
      </button>
      <span className="help">{zone}</span>
    </div>
  )
}
export default function Tasks({ day, clock, setDate, controls }) {
  const { user, tasks, activeProjects, members, canEdit } = useSpace()
  const [filter, setFilter] = useState('')
  const [tab, setTab] = useState(day === clock.toISODate() ? 'All tasks' : 'Day')
  const [edit, setEdit] = useState(null)
  const [board, setBoard] = useState(false)
  const [show, setShow] = useState(false)
  const [priority, setPriority] = useState(''),
    [project, setProject] = useState(''),
    [person, setPerson] = useState(''),
    [stage, setStage] = useState('')
  const [sort, setSort] = useState('due')
  const active = tasks.filter((t) => !t.project_id || activeProjects.some((p) => p.id === t.project_id))
  const groups = {
    'All tasks': active.filter((t) => !t.archived),
    Day: active.filter((t) => !t.archived && local(t.due_at, user.timezone).toISODate() === day),
    Upcoming: active.filter((t) => !t.archived && !t.completed_at && Date.parse(t.due_at) > clock),
    Completed: active.filter((t) => !t.archived && t.completed_at),
    Archived: active.filter((t) => t.archived),
  }
  const filtered = groups[tab].filter(
    (t) =>
      matchesTask(t, filter) &&
      (!priority || t.priority === priority) &&
      (!stage || stage === t.status) &&
      (!project || t.project_id === project) &&
      (!person || t.assignees.includes(person))
  )
  const rank = { low: 2, medium: 1, high: 0 }
  const isBoard = board && tab !== 'Archived'
  if (!isBoard)
    filtered.sort((a, b) =>
      sort === 'title'
        ? a.title.localeCompare(b.title)
        : sort === 'priority'
          ? rank[a.priority] - rank[b.priority]
          : Date.parse(a.due_at) - Date.parse(b.due_at)
    )
  const add = canEdit
    ? (status = 'todo') =>
        setEdit({
          status,
          project_id: project || null,
          priority: priority || 'medium',
          assignees: person ? [person] : [],
        })
    : null
  const newTask = add ? () => add() : null
  return (
    <>
      <Header
        {...{ controls, filter, setFilter }}
        placeholder="Search tasks and labels"
        label="task"
        add={newTask}
      />
      <div className="canvas">
        <PageTitle
          title="My tasks"
          subtitle={
            groups['All tasks'].length -
            groups.Completed.length +
            ' open · ' +
            groups.Completed.length +
            ' completed'
          }
          add={newTask}
          label="task"
        />
        <Tabs
          value={tab}
          set={setTab}
          options={Object.entries(groups).map(([name, list]) => [
            name,
            name === 'Day' && day === clock.toISODate() ? 'Today' : name,
            list.length,
          ])}
        />
        <div className="toolbar between wrap">
          <div className="inline wrap">
            <button className="secondary" aria-expanded={show} onClick={() => setShow(!show)}>
              <SlidersHorizontal size={16} />
              Filter
              {[priority, project, person, stage].filter(Boolean).length
                ? ' · ' + [priority, project, person, stage].filter(Boolean).length
                : ''}
            </button>
            {!isBoard && (
              <select aria-label="Sort tasks" value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="due">Due date</option>
                <option value="priority">Priority</option>
                <option value="title">Title</option>
              </select>
            )}
          </div>
          {tab !== 'Archived' && (
            <div className="inline switch-view">
              <button
                className="icon"
                aria-label="List"
                aria-pressed={!board}
                onClick={() => setBoard(false)}
              >
                <LayoutList size={18} />
              </button>
              <button
                className="icon"
                aria-label="Board"
                aria-pressed={board}
                onClick={() => {
                  setTab('All tasks')
                  setBoard(true)
                }}
              >
                <Columns3 size={18} />
              </button>
            </div>
          )}
        </div>
        {show && (
          <div className="inline wrap toolbar">
            <select
              aria-label="Filter project"
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">All projects</option>
              {activeProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            >
              <option value="">All priorities</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
            <select aria-label="Assignee" value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">Everyone</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.fullName}
                </option>
              ))}
            </select>
            <select aria-label="Filter status" value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="">All statuses</option>
              {Object.entries(stages).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <button
              className="text-link"
              onClick={() => {
                setProject('')
                setPerson('')
                setPriority('')
                setStage('')
              }}
            >
              Clear filters
            </button>
          </div>
        )}
        <DayPicker
          date={local(day, user.timezone)}
          setDate={(value) => {
            setDate(value)
            setTab('Day')
          }}
          zone={user.timezone}
        />
        <TaskView rows={filtered} board={isBoard} edit={setEdit} add={add} clock={clock} />
      </div>
      {edit && (
        <ItemEditor
          item={{ ...edit, kind: 'task' }}
          day={day}
          clock={clock}
          close={() => setEdit(null)}
          updated={(target) => {
            if (target && target !== day) {
              setDate(target)
              setTab('Day')
            }
            setFilter('')
          }}
        />
      )}
    </>
  )
}
