import { useCallback, useEffect, useRef, useState } from 'react'
import { request } from './client'

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return 'Нет связи с сервером. Проверьте подключение и повторите.'
  return error instanceof Error ? error.message : 'Операцию не удалось выполнить.'
}

export function useResource<T>(path: string | null, interval?: number, fetchResource = request<T>) {
  const [snapshot, setSnapshot] = useState<{ path: string; data?: T; error?: string }>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])
  const reload = useCallback(() => { setSnapshot(undefined); refresh() }, [refresh])

  const update = useCallback((transform: (data: T) => T) => {
    setSnapshot((previous) => previous?.path === path && previous.data !== undefined
      ? { ...previous, data: transform(previous.data) } : previous)
  }, [path])

  useEffect(() => {
    if (path === null) return
    const activePath = path
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined

    async function load() {
      try {
        const data = await fetchResource(activePath, { signal: controller.signal })
        if (!controller.signal.aborted) setSnapshot({ path: activePath, data })
      } catch (error) {
        if (!controller.signal.aborted) {
          setSnapshot((previous) => ({
            path: activePath,
            data: previous?.path === activePath ? previous.data : undefined,
            error: errorMessage(error),
          }))
        }
      } finally {
        if (interval && !controller.signal.aborted) timer = setTimeout(load, interval)
      }
    }

    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [path, interval, revision, fetchResource])

  const current = snapshot?.path === path ? snapshot : undefined
  return { data: current?.data, error: current?.error, loading: path !== null && !current, refresh, reload, update }
}

export function useAction() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const running = useRef(false)

  async function run(action: () => Promise<unknown>) {
    if (running.current) return false
    running.current = true
    setPending(true)
    setError(undefined)
    try {
      await action()
      return true
    } catch (error) {
      setError(errorMessage(error))
      return false
    } finally {
      running.current = false
      setPending(false)
    }
  }
  return { pending, error, run, clear: () => setError(undefined) }
}
