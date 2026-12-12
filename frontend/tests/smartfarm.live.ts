import { expect, test } from '@playwright/test'

test.beforeAll(async ({ request }) => {
  const health = await request.get('/api/v1/health', { timeout: 5000, maxRedirects: 0 }).catch(() => undefined)
  if (!health?.ok()) throw new Error('SmartFarm API недоступен. Запустите backend и PostgreSQL перед live-проверкой.')
  expect(await health.json()).toMatchObject({ status: 'ok', db: true })
})

test('REST защищает чтение и команды, health доступен без токена', async ({ request }) => {
  for (const headers of [{}, { Authorization: 'Bearer invalid-token' }]) {
    const read = await request.get('/api/v1/dashboard', { headers })
    expect(read.status()).toBe(401)
    expect(read.headers()['www-authenticate']).toMatch(/^Bearer\b/i)
    expect(await read.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } })

    // Невалидная посадка не изменит данные, даже если проверка доступа сломана.
    const action = await request.post('/api/v1/plantings', {
      headers, data: { zone_id: 0, crop_id: 0, quantity: 0 },
    })
    expect(action.status()).toBe(401)
    expect(await action.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
  }
})

test('React: прямой переход, вход, выход и очистка сессии после перезагрузки', async ({ page, baseURL }) => {
  const username = process.env.SMARTFARM_E2E_USERNAME
  const password = process.env.SMARTFARM_E2E_PASSWORD
  if (!baseURL || !username || !password) {
    throw new Error('Задайте SMARTFARM_E2E_USERNAME и SMARTFARM_E2E_PASSWORD для локального оператора.')
  }

  const origin = new URL(baseURL).origin
  async function login(name: string, secret: string) {
    expect(new URL(page.url()).origin).toBe(origin)
    await page.getByLabel('Имя пользователя').fill(name)
    await page.getByLabel('Пароль').fill(secret)
    await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname === '/api/v1/resources' && response.status() === 200,
      ),
      page.getByRole('button', { name: 'Войти', exact: true }).click(),
    ])
    await expect(page).toHaveURL('/resources')
    await expect(page.getByRole('heading', { name: 'Вода в баке' })).toBeVisible()
  }

  await page.goto('/resources')
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('heading', { name: 'Вода в баке' })).toHaveCount(0)
  await login(username, password)
  await page.reload()
  await expect(page).toHaveURL('/login')
  await login(username, password)
  await page.getByRole('button', { name: 'Выйти' }).click()
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('heading', { name: 'Вода в баке' })).toHaveCount(0)
})
