import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarClock, Flag, Clock3, BookOpen, SquareCheckBig, Bell } from 'lucide-react'
import { useSpace } from '../Space'
import { Header, PageTitle, Empty, Tabs, local } from '../components/Tools'
import { DayPicker } from './Tasks'
import ItemEditor from '../components/ItemEditor'

export default function Calendar({ controls, day, clock, setDate }) {
  const { user, events, activeProjects, activeTasks, canEdit } = useSpace()
  const [mode, setMode] = useState('Month')
  const [filter, setFilter] = useState('')
  const [edit, setEdit] = useState()
  const zone = user.timezone
  const selected = local(day, zone),
    today = clock.toISODate()
  const unit = mode.toLowerCase()
  const first = mode === 'Month' ? selected.startOf('month').startOf('week') : selected.startOf(unit)
  const last = selected.endOf(unit).endOf('week')
  const days = Array.from(
    {
      length:
        mode === 'Month'
          ? Math.round(last.startOf('day').diff(first, 'days').days) + 1
          : mode === 'Week'
            ? 7
            : 1,
    },
    (_, i) => first.plus({ days: i })
  )
  const match = (t) => t.toLowerCase().includes(filter.trim().toLowerCase())
  const timeline = [
    ...events
      .filter((e) => match(e.title + ' ' + e.location + ' ' + e.category))
      .map((e) => ({
        ...e,
        kind: 'event',
        start: local(e.starts_at, zone),
        end: local(e.ends_at, zone),
        Icon: e.category === 'study' ? BookOpen : Clock3,
      })),
    ...activeTasks
      .filter((t) => match(t.title))
      .map((t) => ({ ...t, kind: 'task', start: local(t.due_at, zone), Icon: SquareCheckBig })),
    ...activeProjects
      .flatMap((p) =>
        [
          ...p.milestones,
          ...(p.deadline
            ? [{ title: 'Deadline', date: p.deadline, done: p.status === 'completed' }]
            : []),
        ].map((m, i) => ({
          kind: 'milestone',
          id: p.id + i,
          project: p.id,
          Icon: Flag,
          start: local(m.date, zone),
          title: p.name + ' · ' + m.title,
          completed_at: m.done,
        }))
      )
      .filter((m) => match(m.title)),
  ].sort((a, b) => a.start - b.start)
  const items = (date) => {
    const next = date.plus({ days: 1 })
    return timeline.filter((e) => e.start < next && (e.end ? e.end > date : e.start >= date))
  }
  const agenda = items(selected)
  const add = canEdit ? () => setEdit({ kind: 'event' }) : null
  return (
    <>
      <Header {...{ controls, filter, setFilter, add }} label="event" placeholder="Search calendar" />
      <div className="canvas">
        <PageTitle title="Calendar" subtitle={selected.toFormat('LLLL yyyy')} label="event" add={add} />
        <Tabs options={['Month', 'Week', 'Day']} value={mode} set={setMode} />
        <DayPicker date={selected} setDate={setDate} unit={unit} zone={zone} />
        <div className={'calendar-layout ' + unit}>
          {mode !== 'Day' && (
            <section className="date-grid" aria-label={mode + ' view'}>
              {days.slice(0, 7).map((date) => (
                <small key={date.weekday}>{date.toFormat('ccc')}</small>
              ))}
              {days.map((date) => {
                const key = date.toISODate()
                const list = items(date)
                const max = mode === 'Month' ? 2 : 12
                return (
                  <button
                    key={key}
                    className={
                      'date-cell' +
                      (mode === 'Month' && date.month !== selected.month ? ' outside' : '')
                    }
                    aria-label={date.toFormat('d LLLL yyyy') + ', ' + list.length + ' items'}
                    aria-pressed={day === key}
                    onClick={() => setDate(key)}
                  >
                    <b className={key === today ? 'current' : ''}>{date.day}</b>
                    {list.slice(0, max).map((e) => (
                      <span key={e.id} className={e.completed_at ? 'completed' : ''}>
                        {mode === 'Week' && e.kind !== 'milestone' && (
                          <small>{e.start.toFormat('h:mm a')}</small>
                        )}
                        {e.title}
                      </span>
                    ))}
                    {list.length > max && <small>+{list.length - max} more</small>}
                    {!!list.length && <em />}
                  </button>
                )
              })}
            </section>
          )}
          <section className="agenda-card">
            <div className="eyebrow">{selected.toFormat('cccc · d LLL')}</div>
            <h3>{today === day ? 'Today’s agenda' : 'Agenda'}</h3>
            {!agenda.length && (
              <Empty
                icon={CalendarClock}
                title="No scheduled items"
                label="Add an event"
                action={add}
              />
            )}
            {agenda.map((e) => {
              const Icon = e.Icon
              const body = (
                <>
                  <Icon size={18} />
                  <div>
                    <b className={e.completed_at ? 'completed' : ''}>{e.title}</b>
                    <small>
                      {e.kind === 'milestone'
                        ? 'All day'
                        : (e.kind === 'task' ? 'Due ' : e.category === 'study' ? 'Study · ' : '') +
                          e.start.toFormat(e.start.toISODate() === day ? 'h:mm a' : 'd LLL, h:mm a')}
                      {e.end
                        ? ' – ' + e.end.toFormat(e.end.toISODate() === day ? 'h:mm a' : 'd LLL, h:mm a')
                        : ''}
                    </small>
                    {e.location && <small>{e.location}</small>}
                  </div>
                  {e.reminder != null && <Bell size={14} />}
                </>
              )
              return e.project ? (
                <Link className="agenda-row" key={e.id} to={'/projects/' + e.project}>
                  {body}
                </Link>
              ) : (
                <button className="agenda-row" key={e.id} onClick={() => setEdit(e)}>
                  {body}
                </button>
              )
            })}
          </section>
        </div>
      </div>
      {edit && (
        <ItemEditor
          item={edit}
          day={day}
          clock={clock}
          close={() => setEdit(null)}
          updated={(target) => {
            setFilter('')
            if (target) setDate(target)
          }}
        />
      )}
    </>
  )
}
