import { useState, useRef, useLayoutEffect, useId } from 'react'
import { CircleAlert, Eye, EyeOff, LoaderCircle, LockKeyhole, X } from 'lucide-react'

export function Brand() {
  return (
    <div className="brand">
      <img src="/brand.svg" width="36" height="36" alt="" />
      FlowMind AI
    </div>
  )
}
export const initialsOf = (user) =>
  user.fullName
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => Array.from(w)[0])
    .join('')
    .toUpperCase()
export function Avatar({ user, choice = user.avatar, decorative = true }) {
  return (
    <span aria-hidden={decorative} className={'avatar ' + choice}>
      {choice === 'initials' ? initialsOf(user) : <img alt="" src={'/' + choice + '.svg'} />}
    </span>
  )
}
export function Alert({ children }) {
  return children ? (
    <div role="alert" className="alert">
      <CircleAlert size={19} />
      {children}
    </div>
  ) : null
}
export function Busy() {
  return <LoaderCircle className="spin" size={19} aria-label="Working" />
}
export function Field({ label, icon: Icon, children, ...props }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="input">
        {Icon && <Icon size={19} />}
        <input id={id} {...props} />
        {children}
      </div>
    </div>
  )
}
export function Password({ label = 'Password', current = false, name = 'password', ...props }) {
  const [visible, setVisible] = useState(false)
  return (
    <Field
      icon={LockKeyhole}
      label={label}
      name={name}
      required
      type={visible ? 'text' : 'password'}
      minLength={current ? 1 : 12}
      autoComplete={current ? 'current-password' : 'new-password'}
      placeholder="••••••••••••"
      {...props}
    >
      <button
        className="icon muted"
        type="button"
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? <EyeOff size={19} /> : <Eye size={19} />}
      </button>
    </Field>
  )
}
export function Dialog({ title, close, children }) {
  const ref = useRef()
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialog-inner">
        <div className="between">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon" aria-label="Close" onClick={close}>
            <X size={22} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
