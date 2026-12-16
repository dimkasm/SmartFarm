import { demoCredentials } from './demoCredentials'
import { createDemoFarm, fail, filterAlerts, invalid, json, missing, paginated } from './demoFarm'

const farms = [createDemoFarm(1, 'Северная ферма'), createDemoFarm(2, 'Долина')]

const demoTokens = new Map<string, number>()
let attempts: number[] = []

function demoLogin(body: Record<string, unknown>, now: number) {
  const { username, password } = body
  if (typeof username !== 'string' || !username || username.length > 100
    || typeof password !== 'string' || !password || password.length > 128) {
    return invalid('Введите имя пользователя и пароль.')
  }
  attempts = attempts.filter((at) => at > now - 60_000)
  if (attempts.length >= 5) {
    return Response.json({ error: {
      code: 'TOO_MANY_ATTEMPTS', message: 'Слишком много попыток входа.', details: {},
    } }, { status: 429, headers: { 'Retry-After': String(Math.ceil((attempts[0] + 60_000 - now) / 1000)) } })
  }
  attempts.push(now)
  if (username !== demoCredentials.username || password !== demoCredentials.password) {
    return fail(401, 'INVALID_CREDENTIALS', 'Неверное имя пользователя или пароль.')
  }
  const token = `demo.${crypto.randomUUID()}`
  for (const [key, expiresAt] of demoTokens) if (expiresAt <= now) demoTokens.delete(key)
  demoTokens.set(token, now + 900_000)
  return Response.json({ access_token: token, token_type: 'bearer', expires_in: 900 }, {
    headers: { 'Cache-Control': 'no-store' },
  })
}

export async function demoFetch(path: string, init?: RequestInit): Promise<Response> {
  const signal = init?.signal
  signal?.throwIfAborted()
  await new Promise((resolve) => setTimeout(resolve, 55))
  signal?.throwIfAborted()
  const url = new URL(path, 'https://demo.smartfarm.local')
  const { pathname, searchParams } = url
  const method = init?.method ?? 'GET'

  if (pathname === '/auth/login' && method === 'POST') return demoLogin(JSON.parse(String(init?.body)), Date.now())
  if (pathname === '/health') return json({ status: 'ok', db: true })

  const token = new Headers(init?.headers).get('Authorization')?.match(/^Bearer (.+)$/)?.[1]
  if (!token || (demoTokens.get(token) ?? 0) <= Date.now()) return fail(401, 'UNAUTHORIZED', 'Войдите, чтобы продолжить.')

  farms.forEach((farm) => farm.advance())
  if (pathname === '/farms' && method === 'GET') return json({ items: farms.map((farm) => farm.catalog()) })
  const briefing = pathname.match(/^\/farms\/(\d+)\/briefing$/)
  if (briefing && method === 'GET') {
    const selected = farms.find((item) => item.id === Number(briefing[1]))
    return selected ? json(selected.briefing()) : missing()
  }
  const rename = pathname.match(/^\/farms\/(\d+)$/)
  if ((pathname === '/farms' && method === 'POST') || (rename && method === 'PATCH')) {
    const body = JSON.parse(String(init?.body)) as { name?: unknown }
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 100) return invalid('Введите название фермы.')
    const id = Number(rename?.[1])
    if (farms.some((farm) => farm.id !== id && farm.catalog().name.toLowerCase() === name.toLowerCase())) {
      return fail(409, 'DUPLICATE_NAME', 'Такая запись уже существует.')
    }
    if (rename) {
      const current = farms.find((farm) => farm.id === id)
      if (!current) return missing()
      current.rename(name)
      return json(current.catalog())
    }
    const created = createDemoFarm(farms.length + 1, name, false)
    farms.push(created)
    return json(created.catalog(), 201)
  }

  const scope = searchParams.get('farm')
  const farm = farms.find((item) => item.id === Number(scope))
  const irrigation = pathname.match(/^\/zones\/(\d+)\/irrigation\/(\d+)$/)
  if (farm && irrigation && method === 'GET') return farm.irrigation(Number(irrigation[1]), Number(irrigation[2]))
  if (farm) return farm.handle(url, init)
  if (scope && scope !== 'all') return missing()

  const alerts = farms.flatMap((item) => item.alerts)
  if (pathname === '/dashboard' && method === 'GET') return json({
    simulation: null,
    resources: null,
    farm_simulations: Object.fromEntries(farms.map((item) => [item.id, item.sim])),
    farm_alert_counts: Object.fromEntries(farms.map((item) => [item.id, {
      CRITICAL: item.alerts.filter((alert) => alert.status !== 'RESOLVED' && alert.severity === 'CRITICAL').length,
      WARNING: item.alerts.filter((alert) => alert.status !== 'RESOLVED' && alert.severity === 'WARNING').length,
    }])),
    zones: farms.flatMap((item) => item.zones),
    active_alert_count: alerts.filter((alert) => alert.status !== 'RESOLVED').length,
  })
  if (pathname === '/alerts' && method === 'GET') return paginated(filterAlerts(alerts, searchParams), searchParams)
  if (pathname === '/crops' && method === 'GET') return farms[0].handle(url, init)
  return fail(422, 'FARM_REQUIRED', 'Выберите ферму для этой операции.')
}
