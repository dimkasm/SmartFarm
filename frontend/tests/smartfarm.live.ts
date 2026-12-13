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
  const { username, password } = credentials()
  if (!baseURL) throw new Error('Для live-проверки нужен локальный URL.')

  const origin = new URL(baseURL).origin
  async function login(name: string, secret: string) {
    expect(new URL(page.url()).origin).toBe(origin)
    await page.getByLabel('Имя пользователя').fill(name)
    await page.getByLabel('Пароль', { exact: true }).fill(secret)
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

function credentials() {
  const username = process.env.SMARTFARM_E2E_USERNAME
  const password = process.env.SMARTFARM_E2E_PASSWORD
  if (!username || !password) throw new Error('Задайте данные локального оператора для live-проверки.')
  return { username, password }
}

test('React: шаг, отчёт, фильтр журнала и истечение сессии на реальном API', async ({ page }) => {
  test.skip(process.env.SMARTFARM_E2E_ALLOW_MUTATIONS !== '1', 'Запустите на отдельном проекте Compose с чистым seed.')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  const { username, password } = credentials()
  await page.getByLabel('Имя пользователя').fill(username)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  const step = page.getByRole('button', { name: 'Шаг +5 мин' })
  await expect(step).toBeEnabled()
  await expect(page.getByText('11:00', { exact: true })).toBeVisible()
  await step.click()
  await expect(page.getByText('11:05', { exact: true })).toBeVisible({ timeout: 8000 })

  const navigation = page.getByRole('navigation', { name: 'Разделы SmartFarm' })
  await navigation.getByRole('link', { name: 'Отчёты' }).click()
  await expect(page.getByRole('heading', { name: 'Итоги за период' })).toBeVisible()
  const reports = page.getByRole('table', { name: 'Показатели по зонам' })
  await expect(reports.getByRole('row', { name: /^A\s/ }).getByRole('cell', { name: '0,025', exact: true })).toBeVisible()
  await page.getByLabel('Зона', { exact: true }).selectOption('1')
  await expect(reports.getByRole('row', { name: /^B\s/ })).toHaveCount(0)

  await navigation.getByRole('link', { name: 'Ресурсы' }).click()
  await expect(page.getByText('Пополнение воды')).toBeVisible()
  await page.getByRole('group', { name: 'Ресурс' }).getByRole('button', { name: 'Энергия' }).click()
  await expect(page.getByText('Пополнение воды')).toHaveCount(0)
  await expect(page.getByText('Потребление энергии').first()).toBeVisible()

  await navigation.getByRole('link', { name: /^События/ }).click()
  await expect(page.getByRole('table', { name: 'Активные события' })).toBeVisible()
  await page.getByLabel('Зона', { exact: true }).selectOption('1')
  await expect(page.getByText('Перегрев в зоне')).toHaveCount(0)
  await expect(page.getByText('Низкая влажность почвы')).toBeVisible()
  await page.getByRole('button', { name: 'Подтвердить' }).click()
  await expect(page.getByText('Подтверждено', { exact: true })).toBeVisible()

  await page.clock.install()
  await page.clock.fastForward(901_000)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('alert')).toContainText('Сеанс завершён')
  await expect(page.getByRole('table')).toHaveCount(0)
})
