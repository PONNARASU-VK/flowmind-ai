import { useEffect, useState, memo } from 'react'
import { DateTime } from 'luxon'
import {
  Play,
  Pause,
  RotateCcw,
  SlidersHorizontal,
  BellOff,
  Bell,
  CircleCheckBig,
  ChevronDown,
  CircleDot,
  Coffee,
} from 'lucide-react'
import { useSpace } from '../Space'
import { PageTitle, Tabs, useAction } from '../components/Tools'
import { Dialog, Alert, Field } from '../components/UI'
import { duration, useRecords } from '../components/Progress'

const modes = { focus: 'Focus', short: 'Short break', long: 'Long break' }
const defaults = { focus: 25, short: 5, long: 15, quiet: true }
function settings(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key))
    if (
      typeof data?.quiet === 'boolean' &&
      Object.keys(modes).every((k) => Number.isInteger(data[k]) && data[k] > 0 && data[k] <= 180)
    )
      return data
  } catch {}
  return defaults
}
function Preferences({ prefs, save, close }) {
  return (
    <Dialog title="Timer settings" close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          save({
            focus: Number(f.get('focus')),
            short: Number(f.get('short')),
            long: Number(f.get('long')),
            quiet: f.has('quiet'),
          })
        }}
      >
        <p className="help">
          Choose 1–180 minutes for each timer. Changes apply to new sessions on this device.
        </p>
        {Object.entries(modes).map(([key, label]) => (
          <Field
            key={key}
            type="number"
            min="1"
            max="180"
            required
            name={key}
            defaultValue={prefs[key]}
            label={label + ' minutes'}
          />
        ))}
        <label className="inline">
          <input type="checkbox" name="quiet" defaultChecked={prefs.quiet} />
          Hide reminders and badges while focusing
        </label>
        <button className="primary">Save settings</button>
      </form>
    </Dialog>
  )
}
const Waves = memo(function Waves() {
  return (
    <svg
      className="pm-waves"
      aria-hidden="true"
      viewBox="0 0 1000 320"
      preserveAspectRatio="none"
      fill="none"
      stroke="currentColor"
    >
      {Array.from({ length: 52 }, (_, i) => (
        <path
          key={i}
          opacity={0.12 + 0.004 * i}
          strokeWidth=".85"
          d={`M-20 ${108 + i * 2.3} C140 ${315 + i * 1.3} 168 ${-118 + i * 3} 302 ${103 + i * 2.1} S506 ${390 - i * 4} 610 ${165 - i * 0.8} S730 ${7 + i * 7.2} 815 ${168 + i * 2.3} S950 ${40 - i * 1.3} 1040 ${114 + i * 2.4}`}
        />
      ))}
    </svg>
  )
})
const ticks = Array.from({ length: 120 }, (_, i) => (
  <line
    key={i}
    x1="180"
    y1="6"
    x2="180"
    y2={i % 5 === 0 ? 23 : 18}
    transform={'rotate(' + i * 3 + ' 180 180)'}
  />
))
function Dial({ ms, total, label, state, round }) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  const digits = (n) => String(n).padStart(2, '0')
  const progress = Math.max(0, Math.min(1, 1 - ms / total))
  return (
    <div className="pm-stage">
      <Waves />
      <div className="pm-dial">
        <svg
          viewBox="0 0 360 360"
          aria-hidden="true"
          stroke="var(--weak)"
          strokeWidth="2.6"
          strokeLinecap="round"
        >
          {ticks}
        </svg>
        <svg
          viewBox="0 0 360 360"
          className="pm-arc"
          style={{ '--sweep': progress + 'turn' }}
          aria-hidden="true"
          stroke="var(--accent)"
          strokeWidth="2.6"
          strokeLinecap="round"
        >
          {ticks}
        </svg>
        <div>
          <div className="pm-label">{label === 'Focus' ? 'Session ' + round + ' / 4' : label}</div>
          <div role="timer" aria-label="Time remaining" className={seconds >= 6000 ? 'pm-wide' : ''}>
            {digits(Math.floor(seconds / 60))}:{digits(seconds % 60)}
          </div>
          <div className="inline green">
            <CircleDot size={14} />
            {state}
          </div>
        </div>
      </div>
    </div>
  )
}

function History({ zone, first }) {
  const { request } = useSpace()
  const { busy, run, error } = useAction()
  const [extra, setExtra] = useState([])
  const [more, setMore] = useState(first.more)
  const rows = [...first.history, ...extra]
  const finished = rows.filter((r) => ['completed', 'reset'].includes(r.state))
  async function load() {
    const next = await request('/focus?before=' + rows.at(-1).id)
    setExtra([...extra, ...next.history])
    setMore(next.more)
  }
  return (
    <section className="pm-history">
      <h3>Session history</h3>
      <p className="help">
        Your private sessions in this workspace. Breaks don’t count toward focus time.
      </p>
      {!finished.length && <p className="subline">Finished and reset timers will appear here.</p>}
      {finished.map((row) => (
        <div className="pm-history-row" key={row.id}>
          {row.mode === 'focus' ? <CircleCheckBig size={19} /> : <Coffee size={19} />}
          <div>
            <b>{row.title || modes[row.mode]}</b>
            <small>
              {DateTime.fromMillis(row.started, { zone }).toFormat('d LLL yyyy, h:mm a')} ·{' '}
              {row.state === 'completed' ? 'Completed' : 'Reset'}
            </small>
          </div>
          <b>{duration(row.elapsed)}</b>
        </div>
      ))}
      <Alert>{error}</Alert>
      {more && (
        <button className="secondary" disabled={busy} onClick={() => run(load)}>
          Earlier sessions
        </button>
      )}
    </section>
  )
}

export default function Focus({ controls }) {
  const { focus, receivedAt, user, activeTasks, spaces, switchTo, change, notify } = useSpace()
  const { data, status } = useRecords('/focus')
  const current = focus.current
  const { run, busy, error, setError } = useAction()
  const storage = 'timer-settings:' + user.id
  const [prefs, setPrefs] = useState(() => settings(storage))
  const [settingsOpen, showSettings] = useState(false)
  const [selected, setSelected] = useState()
  const [task, setTask] = useState('')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (current?.state !== 'running') return
    const tick = () => setNow(Date.now())
    tick()
    const timer = setInterval(tick, 250)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [current])
  const tasks = activeTasks.filter((t) => !t.completed_at)
  const chosen = tasks.find((t) => t.id === task)
  const other = spaces.find((s) => s.id === focus.other)
  const mode = current?.mode || selected || 'focus'
  const running = current?.state === 'running'
  const delta = running ? Math.max(0, now - receivedAt) : 0
  const total = (current?.duration || prefs[mode]) * 60000
  const elapsed = Math.min(total, (current?.elapsed || 0) + delta)
  const liveToday = focus.elapsed + (current?.mode === 'focus' ? elapsed - current.elapsed : 0)
  const quiet = current?.quiet ?? prefs.quiet
  const last = data?.history[0]
  const complete =
    !current &&
    !selected &&
    last?.state === 'completed' &&
    DateTime.fromMillis(last.end, { zone: user.timezone }).hasSame(
      DateTime.fromMillis(focus.now, { zone: user.timezone }),
      'day'
    )
  const round = (focus.completed % 4) + 1
  const nextRound = complete && last.mode === 'focus' ? focus.completed : focus.completed + 1
  const nextBreak = nextRound > 0 && nextRound % 4 === 0 ? 'long' : 'short'
  const suggested = last?.mode === 'focus' ? nextBreak : 'focus'
  function save(next) {
    setPrefs(next)
    showSettings(false)
    try {
      localStorage.setItem(storage, JSON.stringify(next))
    } catch {
      notify('Settings saved for this page only.')
    }
  }
  function update(action) {
    run(async () => {
      if (current) await change('/focus/' + current.id, 'PATCH', { version: current.version, action })
      else
        await change('/focus', 'POST', {
          mode,
          duration: prefs[mode],
          taskId: mode === 'focus' ? chosen?.id || null : null,
          quiet: prefs.quiet,
        })
      setSelected(action === 'reset' ? mode : null)
    })
  }
  const action = running
    ? 'Pause'
    : current
      ? 'Resume'
      : mode === 'focus'
        ? 'Start focus'
        : 'Start break'
  const label = running ? (mode === 'focus' ? 'Focusing' : 'On a break') : current ? 'Paused' : 'Ready'
  return (
    <>
      <header className="bar">{controls}</header>
      <div className="canvas pm-canvas pm-focus">
        <PageTitle title="Focus mode">
          {mode === 'focus' && !other && (
            <button
              className="inline pm-quiet"
              aria-pressed={quiet}
              disabled={busy}
              title="Hide in-app reminders and navigation badges during a running focus timer"
              onClick={() => (current ? update('quiet') : save({ ...prefs, quiet: !quiet }))}
            >
              {quiet ? <BellOff size={17} /> : <Bell size={17} />}
              {quiet ? (running ? 'Notifications paused' : 'Quiet focus on') : 'Quiet focus off'}
            </button>
          )}
        </PageTitle>
        <Alert>{error}</Alert>
        {other ? (
          <div className="empty">
            <h3>Your timer is in {other.name}</h3>
            <button className="secondary" onClick={() => switchTo(other.id)}>
              Return to timer
            </button>
          </div>
        ) : (
          <>
            <Tabs
              value={mode}
              options={Object.entries(modes)}
              set={(m) => {
                if (current && m !== mode) {
                  setError('Finish or reset your current timer before switching modes.')
                  return
                }
                setError('')
                setSelected(m)
              }}
            />
            <Dial ms={total - elapsed} total={total} label={modes[mode]} state={label} round={round} />
            {mode === 'focus' ? (
              current ? (
                <div className="pm-task">
                  <CircleCheckBig size={17} />
                  {current.title || 'Independent focus'}
                </div>
              ) : (
                <div className="pm-task">
                  <CircleCheckBig size={17} />
                  <span>{chosen?.title || 'Choose a task'}</span>
                  <ChevronDown size={16} />
                  <select
                    aria-label="Link a task"
                    value={chosen?.id || ''}
                    onChange={(e) => setTask(e.target.value)}
                  >
                    <option value="">Independent focus</option>
                    {tasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                </div>
              )
            ) : (
              <div className="pm-task">
                <Coffee size={18} />
                Time to recharge
              </div>
            )}
            <div className="inline pm-controls">
              <button
                className="icon"
                disabled={busy || !current}
                aria-label="Reset timer"
                title="Reset timer"
                onClick={() => update('reset')}
              >
                <RotateCcw size={19} />
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => update(running ? 'pause' : current ? 'resume' : 'start')}
              >
                {running ? (
                  <Pause size={17} fill="currentColor" />
                ) : (
                  <Play size={17} fill="currentColor" />
                )}
                {action}
              </button>
              <button
                className="icon"
                aria-label="Timer settings"
                title="Timer settings"
                onClick={() => showSettings(true)}
              >
                <SlidersHorizontal size={19} />
              </button>
            </div>
            {complete && (
              <div className="inline wrap pm-suggest" role="status">
                {modes[last.mode]} complete{' '}
                <button className="text-link" onClick={() => setSelected(suggested)}>
                  Next up · {modes[suggested]} ({prefs[suggested]} min)
                </button>
              </div>
            )}
          </>
        )}
        <div className="pm-totals">
          <div>
            <span className="pm-label">Focused today</span>
            <strong>{duration(liveToday)}</strong>
          </div>
          <div>
            <span className="pm-label">Completed</span>
            <strong>
              {focus.completed} {focus.completed === 1 ? 'session' : 'sessions'}
            </strong>
          </div>
          <div>
            <span className="pm-label">Next break</span>
            <strong>{prefs[nextBreak]} min</strong>
          </div>
        </div>
        {status || <History first={data} key={last?.id} zone={user.timezone} />}
      </div>
      {settingsOpen && <Preferences prefs={prefs} save={save} close={() => showSettings(false)} />}
    </>
  )
}
