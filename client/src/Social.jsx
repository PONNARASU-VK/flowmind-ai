import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { Session } from './main'
import { api } from './api'

const Social = createContext(null)
export const useSocial = () => useContext(Social)
const initial = {
  friends: [],
  received: [],
  sent: [],
  blocked: [],
  invites: [],
  conversations: [],
  preferences: {},
  unread: 0,
}

export function SocialProvider({ children }) {
  const { csrf } = useContext(Session)
  const socket = useMemo(() => io({ autoConnect: false, auth: { csrf }, forceNew: true }), [csrf])
  const [connected, setConnected] = useState(false)
  const [summary, setSummary] = useState()
  const [error, setError] = useState('')
  const serial = useRef(0)
  const reload = useCallback(async () => {
    const generation = ++serial.current
    try {
      const data = await api('/social')
      if (generation === serial.current) {
        setSummary(data)
        setError('')
      }
    } catch (e) {
      if (generation === serial.current) setError(e.message)
    }
  }, [])
  useEffect(() => {
    let timer
    const sync = () => {
      clearTimeout(timer)
      timer = setTimeout(reload, 70)
    }
    const connected = () => {
      setConnected(true)
      sync()
    }
    const lost = (reason) => {
      setConnected(false)
      if (reason === 'io server disconnect') window.dispatchEvent(new Event('signed-out'))
    }
    const failed = (e) => {
      if (e.message === 'Sign in again.') window.dispatchEvent(new Event('signed-out'))
    }
    const retry = () => {
      if (!socket.connected) socket.connect()
      sync()
    }
    socket.on('connect', connected).on('disconnect', lost).on('connect_error', failed).on('sync', sync)
    socket.connect()
    reload()
    window.addEventListener('focus', retry)
    window.addEventListener('online', retry)
    return () => {
      clearTimeout(timer)
      serial.current++
      window.removeEventListener('focus', retry)
      window.removeEventListener('online', retry)
      socket.off().disconnect()
    }
  }, [socket, reload])
  const mutate = useCallback(
    async (path, method, data = {}) => {
      const response = await api(path, method, data)
      await reload()
      return response
    },
    [reload]
  )
  return (
    <Social.Provider
      value={{ socket, connected, social: summary || initial, ready: !!summary, error, reload, mutate }}
    >
      {children}
    </Social.Provider>
  )
}

export function useLiveEvent(event, callback) {
  const { socket } = useSocial()
  const fn = useRef(callback)
  fn.current = callback
  useEffect(() => {
    const handle = (...args) => fn.current(...args)
    socket.on(event, handle)
    return () => {
      socket.off(event, handle)
    }
  }, [socket, event])
}

// Join before catching up so updates during the initial fetch are not lost.
export function useRoom(kind, id, catchUp) {
  const { socket, connected } = useSocial()
  const fn = useRef(catchUp)
  fn.current = catchUp
  useEffect(() => {
    if (!connected || !id) return
    let active = true
    socket.emit('subscribe', { kind, id }, () => {
      if (active) fn.current()
    })
    return () => {
      active = false
      if (socket.connected) socket.emit('unsubscribe', { kind, id })
    }
  }, [socket, connected, kind, id])
}

export function useWorkspaceUpdates(callback) {
  const timer = useRef()
  const fn = useRef(callback)
  fn.current = callback
  function schedule() {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => fn.current(), 120)
  }
  useLiveEvent('workspace:changed', schedule)
  useLiveEvent('permissions', schedule)
  useLiveEvent('connect', schedule)
  useEffect(() => () => clearTimeout(timer.current), [])
}
