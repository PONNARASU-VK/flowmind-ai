import { useState, useContext, useLayoutEffect } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AtSign, UserRound, Mail, ArrowRight, MailCheck } from 'lucide-react'
import { Brand, Field, Password, Alert, Busy } from '../components/UI'
import Turnstile from '../components/Turnstile'
import { Session } from '../main'
import { api } from '../api'

const copy = {
  login: ['Welcome back', 'Sign in to your FlowMind AI workspace.', 'Sign in'],
  register: ['Create an account', 'Start with a private workspace.', 'Create account'],
  forgot: ['Reset password', 'Enter your email to request a single-use link.', 'Send reset link'],
  reset: ['New password', 'Choose a new password for your account.', 'Change password'],
  verify: ['Confirm your email', 'Verify this address to open your private workspace.', 'Verify email'],
  'check-email': ['Check your inbox', '', 'Resend link'],
}
export default function Auth({ mode }) {
  const { localMail, turnstile, setSession, refresh, notify } = useContext(Session)
  const { state, hash } = useLocation()
  const navigate = useNavigate()
  const [email, setEmail] = useState(state?.email || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [preview, setPreview] = useState(state?.preview)
  const [turnstileToken, setTurnstileToken] = useState('')
  const [attempt, setAttempt] = useState(0)
  const signup = mode === 'register',
    login = mode === 'login',
    check = mode === 'check-email',
    reset = mode === 'reset'
  const recovery = state?.recovery
  const [heading, description, action] = copy[mode]
  const [token] = useState(() => hash.slice(1))
  const invalid = (reset || mode === 'verify') && !/^[a-f0-9]{64}$/.test(token)
  const endpoint = check ? (recovery ? 'forgot' : 'resend') : mode
  const needsCheck =
    turnstile &&
    !invalid &&
    mode !== 'verify' &&
    !(check && preview) &&
    (!login || turnstile.loginRequired)

  useLayoutEffect(() => {
    // Keep a recovery token out of the URL before loading the challenge script.
    if (reset && needsCheck && hash)
      window.history.replaceState(window.history.state, '', window.location.pathname)
  }, [reset, needsCheck, hash])

  async function submit(e) {
    e.preventDefault()
    if (busy || (needsCheck && !turnstileToken)) return
    const form = Object.fromEntries(new FormData(e.currentTarget))
    const post = (data) => api('/auth/' + endpoint, 'POST', data, { turnstileToken })
    setError(null)
    setBusy(true)
    try {
      if (login || mode === 'verify') {
        const data = await post(
          login ? { email, password: form.password, remember: !!form.remember } : { token }
        )
        setSession(data)
        navigate('/', { replace: true })
        if (!login) notify('Email verified. Welcome to FlowMind AI.')
      } else if (reset) {
        if (form.password !== form.confirm) throw Error('The passwords do not match.')
        await post({ password: form.password, token })
        await refresh(true)
        navigate('/login', { replace: true })
        notify('Password changed. Sign in with your new password.')
      } else if (check) {
        await post({ email })
        setPreview(null)
        notify('Request received. Check your inbox.')
      } else {
        const data = await post(signup ? form : { email })
        if (signup && localMail && email.trim().toLowerCase().endsWith('.test') && !data.preview)
          throw Error('That test username or email is taken. Sign in or try another combination.')
        navigate('/check-email', { state: { email, recovery: !signup, preview: data.preview } })
      }
    } catch (err) {
      if (login && err.turnstileRequired && turnstile)
        setSession((current) => ({
          ...current,
          turnstile: { ...turnstile, loginRequired: true },
        }))
      setError(err)
    } finally {
      if (needsCheck) {
        setTurnstileToken('')
        setAttempt((value) => value + 1)
      }
      setBusy(false)
    }
  }
  return (
    <main className="auth">
      <section className="identity" aria-label="FlowMind AI">
        <Brand />
        <div className="tagline">
          Think smarter.
          <br />
          Work together.
          <br />
          Get things done.
        </div>
        <img className="signin-art" src="/signin.svg" alt="" />
      </section>
      <section className="auth-content">
        <div className="auth-inner">
          {check && <MailCheck className="mail-check" size={42} />}
          <h1>{heading}</h1>
          <p className="subtitle">
            {check
              ? recovery
                ? 'If this address belongs to a verified account, a reset link will be sent. It expires in 30 minutes.'
                : 'If registration was successful, use the link sent to your address within 24 hours. Already registered? Sign in instead.'
              : description}
          </p>
          <form onSubmit={submit} className="stack">
            {signup && (
              <div className="pair">
                <Field
                  icon={UserRound}
                  label="Full name"
                  name="fullName"
                  placeholder="Aarav Mehta"
                  maxLength={70}
                  required
                  autoComplete="name"
                />
                <Field
                  icon={AtSign}
                  label="Username"
                  name="username"
                  placeholder="aarav"
                  pattern="[a-zA-Z0-9_]{3,24}"
                  title="3 to 24 letters, numbers or underscores"
                  maxLength={24}
                  required
                  autoComplete="username"
                />
              </div>
            )}
            {(signup || login || mode === 'forgot' || (check && !preview)) && (
              <Field
                label="Email address"
                name="email"
                icon={Mail}
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={254}
              />
            )}
            {(signup || login || reset) && (
              <Password current={login} label={reset ? 'New password' : 'Password'} />
            )}
            {reset && <Password name="confirm" label="Confirm new password" />}
            {login && (
              <div className="between remember">
                <label className="inline">
                  <input type="checkbox" name="remember" />
                  Remember me
                </label>
                <Link to="/forgot" state={{ email }}>
                  Forgot password?
                </Link>
              </div>
            )}
            {(signup || reset) && <p className="help">Use 12 or more characters.</p>}
            <Alert>{invalid ? 'This link is invalid or incomplete.' : error?.message}</Alert>
            {error?.unverified && (
              <Link to="/check-email" state={{ email }}>
                Request a new verification link
              </Link>
            )}
            {needsCheck && (
              <Turnstile
                key={attempt}
                config={turnstile}
                action={endpoint}
                onToken={setTurnstileToken}
              />
            )}
            {check && preview ? (
              <Link to={preview} replace className="primary">
                Open test verification link <ArrowRight size={20} />
              </Link>
            ) : (
              !invalid && (
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || (needsCheck && !turnstileToken)}
                >
                  {busy ? (
                    <Busy />
                  ) : (
                    <>
                      {action} <ArrowRight size={20} />
                    </>
                  )}
                </button>
              )
            )}
          </form>
          {(invalid || error) && (reset || mode === 'verify') && (
            <p className="auth-link">
              <Link to={reset ? '/forgot' : '/check-email'}>Request another link</Link>
            </p>
          )}
          <p className="auth-link">
            {login ? 'New to FlowMind AI? ' : signup ? 'Already registered? ' : ''}
            <Link to={login ? '/register' : '/login'}>{login ? 'Create an account' : 'Sign in'}</Link>
          </p>
          {signup && (
            <p className="hint">
              <MailCheck size={20} />
              {localMail
                ? 'Local preview. Use an address ending in .test to verify in this browser.'
                : 'Check your inbox to verify your address after signing up.'}
            </p>
          )}
          {localMail && ((check && !preview) || mode === 'forgot') && (
            <p className="hint">
              Local preview uses a private development mailbox. Run npm run mail in the project folder
              to read captured links.
            </p>
          )}
        </div>
      </section>
    </main>
  )
}
