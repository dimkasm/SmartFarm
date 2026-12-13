import { ArrowRight, Eye, EyeOff, Sprout } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, isDemo, signIn } from '../api/client'
import { demoCredentials } from '../api/demoCredentials'
import { Field, Notice } from '../components/ui'
import { GreenhouseIllustration } from '../components/GreenhouseIllustration'
import type { ThemeMode } from '../theme'

export function Login({ reason, onSuccess, mode, onThemeChange }: {
  reason?: string; onSuccess: (token: string, expiresIn: number, username: string) => void; mode: ThemeMode; onThemeChange: (mode: ThemeMode) => void
}) {
  const running = useRef(false)
  const [visible, setVisible] = useState(false)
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
      onSuccess(session.token, session.expiresIn, username)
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
    <div className="login-shell">
      <header className="login-header">
        <div className="login-brand wordmark"><span><Sprout size={23} aria-hidden="true" /></span><strong>SmartFarm</strong></div>
        <label className="login-theme">
          <span className="sr-only">Тема оформления</span>
          <select value={mode} onChange={(event) => {
            const value = event.currentTarget.value
            if (value === 'system' || value === 'light' || value === 'dark') onThemeChange(value)
          }}>
            <option value="system">Как в системе</option>
            <option value="light">Светлая тема</option>
            <option value="dark">Тёмная тема</option>
          </select>
        </label>
      </header>
      <section className="login-panel" aria-labelledby="login-heading">
        <h1 id="login-heading">Вход оператора</h1>
        <p className="login-intro">Управление теплицами и поливом</p>
        {reason && !error && <Notice message={reason} />}
        <form className="stack login-form" onSubmit={(event) => void submit(event)}>
          <Field label="Имя пользователя"><input name="username" autoComplete="username" required maxLength={100} /></Field>
          <div className="field">
            <label htmlFor="login-password">Пароль</label>
            <div className="password-field">
              <input id="login-password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" required maxLength={128} />
              <button type="button" className="password-toggle" aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'} onClick={() => setVisible((previous) => !previous)}>
                {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
          </div>
          <Notice message={error && (blocked ? `${error} Повторите через ${wait} с.` : error)} />
          <button className="button primary" disabled={pending || blocked} type="submit">
            {pending ? 'Проверяем данные…' : 'Войти'}<ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
        {isDemo && <div className="login-demo"><small>Для просмотра используйте <code>{demoCredentials.username}</code> и <code>{demoCredentials.password}</code></small></div>}
      </section>
      <GreenhouseIllustration />
    </div>
  </main>
}
