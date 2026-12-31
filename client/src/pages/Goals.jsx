import { useState } from 'react'
import { DateTime } from 'luxon'
import {
  BookOpen,
  FolderKanban,
  Target,
  Plus,
  Ellipsis,
  Check,
  ChevronLeft,
  ChevronRight,
  Repeat2,
  Trash2,
  X,
} from 'lucide-react'
import { useSpace } from '../Space'
import { Header, PageTitle, Select, Empty, useAction, ProjectSelect } from '../components/Tools'
import { Alert, Dialog, Field } from '../components/UI'
import { Meter, useRecords } from '../components/Progress'

const kinds = { personal: 'Personal', learning: 'Learning', project: 'Project' }
const icons = { personal: Target, learning: BookOpen, project: FolderKanban }
const date = (value) => DateTime.fromISO(value, { zone: 'utc' })
function Editor({ type, item = {}, today, close }) {
  const goal = type === 'goal'
  const { change } = useSpace()
  const { busy, run, error } = useAction()
  const [kind, setKind] = useState(item.kind || 'personal')
  const [milestones, setMilestones] = useState(item.milestones || [])
  const [deleting, setDeleting] = useState(false)
  const path = '/' + type + 's' + (item.id ? '/' + item.id : '')
  const submit = (e) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const payload = { title: f.get('title'), version: item.version }
    if (goal)
      Object.assign(payload, {
        kind,
        projectId: f.get('project') || null,
        unit: f.get('unit'),
        target: Number(f.get('target')),
        progress: Number(f.get('progress')),
        deadline: f.get('deadline') || null,
        milestones,
      })
    else if (!item.id)
      Object.assign(payload, { frequency: f.get('frequency'), startsOn: f.get('startsOn') })
    run(async () => {
      await change(path, item.id ? 'PUT' : 'POST', payload)
      close()
    })
  }
  function revise(index, patch) {
    setMilestones(milestones.map((m, i) => (index === i ? { ...m, ...patch } : m)))
  }
  return (
    <Dialog title={(item.id ? 'Edit ' : 'New ') + type} close={close}>
      <form className="stack pm-editor" onSubmit={submit}>
        <Field
          label={goal ? 'Goal title' : 'Habit name'}
          name="title"
          maxLength={180}
          required
          defaultValue={item.title}
          placeholder={goal ? 'Read 12 books' : 'Practice SQL'}
        />
        {goal ? (
          <>
            <div className="pm-fields">
              <Select
                label="Category"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                values={kinds}
              />
              <Field label="Deadline" type="date" name="deadline" defaultValue={item.deadline || ''} />
            </div>
            {kind === 'project' && <ProjectSelect value={item.projectId} />}
            <div className="pm-fields">
              <Field
                label="Progress"
                name="progress"
                type="number"
                min="0"
                max="1000000"
                required
                defaultValue={item.progress ?? 0}
              />
              <Field
                label="Target"
                name="target"
                type="number"
                min="1"
                max="1000000"
                required
                defaultValue={item.target || 10}
              />
            </div>
            <Field
              label="Unit"
              name="unit"
              required
              maxLength={32}
              defaultValue={item.unit || ''}
              placeholder="books, lessons, hours"
            />
            <div className="stack pm-steps">
              <div className="between wrap">
                <h4>Milestones</h4>
                {milestones.length < 40 && (
                  <button
                    type="button"
                    className="inline text-link"
                    onClick={() => setMilestones([...milestones, { title: '', done: false }])}
                  >
                    <Plus size={16} />
                    Add milestone
                  </button>
                )}
              </div>
              {milestones.map((m, i) => (
                <div className="inline" key={i}>
                  <input
                    type="checkbox"
                    checked={m.done}
                    aria-label={'Complete milestone ' + (i + 1)}
                    onChange={(e) => revise(i, { done: e.target.checked })}
                  />
                  <div className="input">
                    <input
                      aria-label={'Milestone ' + (i + 1)}
                      maxLength={180}
                      required
                      value={m.title}
                      onChange={(e) => revise(i, { title: e.target.value })}
                    />
                  </div>
                  <button
                    className="icon"
                    type="button"
                    aria-label={'Remove milestone ' + (i + 1)}
                    onClick={() => setMilestones(milestones.filter((_, n) => n !== i))}
                  >
                    <X size={18} />
                  </button>
                </div>
              ))}
              {milestones.length > 0 && (
                <p className="help">
                  Milestones are a checklist. Update the progress number separately.
                </p>
              )}
            </div>
          </>
        ) : item.id ? (
          <p className="help">
            Repeats {item.frequency} since {item.startsOn}. Create another habit for a different
            schedule.
          </p>
        ) : (
          <>
            <Select label="Frequency" name="frequency" values={{ daily: 'Daily', weekly: 'Weekly' }} />
            <Field
              label="Start date"
              type="date"
              name="startsOn"
              required
              max={today}
              defaultValue={today}
            />
            <p className="help">
              Check off each day or each Monday–Sunday week. You can fill in earlier periods back to the
              start date.
            </p>
          </>
        )}
        <Alert>{error}</Alert>
        {deleting ? (
          <>
            <p>
              Delete this {type} and its {goal ? 'milestones' : 'entire check-in history'}? This cannot
              be undone.
            </p>
            <div className="between wrap">
              <button type="button" className="secondary" onClick={() => setDeleting(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await change(path, 'DELETE', { version: item.version })
                    close()
                  })
                }
              >
                Confirm deletion
              </button>
            </div>
          </>
        ) : (
          <div className="between wrap">
            {item.id ? (
              <button type="button" className="inline muted" onClick={() => setDeleting(true)}>
                <Trash2 size={16} /> Delete {type}
              </button>
            ) : (
              <span className="help">Only you can see this.</span>
            )}
            <button className="primary" disabled={busy}>
              {item.id ? 'Save changes' : 'Create ' + type}
            </button>
          </div>
        )}
      </form>
    </Dialog>
  )
}

function GoalCard({ goal: g, edit, today, increase, busy }) {
  const Icon = icons[g.kind]
  const { projects } = useSpace()
  const project = projects.find((p) => p.id === g.projectId)
  const complete = g.progress === g.target
  const percent = Math.floor((g.progress / g.target) * 100)
  return (
    <article className="pm-goal">
      <div className="between">
        <div className="inline">
          <span className="pm-tile">
            <Icon size={22} />
          </span>
          <small>{project?.name || kinds[g.kind]}</small>
        </div>
        <button className="icon" aria-label={'Edit ' + g.title} onClick={edit}>
          <Ellipsis size={20} />
        </button>
      </div>
      <h3>
        <button onClick={edit}>{g.title}</button>
      </h3>
      <p>
        {g.progress} of {g.target} {g.unit}
        {g.deadline &&
          ' · ' +
            (g.deadline < today && !complete ? 'Overdue ' : 'Due ') +
            date(g.deadline).toFormat('LLL d, yyyy')}
      </p>
      {g.milestones.length > 0 && (
        <button className="pm-milestones" onClick={edit}>
          {g.milestones.filter((m) => m.done).length} of {g.milestones.length} milestones
        </button>
      )}
      <Meter
        label={g.title + ' progress'}
        title={complete ? 'Complete' : 'Progress'}
        done={g.progress}
        total={g.target}
        detail={percent + '%'}
      />
      {complete ? (
        <span className="inline green">
          <Check size={16} />
          Target reached
        </span>
      ) : (
        <button
          className="inline pm-add"
          disabled={busy}
          aria-label={'Add one to ' + g.title}
          onClick={increase}
        >
          <Plus size={15} />
          Add one
        </button>
      )}
    </article>
  )
}

function Tracker({ data, filter, edit }) {
  const { change } = useSpace()
  const { busy, run, error } = useAction()
  const [offset, setOffset] = useState(0)
  const now = date(data.today)
  const mon = now.startOf('week').minus({ weeks: offset })
  const dates = Array.from({ length: 7 }, (_, i) => mon.plus({ days: i }))
  const rows = data.habits.filter((h) => h.title.toLowerCase().includes(filter))
  const weekly = rows.filter((h) => h.frequency === 'weekly')
  const daily = rows.filter((h) => h.frequency === 'daily')
  function check(h, day) {
    const iso = day.toISODate()
    const label = h.title + ' on ' + iso
    const done = h.logs.includes(iso)
    return iso < h.first || iso > data.today ? (
      <span className="pm-dash" aria-label="Outside schedule">
        –
      </span>
    ) : (
      <button
        className="pm-check"
        role="checkbox"
        disabled={busy}
        aria-checked={done}
        aria-label={label}
        title={label}
        onClick={() =>
          run(() =>
            change('/habits/' + h.id + '/log', 'PUT', { date: iso, done: !done, version: h.version })
          )
        }
      >
        <span>{done && <Check size={15} strokeWidth={3} />}</span>
      </button>
    )
  }
  function name(h) {
    const unit = h.frequency === 'daily' ? 'day' : 'week'
    return (
      <button className="pm-habit-name" aria-label={'Edit ' + h.title} onClick={() => edit(h)}>
        <b>{h.title}</b>
        <small>
          {h.streak
            ? h.streak + ' ' + unit + (h.streak > 1 ? 's' : '') + ' in a row'
            : h.frequency === 'daily'
              ? 'Daily'
              : 'Weekly'}
        </small>
      </button>
    )
  }
  if (!rows.length)
    return (
      <Empty
        icon={Repeat2}
        title={filter ? 'No matching habits' : 'Start a routine'}
        detail={filter ? 'Try another name.' : 'Add a daily or weekly habit to check in here.'}
      />
    )
  return (
    <>
      <div className="between wrap pm-week">
        <div className="inline">
          <button className="icon" aria-label="Previous week" onClick={() => setOffset(offset + 1)}>
            <ChevronLeft size={18} />
          </button>
          <b>
            {mon.toFormat('d LLL')} – {dates[6].toFormat('d LLL yyyy')}
          </b>
          <button
            className="icon"
            aria-label="Next week"
            disabled={!offset}
            onClick={() => setOffset(offset - 1)}
          >
            <ChevronRight size={18} />
          </button>
        </div>
        {offset > 0 && (
          <button className="text-link" onClick={() => setOffset(0)}>
            This week
          </button>
        )}
      </div>
      <Alert>{error}</Alert>
      {daily.length > 0 && (
        <>
          <div className="pm-grid pm-days">
            <span>Daily habits</span>
            {dates.map((d) => (
              <span className={d.toISODate() === data.today ? 'pm-current' : ''} key={d.weekday}>
                {d.toFormat('ccc')} <b>{d.day}</b>
              </span>
            ))}
          </div>
          {daily.map((h) => (
            <div className="pm-grid" key={h.id}>
              {name(h)}
              {dates.map((d) => (
                <div key={d.weekday}>{check(h, d)}</div>
              ))}
            </div>
          ))}
        </>
      )}
      {weekly.length > 0 && (
        <div className="pm-weekly">
          <div className="between">
            <span>Weekly habits</span>
            <span>Once this week</span>
          </div>
          {weekly.map((h) => (
            <div className="between" key={h.id}>
              {name(h)}
              {check(h, mon)}
            </div>
          ))}
        </div>
      )}
    </>
  )
}

export default function Goals({ controls }) {
  const { goals, change, space, user } = useSpace()
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLowerCase()
  const [modal, setModal] = useState()
  const { busy, run, error } = useAction()
  const { data, status } = useRecords('/habits')
  const today = data?.today || DateTime.now().setZone(user.timezone).toISODate()
  const add = () => setModal({ type: 'goal' })
  const edit = (item) => setModal({ type: 'habit', item })
  const shown = goals.filter((g) => g.title.toLowerCase().includes(query))
  return (
    <>
      <Header
        controls={controls}
        filter={filter}
        setFilter={setFilter}
        placeholder="Search goals & habits"
        add={add}
        label="goal"
      />
      <div className="canvas pm-canvas">
        <PageTitle
          title="Goals"
          subtitle={space.name + ' · Only visible to you'}
          label="goal"
          add={add}
        />
        <Alert>{error}</Alert>
        {shown.length ? (
          <div className="pm-cards">
            {shown.map((g) => (
              <GoalCard
                key={g.id}
                goal={g}
                edit={() => setModal({ type: 'goal', item: g })}
                today={today}
                busy={busy}
                increase={() =>
                  run(() => {
                    const { id, ...body } = g
                    return change('/goals/' + id, 'PUT', { ...body, progress: g.progress + 1 })
                  })
                }
              />
            ))}
          </div>
        ) : (
          <Empty
            icon={Target}
            title={query ? 'No matching goals' : 'What are you working toward?'}
            detail={
              query ? 'Try another name.' : 'Set a target for a personal, learning or project goal.'
            }
            action={!query ? add : null}
            label="Set a goal"
          />
        )}
        <div className="between wrap pm-habits">
          <h2>Habits</h2>
          <button className="secondary" onClick={() => edit()}>
            <Plus size={16} />
            New habit
          </button>
        </div>
        {status || <Tracker data={data} filter={query} edit={edit} />}
      </div>
      {modal && <Editor {...modal} today={today} close={() => setModal(null)} />}
    </>
  )
}
