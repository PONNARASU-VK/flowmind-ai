import { Link } from 'react-router-dom'
import { useWorkspaceUpdates } from '../Social'
import { useState, useEffect, useCallback } from 'react'
import {
  NotebookPen,
  Sparkles,
  Pin,
  PinOff,
  History,
  Trash2,
  Archive,
  ArchiveRestore,
  FilePlus2,
  Lock,
  UsersRound,
  Pencil,
  Plus,
} from 'lucide-react'
import { useSpace } from '../Space'
import { Alert, Dialog, Field, Busy } from '../components/UI'
import {
  Header,
  PageTitle,
  Tabs,
  ProjectSelect,
  Empty,
  useAction,
  local,
  splitLabels,
  named,
} from '../components/Tools'
import ItemEditor from '../components/ItemEditor'

function payload(n) {
  return {
    title: n.title,
    body: n.body,
    folder: n.folder,
    labels: n.labels,
    pinned: n.pinned,
    shared: n.shared,
    archived: n.archived,
    projectId: n.project_id,
    version: n.version,
  }
}
function WriteNote({ note, close, save }) {
  const { space, user } = useSpace()
  const { error, busy, run } = useAction()
  const [shared, setShared] = useState(!!note.shared)
  const own = !note.id || note.author_id === user.id
  const personal = space.kind === 'personal'
  function submit(e) {
    e.preventDefault()
    const form = Object.fromEntries(new FormData(e.currentTarget))
    run(async () => {
      await save(note, {
        ...payload(note),
        title: form.title,
        body: form.body,
        folder: form.folder,
        labels: splitLabels(form.labels),
        shared,
        projectId: form.project || null,
      })
      close()
    })
  }
  return (
    <Dialog title={note.id ? 'Edit note' : 'New note'} close={close}>
      <form className="stack note-form" onSubmit={submit}>
        <Field
          label="Title"
          name="title"
          placeholder="Sprint review"
          required
          maxLength={180}
          defaultValue={note.title}
          autoFocus
        />
        <label className="field">
          <span>Note</span>
          <textarea
            aria-label="Note"
            name="body"
            placeholder="Write your note…"
            rows={9}
            defaultValue={note.body}
            maxLength={12000}
          />
        </label>
        <div className="pair">
          <Field label="Folder" name="folder" defaultValue={note.folder} maxLength={70} />
          <ProjectSelect value={note.project_id} />
        </div>
        <Field
          label="Labels"
          name="labels"
          placeholder="Planning, Demo"
          defaultValue={note.labels?.join(', ')}
        />
        {!personal && own && (
          <label className="inline">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
            Share with everyone in {space.name}
          </label>
        )}
        <small>
          {shared
            ? 'Workspace members can read this note. Editors can change it.'
            : 'Only you can read this note.'}{' '}
          {!personal && 'Access requires workspace membership.'} Nothing is sent to AI.
        </small>
        <Alert>{error}</Alert>
        <div className="actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? <Busy /> : note.id ? 'Save changes' : 'Save note'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export default function Notes({ controls, project, day, clock }) {
  const { request, projects, space, canEdit, user, notify } = useSpace()
  const [notes, setNotes] = useState()
  const [key, select] = useState()
  const [tab, setTab] = useState('All notes')
  const [filter, setFilter] = useState('')
  const [editor, edit] = useState()
  const [folder, setFolder] = useState('')
  const [revisions, setRevisions] = useState()
  const [remove, setRemove] = useState()
  const [task, setTask] = useState()
  const { error, busy, run } = useAction()
  const [loadingError, setLoadingError] = useState('')
  const load = useCallback(async () => {
    try {
      const data = await request('/notes')
      setNotes(data.notes.filter((n) => !project || n.project_id === project.id))
      setLoadingError('')
    } catch (e) {
      setLoadingError(e.message)
      if (e.status === 403) setNotes([])
    }
  }, [request, project?.id])
  useEffect(() => {
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [load])
  useWorkspaceUpdates(load)
  const folders = [...new Set(notes?.map((n) => n.folder).filter(Boolean))].sort()
  const rows =
    notes?.filter(
      (n) =>
        (tab === 'Archived'
          ? n.archived
          : !n.archived && (tab === 'All notes' || (tab === 'Shared' ? n.shared : !n.shared))) &&
        (!folder || n.folder === folder) &&
        [n.title, n.body, n.folder, ...n.labels].join(' ').toLowerCase().includes(filter.toLowerCase())
    ) || []
  const current = rows.find((n) => n.id === key) || rows[0]
  const own = current?.author_id === user.id
  const allowed = canEdit && !project?.archived
  const add = allowed ? () => edit({ project_id: project?.id }) : null
  async function save(note, data) {
    try {
      const { item } = await request(
        '/notes' + (note.id ? '/' + note.id : ''),
        note.id ? 'PUT' : 'POST',
        data
      )
      await load()
      setTab(item.archived ? 'Archived' : 'All notes')
      setFilter('')
      setFolder('')
      select(item.id)
      notify('Note saved')
    } catch (e) {
      if (e.status === 409) await load()
      throw e
    }
  }
  const update = (fields) => run(() => save(current, { ...payload(current), ...fields }))
  const activeProject = projects.find((p) => p.id === current?.project_id)
  const editable = allowed && !activeProject?.archived
  const content = (
    <>
      {!project ? (
        <PageTitle
          title="Notes"
          subtitle={space.name + ' / ' + (notes?.length || 0) + ' notes'}
          label="note"
          add={add}
        />
      ) : (
        <div className="toolbar between wrap">
          <input
            className="input"
            aria-label="Search project notes"
            placeholder="Search project notes"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {add && (
            <button className="secondary" onClick={add}>
              <Plus size={17} />
              New note
            </button>
          )}
        </div>
      )}
      {!project && (
        <Tabs
          value={tab}
          set={setTab}
          options={
            space.kind === 'personal'
              ? ['All notes', 'Archived']
              : ['All notes', 'Private', 'Shared', 'Archived']
          }
        />
      )}
      <Alert>{error || loadingError}</Alert>
      {!notes && !loadingError ? (
        <Busy />
      ) : (
        <div className="notebook">
          <div className="index-list">
            <select
              aria-label="Filter folder"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            >
              <option value="">All folders</option>
              {folders.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
            {project && (
              <button
                className="text-link"
                onClick={() => setTab(tab === 'Archived' ? 'All notes' : 'Archived')}
              >
                {tab === 'Archived' ? 'Back to notes' : 'Archived notes'}
              </button>
            )}
            {[true, false].map((pinned) => {
              const group = rows.filter((n) => n.pinned === pinned)
              return (
                group.length > 0 && (
                  <section key={String(pinned)}>
                    <div className="eyebrow">{pinned ? 'Pinned' : 'Recent'}</div>
                    {group.map((n) => (
                      <button
                        key={n.id}
                        aria-pressed={n.id === current.id}
                        onClick={() => select(n.id)}
                      >
                        <b>{n.title}</b>
                        <small>
                          {n.folder || named(projects, n.project_id) || space.name} ·{' '}
                          {local(n.updated_at, user.timezone).toFormat('d LLL')}
                        </small>
                      </button>
                    ))}
                  </section>
                )
              )
            })}
          </div>
          {!current ? (
            <Empty
              icon={NotebookPen}
              title={notes?.length ? 'No matching notes' : 'No notes yet'}
              detail="Private by default. Share only when you choose."
              action={add}
              label="Write a note"
            />
          ) : (
            <article className="note-page">
              <div className="between wrap">
                <small className="inline">
                  {current.shared ? <UsersRound size={15} /> : <Lock size={15} />}
                  {current.shared ? 'Shared' : 'Private'} · {activeProject?.name || space.name}
                </small>
                <div className="inline wrap">
                  {!current.archived && (
                    <Link
                      className="icon ai-note"
                      title="Summarize note"
                      aria-label="Summarize note"
                      to="/ai"
                      state={{ workspace: space.id, intent: { noteId: current.id } }}
                    >
                      <Sparkles size={18} />
                    </Link>
                  )}
                  {editable && (
                    <button
                      className="icon"
                      aria-label={current.pinned ? 'Unpin note' : 'Pin note'}
                      disabled={busy}
                      onClick={() => update({ pinned: !current.pinned })}
                    >
                      {current.pinned ? <PinOff size={18} /> : <Pin size={18} />}
                    </button>
                  )}
                  <button
                    className="icon"
                    aria-label="Revision history"
                    onClick={() =>
                      run(async () =>
                        setRevisions({
                          note: current,
                          entries: (await request('/notes/' + current.id + '/history')).revisions,
                        })
                      )
                    }
                  >
                    <History size={18} />
                  </button>
                  {editable && own && (
                    <button
                      className="icon"
                      disabled={busy}
                      aria-label={current.archived ? 'Restore note' : 'Archive note'}
                      onClick={() => update({ archived: !current.archived })}
                    >
                      {current.archived ? <ArchiveRestore size={18} /> : <Archive size={18} />}
                    </button>
                  )}
                  {allowed && own && (
                    <button
                      className="icon"
                      aria-label="Delete note"
                      onClick={() => setRemove(current)}
                    >
                      <Trash2 size={18} />
                    </button>
                  )}
                  {editable && (
                    <button className="secondary" onClick={() => edit(current)}>
                      <Pencil size={15} />
                      Edit
                    </button>
                  )}
                </div>
              </div>
              <h2>{current.title}</h2>
              <small>
                @{current.username} ·{' '}
                {local(current.updated_at, user.timezone).toFormat('d LLL yyyy, h:mm a')}
              </small>
              <div className="labels inline wrap">
                {current.labels.map((label) => (
                  <span key={label}>{label}</span>
                ))}
              </div>
              <p className="note-body">{current.body}</p>
              {activeProject?.archived ? (
                <p className="help">Restore the project to edit this note.</p>
              ) : (
                allowed && (
                  <div className="between wrap footnote">
                    <small>Nothing shared with AI</small>
                    <button className="text-link inline" onClick={() => setTask(current)}>
                      <FilePlus2 size={16} />
                      Draft a task
                    </button>
                  </div>
                )
              )}
            </article>
          )}
        </div>
      )}
      {editor && <WriteNote note={editor} close={() => edit(null)} save={save} />}
      {task && (
        <ItemEditor
          item={{ kind: 'task', title: task.title, project_id: task.project_id, fromNote: true }}
          day={day}
          clock={clock}
          close={() => setTask(null)}
        />
      )}
      {remove && (
        <Dialog title="Delete note" close={() => setRemove(null)}>
          <div className="stack">
            <p>Delete “{remove.title}” and its revision history permanently?</p>
            <Alert>{error}</Alert>
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await request('/notes/' + remove.id, 'DELETE', { version: remove.version })
                  setRemove(null)
                  await load()
                  notify('Note deleted')
                })
              }
            >
              Confirm deletion
            </button>
          </div>
        </Dialog>
      )}
      {revisions && (
        <Dialog title="Revision history" close={() => setRevisions(null)}>
          {!revisions.entries.length ? (
            <p>No previous revisions.</p>
          ) : (
            revisions.entries.map((r) => (
              <section key={r.version} className="entry">
                <small>
                  Version {r.version} ·{' '}
                  {local(r.saved_at, user.timezone).toFormat('d LLL yyyy, h:mm a')}
                </small>
                <h4>{r.title}</h4>
                <p>{r.body}</p>
                {editable && (
                  <button
                    className="text-link"
                    onClick={() => {
                      edit({ ...revisions.note, title: r.title, body: r.body })
                      setRevisions(null)
                    }}
                  >
                    Review and restore
                  </button>
                )}
              </section>
            ))
          )}
        </Dialog>
      )}
    </>
  )
  return project ? (
    content
  ) : (
    <>
      <Header
        {...{ controls, filter, setFilter, add }}
        label="note"
        placeholder="Search notes and labels"
      />
      <div className="canvas">{content}</div>
    </>
  )
}
