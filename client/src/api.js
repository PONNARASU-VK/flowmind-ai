let csrf
export async function api(path, method = 'GET', data, { signal, turnstileToken, space, onDelta } = {}) {
  const headers = method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }
  if (turnstileToken) headers['X-Turnstile-Token'] = turnstileToken
  if (space) headers['X-Workspace-Id'] = space
  let res
  try {
    res = await fetch('/api' + path, {
      method,
      headers,
      signal: signal || (method === 'GET' ? AbortSignal.timeout(75000) : undefined),
      body: JSON.stringify(data),
      credentials: 'same-origin',
    })
  } catch (e) {
    if (e.name === 'TimeoutError') throw Error('The server took too long to respond. Please try again.')
    if (e.name === 'AbortError') throw e
    throw Error('Connection lost. Check your network and try again.')
  }
  if (res.ok && onDelta && res.headers.get('content-type')?.includes('application/x-ndjson')) {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += value
        const lines = buffer.split('\n')
        buffer = lines.pop()
        for (const line of lines) {
          if (!line.trim()) continue
          const part = JSON.parse(line)
          if (part.error) throw Error(part.error)
          if (part.delta) onDelta(part.delta)
          if (part.done) return part.done
        }
      }
      throw Error('Response interrupted. Check your history before retrying.')
    } finally {
      reader.releaseLock()
    }
  }
  if (res.status === 204) return
  const result = await res.json().catch(() => null)
  if (!res.ok || !result) {
    if (res.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('signed-out'))
    const err = new Error(result?.error || 'The server is unavailable. Try again shortly.')
    err.status = res.status
    err.unverified = result?.unverified
    err.turnstileRequired = result?.turnstileRequired
    throw err
  }
  if (result.csrf) csrf = result.csrf
  return result
}
