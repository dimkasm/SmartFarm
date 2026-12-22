import { endSession, expireSessionIfNeeded, getSession } from './session'

export const isDemo = import.meta.env.DEV && import.meta.env.VITE_DATA_SOURCE === 'demo'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfter?: number

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

export function endpoint(path: string, params: Record<string, string | number | undefined>) {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(name, String(value))
  }
  return search.size ? `${path}?${search}` : path
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const publicRoute = path === '/auth/login' || path === '/health'
  expireSessionIfNeeded()
  const current = getSession()
  const session = !publicRoute && current.status === 'signed-in' ? current : undefined
  if (!publicRoute && !session) throw new ApiError(401, 'UNAUTHORIZED', 'Войдите, чтобы продолжить.')

  const headers = new Headers(init?.headers)
  headers.set('Accept', 'application/json')
  if (init?.body) headers.set('Content-Type', 'application/json')
  if (session) headers.set('Authorization', `Bearer ${session.token}`)
  else headers.delete('Authorization')

  const signals = [init?.signal, session?.signal].filter((signal): signal is AbortSignal => !!signal)
  const signal = signals.length ? AbortSignal.any(signals) : undefined
  const options = { ...init, headers, signal }
  const url = new URL(path, location.origin)
  const farm = new URLSearchParams(location.search).get('farm')
  if (farm && !publicRoute && url.pathname !== '/reports/climate-archive' && !/^\/farms(?:\/|$)/.test(url.pathname) && !url.searchParams.has('farm')) {
    url.searchParams.set('farm', farm)
  }
  const scopedPath = url.pathname + url.search
  const response = isDemo
    ? await (await import('./fixtures')).demoFetch(scopedPath, options)
    : await fetch(`/api/v1${scopedPath}`, { ...options, cache: 'no-store', redirect: 'error' })

  signal?.throwIfAborted()
  if (!response.ok) {
    if (response.status === 401 && session) {
      endSession('rejected', session)
      throw new ApiError(401, 'UNAUTHORIZED', 'Сеанс завершён. Войдите снова.')
    }
    const data: unknown = await response.json().catch(() => undefined)
    const error = data && typeof data === 'object' && 'error' in data ? data.error : undefined
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code : 'REQUEST_FAILED'
    const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? error.message
      : `Сервер вернул ошибку (${response.status})`
    const rawRetryAfter = response.headers.get('Retry-After')
    const retryAfter = rawRetryAfter && /^\d+$/.test(rawRetryAfter) ? Number(rawRetryAfter) : undefined
    throw new ApiError(response.status, code, message, retryAfter)
  }
  if (response.status === 204) return undefined as T
  let data: unknown
  try {
    data = await response.json()
  } catch {
    signal?.throwIfAborted()
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'Сервер вернул ответ в неподдерживаемом формате.')
  }
  signal?.throwIfAborted()
  return data as T
}

export function mutate<T = void>(
  path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: object,
) {
  return request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
}

export const dashboardPath = '/dashboard'

export async function signIn(username: string, password: string) {
  const data = await mutate<unknown>('/auth/login', 'POST', { username, password })
  if (!data || typeof data !== 'object'
    || !('access_token' in data) || typeof data.access_token !== 'string' || !/^[\w.-]+$/.test(data.access_token)
    || !('token_type' in data) || data.token_type !== 'bearer'
    || !('expires_in' in data) || typeof data.expires_in !== 'number'
    || !Number.isInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 900) {
    throw new ApiError(200, 'INVALID_RESPONSE', 'Сервер вернул некорректные данные для входа.')
  }
  return { token: data.access_token, expiresIn: data.expires_in }
}
