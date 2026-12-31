import { useState, useEffect } from 'react'
import { useSpace } from '../Space'
import { Alert, Busy, Dialog } from '../components/UI'
import { useAction, Select } from '../components/Tools'

export const labels = {
  tasks: 'Task titles, status and priority',
  projects: 'Project names and status',
  deadlines: 'Task and project deadlines',
  statistics: 'Productivity statistics',
  notes: 'One selected note',
  profile: 'Preferred explanation style',
}
export function Privacy({ saved }) {
  const { request, notify } = useSpace()
  const [prefs, setPrefs] = useState()
  const { busy, error, run } = useAction()
  useEffect(() => {
    run(async () => setPrefs((await request('/ai')).preferences))
  }, [request])
  return (
    <div className="stack">
      {!saved && <h3>AI privacy</h3>}
      <p className="help">
        Choose what you can attach to a request. You’ll select the context each time and review it
        before sending. Private and group messages are always excluded.
      </p>
      <Alert>{error}</Alert>
      {prefs ? (
        <>
          {Object.entries(labels).map(([key, label]) => (
            <label className="between setting-row" key={key}>
              {label}
              <input
                type="checkbox"
                checked={prefs[key]}
                onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })}
              />
            </label>
          ))}
          {prefs.profile && (
            <Select
              label="Explanation style"
              value={prefs.style}
              onChange={(e) => setPrefs({ ...prefs, style: e.target.value })}
            >
              {['Concise', 'Step by step', 'In depth'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
          )}
          <p className="help">
            Google may review and use unpaid Gemini inputs and outputs to improve its products. Keep
            personal, financial and confidential details out.{' '}
            <a href="https://ai.google.dev/gemini-api/terms" rel="noreferrer" target="_blank">
              Read Google’s terms
            </a>
          </p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await request('/ai/preferences', 'PATCH', prefs)
                  notify('AI privacy saved')
                  await saved?.(prefs)
                })
              }
            >
              Save AI privacy
            </button>
          </div>
        </>
      ) : (
        busy && <Busy />
      )}
    </div>
  )
}

export function ChooseContext({ meta, selection, apply, close, hasChat, privacy }) {
  const { request } = useSpace()
  const [next, setNext] = useState(selection)
  const [notes, setNotes] = useState([])
  const { busy, error, run } = useAction()
  useEffect(() => {
    if (next.share.includes('notes'))
      run(async () => setNotes((await request('/notes')).notes.filter((n) => !n.archived)))
  }, [next.share.includes('notes'), request])
  return (
    <Dialog title="Add context" close={close}>
      <div className="stack">
        <p className="help">
          Only checked items go into your next request. You’ll see the exact text before sending.
        </p>
        {Object.entries(labels).map(([key, label]) => (
          <label key={key} className="between setting-row">
            <span>
              {label}
              {!meta.preferences[key] && <small className="ai-off">Off</small>}
            </span>
            <input
              type="checkbox"
              aria-label={label}
              checked={next.share.includes(key)}
              disabled={!meta.preferences[key]}
              onChange={(e) =>
                setNext({
                  ...next,
                  share: e.target.checked ? [...next.share, key] : next.share.filter((k) => k !== key),
                  noteId: key === 'notes' ? undefined : next.noteId,
                })
              }
            />
          </label>
        ))}
        {next.share.includes('notes') && (
          <Select
            label="Selected note"
            value={next.noteId || ''}
            onChange={(e) => setNext({ ...next, noteId: e.target.value })}
          >
            <option value="">Choose an unarchived note</option>
            {notes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </Select>
        )}
        {hasChat && (
          <label className="between setting-row">
            Last two prompt-only exchanges
            <input
              type="checkbox"
              checked={!!next.recent}
              onChange={(e) => setNext({ ...next, recent: e.target.checked })}
            />
          </label>
        )}
        <Alert>{error}</Alert>
        <div className="between wrap">
          <button className="text-link" onClick={privacy}>
            AI privacy settings
          </button>
          <button
            className="primary"
            disabled={busy || (next.share.includes('notes') && !next.noteId)}
            onClick={() => apply(next)}
          >
            Use selection
          </button>
        </div>
      </div>
    </Dialog>
  )
}
export function Consent({ review, send, close }) {
  const { live, preview } = review
  return (
    <Dialog title={live ? 'Review before sending' : 'Review selected context'} close={close}>
      <div className="stack">
        <p className="help">
          {live
            ? 'Google may use unpaid requests for product improvement and human review. Send only non-personal, non-confidential information.'
            : 'This runs locally. Nothing is sent to Google.'}
        </p>
        <pre className="ai-preview">{JSON.stringify(preview.input, null, 2)}</pre>
        <p className="help">
          Responses are saved to your private AI history in this workspace. You can delete a chat at any
          time.
        </p>
        <div className="actions">
          <button className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" onClick={send}>
            {live ? 'Send to Gemini' : 'Continue locally'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
