import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { DateTime } from 'luxon'
import {
  CalendarDays,
  Timer,
  Sparkles,
  CalendarPlus,
  Check,
  Plus,
  ArrowUpRight,
  ClipboardCheck,
  CalendarClock,
} from 'lucide-react'
import { useSocial } from '../Social'
import { Photo } from '../components/SocialUI'
import { useSpace } from '../Space'
import { Meter, duration } from '../components/Progress'
import { Header } from '../components/Tools'
import ItemEditor from '../components/ItemEditor'
import { Alert, Busy } from '../components/UI'

function TaskList({ canEdit, rows, edit, toggle, pending, format, showDay = false }) {
  return rows.map((row) => (
    <div key={row.id} className="task-row">
      <button
        className="check-btn"
        role="checkbox"
        aria-checked={!!row.completed_at}
        aria-label={row.title}
        disabled={!canEdit || pending === row.id}
        onClick={() => toggle(row)}
      >
        <span>
          {pending === row.id ? (
            <Busy />
          ) : row.completed_at ? (
            <Check size={15} strokeWidth={3} />
          ) : null}
        </span>
      </button>
      <button type="button" className="task-name" onClick={() => edit({ ...row, kind: 'task' })}>
        <span className={row.completed_at ? 'completed' : ''}>{row.title}</span>
        <time dateTime={row.due_at}>{format(row.due_at, showDay ? 'd LLL, h:mm a' : 'h:mm a')}</time>
      </button>
    </div>
  ))
}
function Schedule({ rows, edit, clock, format }) {
  return (
    <div className="timeline">
      {rows.map((row) => {
        const active =
          Date.parse(row.starts_at) <= clock.toMillis() && Date.parse(row.ends_at) > clock.toMillis()
        const duration = Math.round((Date.parse(row.ends_at) - Date.parse(row.starts_at)) / 60000)
        return (
          <button
            type="button"
            className={'event' + (active ? ' now' : '')}
            key={row.id}
            onClick={() => edit({ ...row, kind: 'event' })}
          >
            <time dateTime={row.starts_at}>
              {format(row.starts_at, 'h:mm')}
              <small>{format(row.starts_at, 'a')}</small>
            </time>
            <span className="point" />
            <span className="event-content">
              <b>{row.title}</b>
              <small>
                {row.location && row.location + ' · '}
                {duration} min
              </small>
            </span>
            {active && <span className="green">Now</span>}
          </button>
        )
      })}
    </div>
  )
}
export default function Planner({ day, clock, setDate, controls }) {
  const { user, activeTasks, activeProjects, activity, events, canEdit, change, space } = useSpace()
  const { goals, focus } = useSpace()
  const { social } = useSocial()
  const navigate = useNavigate()
  const [edit, setEdit] = useState(null)
  const [filter, setFilter] = useState('')
  const [pending, setPending] = useState(null)
  const [error, setError] = useState('')
  const date = clock.startOf('day')
  const tomorrow = date.plus({ days: 1 })
  const format = (value, pattern) => DateTime.fromISO(value, { zone: user.timezone }).toFormat(pattern)
  const ordered = [...activeTasks].sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))
  const data = {
    tasks: ordered.filter((t) => Date.parse(t.due_at) >= date && Date.parse(t.due_at) < tomorrow),
    events: events.filter((e) => Date.parse(e.starts_at) < tomorrow && Date.parse(e.ends_at) > date),
    backlog: ordered.filter((t) => !t.completed_at && Date.parse(t.due_at) < date),
    upcoming: ordered.filter((t) => !t.completed_at && Date.parse(t.due_at) >= tomorrow).slice(0, 5),
  }
  async function toggle(row) {
    if (pending) return
    setPending(row.id)
    setError('')
    try {
      await change('/tasks/' + row.id + '/move', 'PATCH', {
        version: row.version,
        status: row.completed_at ? 'todo' : 'done',
      })
    } catch (e) {
      setError(e.message)
    } finally {
      setPending(null)
    }
  }
  const count = data.tasks.filter((t) => t.completed_at).length
  const left = data.tasks.length - count
  const matches = (row) =>
    [row.title, row.location].join(' ').toLowerCase().includes(filter.trim().toLowerCase())
  const recent = social.conversations
    .filter((c) => c.latestId && matches({ title: c.name }))
    .slice(0, 4)
  const projects = activeProjects
    .filter((p) => p.status === 'active' && matches({ title: p.name }))
    .slice(0, 4)
  const updates = activity.filter(
    (a) => (space.kind !== 'personal' || a.project_id) && matches({ title: a.message })
  )
  const taskRows = data.tasks.filter(matches)
  const upcoming = data.upcoming.filter(matches)
  const eventRows = data.events.filter(matches)
  const backlog = data.backlog.filter(matches)
  const greeting = clock.hour < 12 ? 'morning' : clock.hour < 18 ? 'afternoon' : 'evening'
  const active = data.events.find((row) => Date.parse(row.ends_at) > clock.toMillis())
  const summary = left
    ? 'You have ' + left + (left === 1 ? ' task' : ' tasks') + ' left'
    : count
      ? 'All tasks completed'
      : 'No tasks due today'
  function empty(kind) {
    const event = kind === 'event'
    const Icon = event ? CalendarClock : ClipboardCheck
    return (
      <div className="empty">
        <Icon size={32} />
        <h4>{filter ? 'No matches' : event ? 'No events scheduled' : 'No tasks for this day'}</h4>
        {filter ? (
          <button className="text-link" onClick={() => setFilter('')}>
            Clear search
          </button>
        ) : (
          canEdit && (
            <button className="text-link inline" onClick={() => setEdit({ kind })}>
              <Plus size={17} />
              Add {event ? 'an event' : 'a task'}
            </button>
          )
        )}
      </div>
    )
  }
  const itemProps = { canEdit, edit: setEdit, toggle, pending, format }
  const tasks = (
    <section className="tasks panel">
      <div className="between">
        <h3>Today’s tasks</h3>
        <Link to="/tasks" className="inline" onClick={() => setDate(null)}>
          View all <ArrowUpRight size={17} />
        </Link>
      </div>
      {data.tasks.length > 0 && (
        <div className="progress-row">
          <progress aria-label="Tasks complete" value={count} max={data.tasks.length || 1} />
          <span>
            {count} of {data.tasks.length} done
          </span>
        </div>
      )}
      {taskRows.length ? <TaskList {...itemProps} rows={taskRows} /> : empty('task')}
    </section>
  )
  const schedule = (
    <section className="schedule">
      <div className="between">
        <h3>Schedule</h3>
        <Link className="inline" to="/calendar" onClick={() => setDate(null)}>
          Calendar <ArrowUpRight size={17} />
        </Link>
      </div>
      {eventRows.length ? (
        <Schedule rows={eventRows} edit={setEdit} clock={clock} format={format} />
      ) : (
        empty('event')
      )}
    </section>
  )
  return (
    <>
      <Header
        controls={controls}
        filter={filter}
        setFilter={setFilter}
        placeholder="Search dashboard"
        add={canEdit ? () => setEdit({ kind: 'task' }) : null}
        label="task"
      />
      <div className="canvas">
        <Alert>{error}</Alert>
        <div className="hero">
          <img src="/ribbon.svg" className="ribbon" alt="" />
          <div className="inline muted wrap">
            <CalendarDays size={17} />
            {date.toFormat('cccc, d LLLL')}
            <Link
              className="ai-brief inline"
              to="/ai"
              state={{ workspace: space.id, intent: { day: true } }}
            >
              <Sparkles size={15} />
              Daily briefing
            </Link>
          </div>
          <h1>
            Good {greeting}, {user.fullName.split(/\s/)[0]}.
          </h1>
          <p>
            {summary}
            {active && ' · ' + active.title + ' at ' + format(active.starts_at, 'h:mm a')}.
          </p>
          {canEdit && (
            <div className="inline wrap">
              <button className="primary" onClick={() => setEdit({ kind: 'task' })}>
                <Plus size={17} />
                New task
              </button>
              <button className="secondary" onClick={() => setEdit({ kind: 'event' })}>
                <CalendarPlus size={17} />
                New event
              </button>
              <Link className="secondary" to="/focus">
                <Timer size={17} />
                {focus.current || focus.other ? 'Return to timer' : 'Start focus'}
              </Link>
            </div>
          )}
        </div>
        <div className="dashboard-grid">
          {tasks}
          {schedule}
        </div>
        {upcoming.length > 0 && (
          <section className="backlog">
            <h3>Upcoming deadlines</h3>
            <TaskList {...itemProps} rows={upcoming} showDay />
          </section>
        )}
        {backlog.length > 0 && (
          <section className="backlog">
            <h3>Overdue</h3>
            <TaskList {...itemProps} rows={backlog} showDay />
          </section>
        )}
        <section className="pm-home">
          <div>
            <div className="between">
              <h3>My goals</h3>
              <Link to="/goals" className="inline">
                Goals & habits <ArrowUpRight size={16} />
              </Link>
            </div>
            {goals.length ? (
              goals
                .slice(0, 3)
                .map((g) => (
                  <Meter
                    key={g.id}
                    title={g.title}
                    done={g.progress}
                    total={g.target}
                    detail={Math.round((g.progress / g.target) * 100) + '%'}
                  />
                ))
            ) : (
              <p className="subline">Add a goal to track your progress here.</p>
            )}
          </div>
          <div>
            <div className="between">
              <h3>Today</h3>
              <Link to="/analytics" className="inline">
                View analytics <ArrowUpRight size={16} />
              </Link>
            </div>
            <div className="pm-home-stats">
              <Link to="/focus">
                <strong>{duration(focus.elapsed)}</strong>
                <span>Time focused</span>
              </Link>
              <Link to="/tasks">
                <strong>
                  {
                    activeTasks.filter(
                      (t) =>
                        t.completed_at &&
                        Date.parse(t.completed_at) >= date &&
                        Date.parse(t.completed_at) < tomorrow
                    ).length
                  }
                </strong>
                <span>Tasks completed</span>
              </Link>
            </div>
          </div>
        </section>
        <div className="dashboard-grid home-feed">
          {projects.length > 0 && (
            <section className="backlog">
              <h3>Active projects</h3>
              {projects.map((p) => {
                const rows = activeTasks.filter((t) => t.project_id === p.id)
                return (
                  <Link className="chat-link" key={p.id} to={'/projects/' + p.id}>
                    <div className="contact-name">
                      <b>{p.name}</b>
                      <small>
                        {rows.filter((t) => t.completed_at).length} of {rows.length} tasks complete
                      </small>
                    </div>
                    <ArrowUpRight size={17} />
                  </Link>
                )
              })}
            </section>
          )}
          {recent.length > 0 && (
            <section className="backlog">
              <h3>Recent messages</h3>
              {recent.map((c) => (
                <Link className="chat-link" key={c.id} to={'/messages/' + c.id}>
                  <Photo person={c} />
                  <div className="contact-name">
                    <b>{c.name}</b>
                    <small>{format(c.updatedAt, 'd LLL, h:mm a')}</small>
                  </div>
                  {c.unread > 0 && <strong className="nav-count">{c.unread}</strong>}
                </Link>
              ))}
            </section>
          )}
        </div>
        {updates.length > 0 && (
          <section className="backlog">
            <h3>{space.kind === 'personal' ? 'Recent activity' : 'Team updates'}</h3>
            {updates.map((a) => (
              <Link
                className="chat-link"
                key={a.id}
                to={a.project_id ? '/projects/' + a.project_id : '/tasks'}
              >
                <div className="contact-name">
                  <b>{a.message}</b>
                  <small>
                    {a.username ? '@' + a.username : 'Deleted account'} ·{' '}
                    {format(a.created_at, 'd LLL, h:mm a')}
                  </small>
                </div>
                <ArrowUpRight size={17} />
              </Link>
            ))}
          </section>
        )}
      </div>
      {edit && (
        <ItemEditor
          item={edit}
          day={day}
          clock={clock}
          close={() => setEdit(null)}
          updated={async (target) => {
            setFilter('')
            if (target && target !== day) {
              setDate(target)
              navigate(edit.kind === 'task' ? '/tasks' : '/calendar')
            }
          }}
        />
      )}
    </>
  )
}
