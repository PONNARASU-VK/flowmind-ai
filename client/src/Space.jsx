import { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react'
import { useWorkspaceUpdates, useRoom, useLiveEvent } from './Social'
import { api } from './api'
import { Session } from './main'
import { Alert, Busy } from './components/UI'

const Space = createContext(null)
export const useSpace = () => useContext(Space)

export function SpaceProvider({ children }) {
  const { user, notify } = useContext(Session)
  const storage = 'workspace:' + user.id
  const [current, setCurrent] = useState(() => sessionStorage.getItem(storage))
  const [bundle, setBundle] = useState()
  const [error, setError] = useState('')
  const serial = useRef(0)
  const desired = useRef(current)
  const refresh = useCallback(
    async (target) => {
      if (target) desired.current = target
      const generation = ++serial.current
      try {
        const directory = await api('/workspaces')
        if (serial.current !== generation) return
        const selected =
          directory.spaces.find((row) => row.id === desired.current) || directory.spaces[0]
        if (!selected) throw Error('No workspace available. Please sign in again.')
        const plan = await api('/plan', 'GET', undefined, { space: selected.id })
        if (serial.current !== generation) return
        sessionStorage.setItem(storage, selected.id)
        desired.current = selected.id
        setCurrent(selected.id)
        setBundle({ ...directory, ...plan, receivedAt: Date.now() })
        setError('')
      } catch (e) {
        if (serial.current === generation) {
          if (e.status === 403) setBundle(null)
          setError(e.message)
        }
      }
    },
    [storage]
  )
  useEffect(() => {
    const update = () => refresh()
    update()
    window.addEventListener('focus', update)
    window.addEventListener('online', update)
    return () => {
      serial.current++
      window.removeEventListener('focus', update)
      window.removeEventListener('online', update)
    }
  }, [refresh])
  useWorkspaceUpdates(() => refresh())
  useRoom('workspace', current, () => refresh())
  useLiveEvent('directory', () => refresh())
  const request = useCallback(
    (path, method, data) => api(path, method, data, { space: current }),
    [current]
  )
  async function change(path, method, data) {
    try {
      const result = await request(path, method, data)
      await refresh(result?.spaceId || result?.space?.id)
      return result
    } catch (e) {
      if (e.status === 409 || e.status === 403) await refresh()
      throw e
    }
  }
  async function switchTo(key) {
    if (key === current) return
    setBundle(null)
    await refresh(key)
  }
  const alert = error && (
    <div className="between sync-error">
      <Alert>{error}</Alert>
      <button className="secondary" onClick={() => refresh()}>
        Retry
      </button>
    </div>
  )
  if (!bundle) return <main className="waiting">{alert || <Busy />}</main>
  const { space, projects, tasks } = bundle
  const activeProjects = projects.filter((p) => !p.archived)
  const available = new Set(activeProjects.map((p) => p.id))
  const activeTasks = tasks.filter((t) => !t.archived && (!t.project_id || available.has(t.project_id)))
  const canEdit = space.role !== 'viewer'
  const canManage = space.kind !== 'personal' && ['owner', 'admin'].includes(space.role)
  return (
    <Space.Provider
      key={space.id}
      value={{
        ...bundle,
        activeTasks,
        activeProjects,
        canEdit,
        canManage,
        request,
        change,
        refresh,
        switchTo,
        notify,
        user,
      }}
    >
      {alert}
      {children}
    </Space.Provider>
  )
}
