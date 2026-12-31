// Only remember permission for the exact prompt-only payload on this browser.
export function plainChat({ live, data, preview }) {
  const input = preview?.input
  return Boolean(
    live &&
    data.kind === 'chat' &&
    !data.share?.length &&
    !data.recent &&
    !data.targetId &&
    input?.kind === 'chat' &&
    input.prompt === data.prompt &&
    typeof input.prompt === 'string' &&
    Object.keys(input).length === 3 &&
    input.context &&
    Object.keys(input.context).length === 0
  )
}

export function chatConsent(user, space, value) {
  if (!user?.id || !space?.id) return false
  const key = 'flowmind:gemini:plain:v1:' + JSON.stringify([user.id, space.id])
  try {
    if (value === true) localStorage.setItem(key, 'yes')
    if (value === false) localStorage.removeItem(key)
    return localStorage.getItem(key) === 'yes'
  } catch {
    return false
  }
}
