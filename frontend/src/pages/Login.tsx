import { ArrowRight, Sprout } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, isDemo, signIn } from '../api/client'
import { demoCredentials } from '../api/demoCredentials'
import { Badge, Field, Notice } from '../components/ui'

export function Login({ reason, onSuccess }: { reason?: string; onSuccess: (token: string, expiresIn: number) => void }) {
  const running = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [blockedUntil, setBlockedUntil] = useState<number>()
  const [now, setNow] = useState(Date.now)
  const wait = blockedUntil ? Math.max(0, Math.ceil((blockedUntil - now) / 1000)) : 0
  const blocked = wait > 0

  useEffect(() => {
    if (!blocked) return
    const handle = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(handle)
  }, [blocked])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (running.current || (blockedUntil !== undefined && blockedUntil > Date.now())) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const username = String(fields.get('username') ?? '').trim()
    const password = String(fields.get('password') ?? '')
    if (!username) { setError('Введите имя пользователя.'); return }

    running.current = true
    setPending(true)
    setError(undefined)
    try {
      const session = await signIn(username, password)
      form.reset()
      onSuccess(session.token, session.expiresIn)
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 429) {
        const receivedAt = Date.now()
        setNow(receivedAt)
        setBlockedUntil(receivedAt + (failure.retryAfter ?? 0) * 1000)
        setError('Слишком много попыток входа.')
      } else if (failure instanceof ApiError && failure.status === 401) {
        setError('Неверное имя пользователя или пароль.')
      } else if (failure instanceof ApiError && failure.status === 422) {
        setError('Проверьте имя пользователя и пароль.')
      } else {
        setError('Не удалось войти. Проверьте подключение и повторите.')
      }
      const passwordField = form.elements.namedItem('password')
      if (passwordField instanceof HTMLInputElement) passwordField.value = ''
    } finally {
      running.current = false
      setPending(false)
    }
  }

  return <main className="login-page">
    <section className="login-panel" aria-labelledby="login-heading">
      <div className="login-brand wordmark"><span><Sprout size={24} /></span><strong>SmartFarm</strong></div>
      <h1 id="login-heading">Вход оператора</h1>
      <p className="muted">Войдите, чтобы открыть данные и управление теплицей.</p>
      {reason && !error && <Notice message={reason} />}
      <form className="stack login-form" onSubmit={(event) => void submit(event)}>
        <Field label="Имя пользователя"><input name="username" autoComplete="username" required maxLength={100} /></Field>
        <Field label="Пароль"><input name="password" type="password" autoComplete="current-password" required maxLength={128} /></Field>
        <Notice message={error && (blocked ? `${error} Повторите через ${wait} с.` : error)} />
        <button className="button primary" disabled={pending || blocked} type="submit">
          {pending ? 'Проверяем данные…' : 'Войти'}<ArrowRight size={17} aria-hidden="true" />
        </button>
      </form>
      {isDemo && <div className="login-demo"><Badge>Деморежим</Badge><small>Имя: <code>{demoCredentials.username}</code> · пароль: <code>{demoCredentials.password}</code></small></div>}
    </section>
  </main>
}
