import { api } from '../api'
import { useSpace } from '../Space'
import { Dialog, Alert } from './UI'
import { Select, useAction } from './Tools'
export const reasons = {
  spam: 'Spam',
  harassment: 'Harassment',
  impersonation: 'Impersonation',
  other: 'Other',
}
export default function Report({ person, close }) {
  const { busy, error, run } = useAction()
  const { notify } = useSpace()
  return (
    <Dialog title={'Report @' + person.username} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const fields = Object.fromEntries(new FormData(e.currentTarget))
          run(async () => {
            await api('/reports', 'POST', { ...fields, subject: person.id })
            notify('Report submitted for review.')
            close()
          })
        }}
      >
        <p className="help">
          Moderators receive the username you report, the reason and your description. No conversation
          or message is attached.
        </p>
        <Select label="Reason" name="category" values={reasons} />
        <label className="field">
          <span>What happened?</span>
          <textarea
            name="details"
            placeholder="Describe the issue without private details."
            minLength={5}
            maxLength={1200}
            rows={5}
            required
          />
        </label>
        <Alert>{error}</Alert>
        <button className="primary" disabled={busy}>
          Submit report
        </button>
      </form>
    </Dialog>
  )
}
