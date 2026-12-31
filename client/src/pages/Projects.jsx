import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowUpRight, CalendarDays, Flag, MoreHorizontal, Plus, FolderKanban, X } from 'lucide-react'
import { useSpace } from '../Space'
import { Alert, Field, Dialog } from '../components/UI'
import {
  Header,
  PageTitle,
  Empty,
  Select,
  Tabs,
  People,
  Thread,
  local,
  useAction,
} from '../components/Tools'
import Wire from '../components/Wire'
import ItemEditor from '../components/ItemEditor'
import { TaskView, matchesTask } from './Tasks'
import Notes from './Notes'

function payload(p) {
  return {
    name: p.name,
    description: p.description,
    status: p.status,
    startsOn: p.starts_on,
    deadline: p.deadline,
    archived: p.archived,
    milestones: p.milestones,
    version: p.version,
  }
}
function Editor({ project, close }) {
  const { change, notify } = useSpace()
  const { run, error, busy } = useAction()
  const p = project
  const [milestones, setMilestones] = useState(p.milestones || [])
  const [confirm, setConfirm] = useState(false)
  function update(i, fields) {
    setMilestones((list) => list.map((m, index) => (i === index ? { ...m, ...fields } : m)))
  }
  function submit(e) {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.currentTarget))
    run(async () => {
      if (confirm) await change('/projects/' + p.id, 'PUT', { ...payload(p), archived: !p.archived })
      else
        await change(p.id ? '/projects/' + p.id : '/projects', p.id ? 'PUT' : 'POST', {
          ...data,
          startsOn: data.startsOn || null,
          deadline: data.deadline || null,
          milestones,
          version: p.version,
          archived: !!p.archived,
        })
      notify(
        confirm
          ? p.archived
            ? 'Project restored'
            : 'Project archived'
          : p.id
            ? 'Project updated'
            : 'Project created'
      )
      close()
    })
  }
  return (
    <Dialog
      title={
        confirm
          ? p.archived
            ? 'Restore project'
            : 'Archive project'
          : p.id
            ? 'Edit project'
            : 'New project'
      }
      close={close}
    >
      <form className="stack" onSubmit={submit}>
        {confirm && (
          <p>
            {p.archived ? 'Restore' : 'Archive'} “{p.name}” and its board?{' '}
            {p.archived
              ? ''
              : 'Its tasks will be hidden from the dashboard and calendar until restored.'}
          </p>
        )}
        <fieldset className="stack reset-field" disabled={confirm} hidden={confirm}>
          <Field
            label="Project name"
            name="name"
            defaultValue={p.name}
            placeholder="Campus Connect"
            required
            autoFocus
            maxLength={100}
          />
          <label className="field">
            <span>Description</span>
            <textarea name="description" defaultValue={p.description} maxLength={2000} rows={3} />
          </label>
          <div className="pair">
            <Field label="Start date" name="startsOn" type="date" defaultValue={p.starts_on || ''} />
            <Field label="Deadline" name="deadline" type="date" defaultValue={p.deadline || ''} />
          </div>
          <Select
            name="status"
            label="Project status"
            defaultValue={p.status || 'active'}
            values={{ active: 'Active', paused: 'Paused', completed: 'Completed' }}
          />
          <div className="small-stack">
            {milestones.map((m, i) => (
              <div className="inline milestone-edit" key={i}>
                <input
                  className="input"
                  aria-label="Milestone name"
                  placeholder="Milestone name"
                  required
                  maxLength={180}
                  value={m.title}
                  onChange={(e) => update(i, { title: e.target.value })}
                />
                <input
                  className="input"
                  aria-label="Milestone date"
                  type="date"
                  required
                  value={m.date}
                  onChange={(e) => update(i, { date: e.target.value })}
                />
                <button
                  type="button"
                  className="icon"
                  aria-label="Remove milestone"
                  onClick={() => setMilestones(milestones.filter((_, j) => i !== j))}
                >
                  <X size={16} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="text-link inline"
              onClick={() => setMilestones([...milestones, { title: '', date: '', done: false }])}
            >
              <Plus size={17} />
              Add milestone
            </button>
          </div>
        </fieldset>
        <Alert>{error}</Alert>
        <div className="actions wrap">
          {p.id && !confirm && (
            <button type="button" className="muted push" onClick={() => setConfirm(true)}>
              {p.archived ? 'Restore' : 'Archive'}
            </button>
          )}
          <button
            type="button"
            className="muted"
            onClick={() => (confirm ? setConfirm(false) : close())}
          >
            Cancel
          </button>
          <button disabled={busy} className={confirm ? 'secondary' : 'primary'}>
            {confirm
              ? p.archived
                ? 'Restore project'
                : 'Archive project'
              : p.id
                ? 'Save changes'
                : 'Create project'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
function Gallery({ projects, edit, filter }) {
  const { tasks, members, user } = useSpace()
  const [tab, setTab] = useState('Active')
  const shown = projects.filter(
    (p) =>
      (p.archived ? 'Archived' : p.status === 'completed' ? 'Completed' : 'Active') === tab &&
      [p.name, p.description].join(' ').toLowerCase().includes(filter.toLowerCase())
  )
  const milestone = shown
    .flatMap((p) => p.milestones.filter((m) => !m.done).map((m) => ({ ...m, project: p })))
    .sort((a, b) => a.date.localeCompare(b.date))[0]
  return (
    <>
      <Tabs value={tab} set={setTab} options={['Active', 'Completed', 'Archived']} />
      {!shown.length ? (
        <Empty
          icon={FolderKanban}
          title={
            filter
              ? 'No matching projects'
              : tab === 'Active'
                ? 'No active projects'
                : 'No ' + tab.toLowerCase() + ' projects'
          }
          detail={
            !filter && tab === 'Active' && edit
              ? 'Create a project to plan milestones and organize tasks on a board.'
              : ''
          }
        />
      ) : (
        <div className="gallery">
          {shown.map((p, i) => {
            const cards = tasks.filter((t) => t.project_id === p.id && !t.archived)
            const done = cards.filter((t) => t.completed_at).length
            const percent = cards.length ? Math.round((100 * done) / cards.length) : 0
            return (
              <article className="project-card" key={p.id}>
                <div className="between">
                  <People members={members} />
                  {edit && (
                    <button className="icon" aria-label={'Edit ' + p.name} onClick={() => edit(p)}>
                      <MoreHorizontal size={20} />
                    </button>
                  )}
                </div>
                <Link to={'/projects/' + p.id} className="project-link">
                  <Wire index={i} />
                  <h3>{p.name}</h3>
                </Link>
                <p className="help">
                  {p.status === 'paused' ? 'Paused · ' : ''}
                  {p.description ||
                    'Owned by ' + (members.find((m) => m.id === p.owner_id)?.fullName || 'workspace')}
                </p>
                <div className="between">
                  <small>
                    {done} of {cards.length} tasks
                  </small>
                  <b>{percent}%</b>
                </div>
                <progress aria-label="Project progress" max={100} value={percent} />
                <div className="between wrap">
                  <small className="inline">
                    <CalendarDays size={16} />
                    {p.deadline
                      ? local(p.deadline, user.timezone).toFormat('d LLL yyyy')
                      : 'No deadline'}
                  </small>
                  <Link className="inline" to={'/projects/' + p.id}>
                    Open board <ArrowUpRight size={16} />
                  </Link>
                </div>
              </article>
            )
          })}
        </div>
      )}
      {milestone && tab === 'Active' && (
        <>
          <h3 className="section-title">Next milestone</h3>
          <Link className="between milestone-link wrap" to={'/projects/' + milestone.project.id}>
            <div className="inline">
              <Flag size={22} />
              <div>
                <b>{milestone.title}</b>
                <small>{milestone.project.name}</small>
              </div>
            </div>
            <small>{local(milestone.date, user.timezone).toFormat('cccc, d LLLL')}</small>
          </Link>
        </>
      )}
    </>
  )
}
function Detail({ p, day, clock, controls, edit }) {
  const { canEdit, members, change, tasks } = useSpace()
  const [tab, setTab] = useState('Board')
  const [filter, setFilter] = useState('')
  const [card, setCard] = useState()
  const { busy, run, error } = useAction()
  const enabled = canEdit && !p.archived
  const rows = tasks.filter((t) => t.project_id === p.id && !t.archived && matchesTask(t, filter))
  const add = enabled ? (status = 'todo') => setCard({ project_id: p.id, status }) : null
  const create = add ? () => add() : null
  const path = '/projects/' + p.id
  const owner = members.find((m) => m.id === p.owner_id)
  return (
    <>
      <Header
        {...{ controls, filter, setFilter }}
        placeholder="Search project tasks"
        label="task"
        add={create}
      />
      <div className="canvas">
        <PageTitle
          title={p.name}
          subtitle={
            <>
              <Link to="/projects">Projects</Link> / {p.archived ? 'Archived' : p.status} · Owner @
              {owner?.username || 'workspace'}
            </>
          }
          add={create}
          label="task"
        >
          <People members={members} />
          {edit && (
            <button className="icon" aria-label="Edit project" onClick={() => edit(p)}>
              <MoreHorizontal size={20} />
            </button>
          )}
        </PageTitle>
        {p.description && <p className="description">{p.description}</p>}
        <Tabs
          value={tab}
          set={setTab}
          options={['Board', 'List', 'Milestones', 'Notes', 'Discussion', 'Activity']}
        />
        <Alert>{error}</Alert>
        {['Board', 'List'].includes(tab) && (
          <>
            <div className="between toolbar">
              <small>
                {rows.length} {rows.length === 1 ? 'task' : 'tasks'} ·{' '}
                {rows.filter((t) => t.completed_at).length} completed
              </small>
              {filter && (
                <button className="text-link" onClick={() => setFilter('')}>
                  Clear search
                </button>
              )}
            </div>
            <TaskView
              {...{ rows, add, clock }}
              edit={setCard}
              board={tab === 'Board'}
              locked={!enabled}
            />
          </>
        )}
        {tab === 'Milestones' && (
          <section>
            {!p.milestones.length && (
              <Empty
                icon={Flag}
                title="No milestones yet"
                action={enabled ? () => edit(p) : null}
                label="Edit project"
              />
            )}
            {p.milestones.map((m, i) => (
              <label className="between member-line" key={i}>
                <span className="inline">
                  <input
                    type="checkbox"
                    aria-label={m.title}
                    disabled={!enabled || busy}
                    checked={m.done}
                    onChange={() =>
                      run(() =>
                        change(path, 'PUT', {
                          ...payload(p),
                          milestones: p.milestones.map((x, index) =>
                            i === index ? { ...x, done: !x.done } : x
                          ),
                        })
                      )
                    }
                  />
                  <span className={m.done ? 'completed' : ''}>{m.title}</span>
                </span>
                <small>{m.date}</small>
              </label>
            ))}
          </section>
        )}
        {tab === 'Notes' && <Notes project={p} day={day} clock={clock} />}
        {['Discussion', 'Activity'].includes(tab) && (
          <Thread key={tab} comments={tab === 'Discussion'} path={path} readOnly={!enabled} />
        )}
      </div>
      {card && (
        <ItemEditor
          item={{ ...card, kind: 'task' }}
          day={day}
          clock={clock}
          close={() => setCard(null)}
        />
      )}
    </>
  )
}
export default function Projects({ day, clock, controls }) {
  const { projects, canEdit, space, activeProjects } = useSpace()
  const [filter, setFilter] = useState('')
  const [editor, edit] = useState()
  const { projectId } = useParams()
  const project = projects.find((p) => p.id === projectId)
  const openCount = activeProjects.filter((p) => p.status !== 'completed').length
  const add = canEdit ? () => edit({}) : null
  return (
    <>
      {project ? (
        <Detail
          key={project.id}
          p={project}
          {...{ day, clock, controls }}
          edit={canEdit ? edit : null}
        />
      ) : (
        <>
          <Header
            {...{ controls, filter, setFilter, add }}
            placeholder="Search projects"
            label="project"
          />
          <div className="canvas">
            <PageTitle
              title="Projects"
              subtitle={
                space.name +
                ' / ' +
                openCount +
                (openCount === 1 ? ' active project' : ' active projects')
              }
              label="project"
              add={add}
            />
            <Gallery projects={projects} edit={canEdit ? edit : null} filter={filter} />
          </div>
        </>
      )}
      {editor && <Editor project={editor} close={() => edit(null)} />}
    </>
  )
}
