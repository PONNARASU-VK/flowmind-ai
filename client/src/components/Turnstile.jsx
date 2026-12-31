import { useEffect, useRef, useState } from 'react'

let loading
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      const timer = setTimeout(fail, 15000)
      function fail() {
        clearTimeout(timer)
        script.remove()
        loading = null
        reject(Error('Turnstile did not load'))
      }
      script.onerror = fail
      script.onload = () => {
        clearTimeout(timer)
        if (window.turnstile) resolve(window.turnstile)
        else fail()
      }
      document.head.append(script)
    })
  }
  return loading
}

export default function Turnstile({ config, action, onToken }) {
  const container = useRef(null)
  const [failed, setFailed] = useState(false)
  const [size, setSize] = useState(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setSize(entry.contentRect.width < 300 ? 'compact' : 'flexible')
    })
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!size) return
    let disposed = false
    let widget
    function fail() {
      if (!disposed) {
        onToken('')
        setFailed(true)
      }
      return true
    }
    onToken('')
    setFailed(false)
    loadTurnstile()
      .then((api) => {
        if (disposed) return
        widget = api.render(container.current, {
          sitekey: config.siteKey,
          action,
          theme: 'dark',
          size,
          retry: 'never',
          'response-field': false,
          callback: (value) => {
            if (!disposed) {
              setFailed(false)
              onToken(value)
            }
          },
          'expired-callback': () => {
            if (!disposed) onToken('')
          },
          'timeout-callback': fail,
          'error-callback': fail,
          'unsupported-callback': fail,
        })
      })
      .catch(fail)
    return () => {
      disposed = true
      if (widget != null) window.turnstile.remove(widget)
    }
  }, [action, config.siteKey, size, attempt, onToken])

  return (
    <div className="security-check" role="group" aria-label="Security check">
      <div ref={container} />
      {failed && (
        <p role="alert">
          Couldn’t complete the security check.{' '}
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </p>
      )}
      {config.testing && <p>Turnstile test mode · Bot protection is off.</p>}
    </div>
  )
}
