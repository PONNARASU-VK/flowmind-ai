import { useState } from 'react'
import { Link } from 'react-router-dom'
import { DateTime } from 'luxon'
import { CalendarDays, Clock3, FileText, Sparkles, Download, NotebookPen } from 'lucide-react'
import { useSpace } from '../Space'
import { PageTitle, Tabs, useAction } from '../components/Tools'
import { Meter, useRecords, duration } from '../components/Progress'
import { Dialog, Alert } from '../components/UI'

const percent = (value) => (value == null ? '—' : value + '%')
const fmt = (d) => DateTime.fromISO(d, { zone: 'utc' })
function comparison(n, prior) {
  const diff = n - prior
  return !diff
    ? 'Same as prior period'
    : Math.abs(diff) + (diff > 0 ? ' more' : ' fewer') + ' than prior period'
}
function Numbers({ entries }) {
  return (
    <div className="pm-numbers">
      {entries.map(([name, n, detail]) => (
        <div key={name}>
          <span className="pm-label">{name}</span>
          <strong>{n}</strong>
          <small>{detail}</small>
        </div>
      ))}
    </div>
  )
}
function Trend({ rows, metric }) {
  const [by, setBy] = useState(rows.length <= 7 ? 'day' : rows.length <= 30 ? 'week' : 'month')
  const grouped = new Map()
  for (const r of rows) {
    const date = fmt(r.date)
    const key = date.startOf(by).toISODate()
    if (!grouped.has(key)) grouped.set(key, { date, end: date, total: 0 })
    const row = grouped.get(key)
    row.end = date
    row.total += r[metric]
  }
  const focus = metric === 'focusMs'
  const buckets = [...grouped.values()]
  const max = Math.max(...buckets.map((r) => r.total), 1)
  const label = (t) => (focus ? duration(t) : t)
  const range = (r) =>
    r.date.equals(r.end)
      ? r.date.toFormat('d LLL')
      : r.date.toFormat('d LLL') + ' – ' + r.end.toFormat('d LLL')
  const title = focus ? 'Time focused' : 'Tasks completed'
  return (
    <section className="pm-chart">
      <div className="between wrap">
        <h3>{title}</h3>
        <select aria-label={title + ' grouping'} value={by} onChange={(e) => setBy(e.target.value)}>
          <option value="day">Daily</option>
          <option value="week">Weekly</option>
          <option value="month">Monthly</option>
        </select>
      </div>
      <p className="help">
        {fmt(rows[0].date).toFormat('d LLL')} – {fmt(rows.at(-1).date).toFormat('d LLL yyyy')}
      </p>
      <div className="pm-plot" aria-hidden="true">
        {buckets.map((r) => (
          <div key={r.date.toISODate()} title={range(r) + ' · ' + label(r.total)}>
            <b>{label(r.total)}</b>
            <i style={{ height: (r.total / max) * 78 + '%' }} />
            <small>{r.date.toFormat(by === 'month' ? 'LLL' : 'd LLL')}</small>
          </div>
        ))}
      </div>
      <details>
        <summary>View data table</summary>
        <table aria-label={title}>
          <thead>
            <tr>
              <th>Date</th>
              <th>{title}</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((r) => (
              <tr key={r.date.toISODate()}>
                <th scope="row">{range(r)}</th>
                <td>{label(r.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  )
}
function PrivateProgress({ data }) {
  return (
    <div className="pm-detail">
      <h3>Goal progress</h3>
      {data.goals.map((g) => (
        <Meter
          key={g.id}
          title={g.title}
          done={g.progress}
          total={g.target}
          detail={g.progress + ' of ' + g.target}
        />
      ))}
      {!data.goals.length && <p className="help">No goals yet.</p>}
      <h3>Habit consistency</h3>
      {data.habits.map((h) => (
        <Meter
          key={h.id}
          title={h.title}
          done={h.done}
          total={h.periods}
          detail={h.done + '/' + h.periods + ' ' + (h.frequency === 'daily' ? 'days' : 'weeks')}
        />
      ))}
      {!data.habits.length && <p className="help">No habits yet.</p>}
      <Link to="/goals" className="text-link">
        Go to goals & habits
      </Link>
    </div>
  )
}
function Overview({ data, mine }) {
  const { space } = useSpace()
  const info = mine ? data.personal : data.team
  const people = data.workload.length - 1
  const metrics = [
    ['Tasks completed', info.completed, comparison(info.completed, info.prior)],
    ['On time', percent(info.onTimeRate), info.onTime + ' of ' + info.completed + ' completed'],
    ['Overdue', info.overdue, 'Open now'],
    [
      'Completion rate',
      percent(info.completion),
      info.done + ' of ' + info.total + (info.total === 1 ? ' task' : ' tasks'),
    ],
  ]
  const { focusMs, priorFocusMs } = data
  return (
    <>
      <Numbers entries={metrics} />
      <div className="pm-pair">
        <Trend rows={info.daily} metric="done" />
        <div className="pm-detail">
          <h3>Project progress</h3>
          <p className="help">
            {data.activeProjects} active {data.activeProjects === 1 ? 'project' : 'projects'}
            {!mine && ' · ' + people + (people === 1 ? ' member' : ' members')}
          </p>
          {info.projects.map((p) => (
            <Meter
              key={p.id}
              label={p.name + ' progress'}
              title={<Link to={'/projects/' + p.id}>{p.name}</Link>}
              done={p.done}
              total={p.total}
            />
          ))}
          {!info.projects.length && <p className="help">No projects in this workspace yet.</p>}
          <div className="pm-soon inline">
            <Clock3 size={17} />
            {info.dueSoon} {info.dueSoon === 1 ? 'task due' : 'tasks due'} in the next 48 hours
          </div>
        </div>
      </div>
      <Numbers
        entries={[
          ['Today', info.today, 'Completed tasks'],
          ['This week', info.week, 'Since Monday'],
          ['This month', info.month, 'Since the 1st'],
          ['Completed late', info.completed - info.onTime, 'In selected period'],
        ]}
      />
      {mine && (
        <>
          <h2>Personal progress</h2>
          <Numbers
            entries={[
              ['Focus time', duration(focusMs), 'Prior · ' + duration(priorFocusMs)],
              [
                'Habit consistency',
                percent(data.consistency),
                data.checked + ' of ' + data.periods + ' periods',
              ],
              [
                'Goals reached',
                data.goals.filter((g) => g.progress === g.target).length,
                'Of ' + data.goals.length + ' goals',
              ],
              [
                'Goals overdue',
                data.goals.filter((g) => g.progress < g.target && g.deadline && g.deadline < data.to)
                  .length,
                'Before today',
              ],
            ]}
          />
          <div className="pm-pair">
            <Trend rows={info.daily} metric="focusMs" />
            <PrivateProgress data={data} />
          </div>
        </>
      )}
      <p className="pm-note help">
        {mine && space.kind !== 'personal'
          ? 'My activity counts tasks currently assigned to you. '
          : ''}
        Completed and on-time counts use completion dates in the selected period. Completion rate and
        project progress use all current, unarchived tasks. Archived projects are excluded.{' '}
        {mine && 'Each habit counts once per eligible day or week, including the current period. '}Dates
        use {data.zone}.
      </p>
    </>
  )
}
function Workload({ data }) {
  const rows = [...data.workload].sort((a, b) => b.open - a.open)
  const top = Math.max(...rows.map((r) => r.open), 1)
  return (
    <section className="pm-load">
      <h2>Current workload</h2>
      <p className="subline">
        Open tasks by member. A shared assignment counts once for each assignee.
      </p>
      {rows.map((r) => (
        <div className="pm-load-row" key={r.id || 'unassigned'}>
          <Meter
            title={r.username ? '@' + r.username : 'Unassigned'}
            done={r.open}
            total={top}
            detail={r.open + ' open'}
          />
          <span>{r.overdue} overdue</span>
          <span>{r.done} completed</span>
        </div>
      ))}
    </section>
  )
}
function report(data, space) {
  const { team, personal, days } = data
  const line = (s) =>
    s.completed +
    ' completed (' +
    s.prior +
    ' in the previous ' +
    days +
    ' days), ' +
    s.onTime +
    ' on time, ' +
    (s.completed - s.onTime) +
    ' late. ' +
    s.overdue +
    ' currently overdue. ' +
    s.done +
    ' of ' +
    s.total +
    ' tasks complete.'
  const rows = [
    space.name + ' · Productivity report',
    data.from + ' to ' + data.to + ' · ' + data.zone,
    '',
    'Workspace',
    line(team),
    team.dueSoon + ' open tasks due in the next 48 hours.',
    ...team.projects.map((p) => p.name + ' · ' + p.done + '/' + p.total + ' tasks complete'),
    ...(space.kind === 'personal'
      ? []
      : [
          '',
          'My assigned tasks',
          line(personal),
          '',
          'Current workload (shared tasks count once per assignee)',
          ...data.workload.map(
            (p) =>
              (p.username ? '@' + p.username : 'Unassigned') +
              ' · ' +
              p.open +
              ' open, ' +
              p.overdue +
              ' overdue'
          ),
        ]),
    '',
    'My progress',
    'Focused for ' + duration(data.focusMs) + ' (prior period ' + duration(data.priorFocusMs) + ').',
    'Habits · ' + data.checked + '/' + data.periods + ' check-ins across eligible periods.',
    ...data.habits.map(
      (h) => h.title + ' · ' + h.done + '/' + h.periods + ' ' + h.frequency + ' check-ins'
    ),
    ...data.goals.map(
      (g) =>
        g.title +
        ' · ' +
        g.progress +
        '/' +
        g.target +
        ' ' +
        g.unit +
        (g.deadline ? ' due ' + g.deadline : '')
    ),
    '',
    'Next step',
    personal.overdue
      ? 'Review overdue tasks and choose one to finish first.'
      : personal.open
        ? 'Reserve a focus session for the next open task.'
        : data.goals.some((g) => g.progress < g.target)
          ? 'Choose one milestone for your next session.'
          : 'Set your next weekly target.',
    '',
    'Task totals exclude archived tasks and projects. Completion dates determine the period. Goal progress and open counts are current.',
  ]
  return rows.join('\n')
}
function Report({ snapshot, close }) {
  const { canEdit, change, notify } = useSpace()
  const { run, busy, error } = useAction()
  const { body, to } = snapshot
  function download() {
    const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'FlowMind-report-' + to + '.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function save() {
    await change('/notes', 'POST', {
      title: 'Productivity report · ' + to,
      body,
      folder: 'Reports',
      shared: false,
    })
    notify('Report saved to your private notes.')
    close()
  }
  return (
    <Dialog title="Productivity report" close={close}>
      <div className="stack">
        <div className="pm-report">{body}</div>
        <Alert>{error}</Alert>
        <div className="inline wrap">
          <button className="secondary" onClick={download}>
            <Download size={16} />
            Download text
          </button>
          {canEdit && body.length <= 12000 && (
            <button className="primary" disabled={busy} onClick={() => run(save)}>
              <NotebookPen size={16} />
              Save private note
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export default function Analytics({ controls }) {
  const { space } = useSpace()
  const solo = space.kind === 'personal'
  const [days, setDays] = useState('7')
  const [tab, setTab] = useState(solo ? 'personal' : 'team')
  const [snapshot, setSnapshot] = useState()
  const { data, status } = useRecords('/analytics?days=' + days)
  return (
    <>
      <header className="bar">{controls}</header>
      <div className="canvas pm-canvas pm-analytics">
        <PageTitle
          title="Analytics"
          subtitle={
            space.name +
            ' / ' +
            (tab === 'team' ? 'Team overview' : tab === 'personal' ? 'My activity' : 'Workload')
          }
        >
          {tab !== 'load' && (
            <label className="pm-range">
              <CalendarDays size={16} />
              <select aria-label="Report period" value={days} onChange={(e) => setDays(e.target.value)}>
                {['7', '30', '90'].map((n) => (
                  <option key={n} value={n}>
                    Last {n} days
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="secondary"
            disabled={!data}
            onClick={() => setSnapshot({ to: data.to, body: report(data, space) })}
          >
            <FileText size={16} />
            Report
          </button>
        </PageTitle>
        {!solo && (
          <Tabs
            value={tab}
            set={setTab}
            options={[
              ['team', 'Team overview'],
              ['personal', 'My activity'],
              ['load', 'Workload'],
            ]}
          />
        )}
        {status ||
          (tab === 'load' ? (
            <Workload data={data} />
          ) : (
            <Overview key={days + tab} data={data} mine={tab === 'personal'} />
          ))}
        <Link
          className="inline pm-explain"
          to="/ai"
          state={{ workspace: space.id, intent: { statistics: true } }}
        >
          <Sparkles size={17} />
          Explain this week’s workspace task counts
        </Link>
      </div>
      {snapshot && <Report snapshot={snapshot} close={() => setSnapshot(null)} />}
    </>
  )
}
