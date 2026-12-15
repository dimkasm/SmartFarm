import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { AllFarmsDashboard, DashboardData, Farm, Greenhouse, Items, Reading, SimState, ZonesReport } from '../src/api/types'

// Real operator -> React -> FastAPI -> PostgreSQL -> separate running worker.
// A new farm has independent clocks and a zero balance, even after the seed tests.
test('Две фермы: шаг, авария датчика, частичный полив, вентиляция и отчёт без смешивания данных', async ({ page }) => {
  test.skip(process.env.SMARTFARM_E2E_ALLOW_MUTATIONS !== '1', 'Нужен изолированный стенд с чистым seed.')
  test.setTimeout(135_000)
  const username = process.env.SMARTFARM_E2E_USERNAME
  const password = process.env.SMARTFARM_E2E_PASSWORD
  if (!username || !password) throw new Error('Задайте данные локального оператора для live-проверки.')

  const main = page.getByRole('main')
  const dialog = page.getByRole('dialog')
  const nav = page.getByRole('navigation', { name: 'Разделы SmartFarm' })
  const scenario = main.getByLabel('Сценарий зоны')
  const pump = main.locator('.equipment').filter({ hasText: 'Насос' })
  const step = main.getByRole('button', { name: 'Шаг +5 мин' })
  const farmName = 'Ферма приёмки ' + randomUUID().slice(0, 8)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  function go(name: string | RegExp) { return nav.getByRole('link', { name }).click() }

  async function exchange<T>(path: string | RegExp, method: string, scope: number | 'all' | null, status: number, action: () => Promise<unknown>) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url())
        return response.request().method() === method && url.searchParams.get('farm') === (scope === null ? null : String(scope))
          && (typeof path === 'string' ? url.pathname === '/api/v1' + path : path.test(url.pathname))
      }),
      action(),
    ])
    expect(response.status(), method + ' ' + path).toBe(status)
    return await response.json() as T
  }

  await page.goto('/?farm=1')
  await expect(page).toHaveURL('/login')
  await page.getByLabel('Имя пользователя').fill(username)
  const initial = await exchange<DashboardData>('/dashboard', 'GET', 1, 200, async () => {
    const signIn = page.getByRole('button', { name: 'Войти', exact: true })
    const secret = page.getByLabel('Пароль', { exact: true })
    const submit = async () => {
      await secret.fill(password)
      const [login] = await Promise.all([
        page.waitForResponse('**/api/v1/auth/login', { timeout: 10_000 }),
        signIn.click(),
      ])
      return login
    }
    let login = await submit()
    // The existing suite makes five successful logins. Honour the real server's
    // one-minute limit and the UI countdown rather than bypassing either.
    if (login.status() === 429) {
      const seconds = Number(login.headers()['retry-after'])
      expect(seconds).toBeGreaterThan(0)
      expect(seconds).toBeLessThanOrEqual(60)
      await expect(page.getByRole('alert')).toContainText('Слишком много попыток входа')
      await expect(secret).toHaveValue('')
      await expect(signIn).toBeEnabled({ timeout: seconds * 1000 + 5000 })
      login = await submit()
    }
    expect(login.status()).toBe(200)
  })
  expect(initial.simulation).toMatchObject({ mode: 'PAUSED', pending_step: false })
  await go('Фермы')
  await main.getByRole('button', { name: 'Добавить ферму' }).click()
  await dialog.getByLabel('Название фермы').fill(farmName)
  const { id } = await exchange<Farm>('/farms', 'POST', null, 201,
    () => dialog.getByRole('button', { name: 'Создать ферму' }).click())
  expect(id).toBeGreaterThan(1)
  await main.getByRole('link', { name: 'Открыть ' + farmName }).click()
  await main.getByRole('link', { name: 'Каталог теплиц' }).click()
  await main.getByRole('button', { name: 'Добавить теплицу' }).click()
  // Names deliberately collide with the seed farm. IDs, not names, determine ownership.
  await dialog.getByLabel('Название теплицы').fill('Теплица 1')
  await dialog.getByLabel('Площадь теплицы, м²').fill('100')
  await dialog.getByLabel('Количество зон').fill('2')
  await dialog.getByRole('button', { name: 'Разбить поровну' }).click()
  await dialog.getByLabel('Название зоны').nth(0).fill('A')
  await dialog.getByLabel('Название зоны').nth(1).fill('B')
  const house = await exchange<Greenhouse>('/greenhouses', 'POST', id, 201,
    () => dialog.getByRole('button', { name: 'Сохранить план' }).click())
  expect(house.zones).toMatchObject([{ name: 'A', area_m2: 50 }, { name: 'B', area_m2: 50 }])
  const [a, b] = house.zones
  const openA = () => main.locator(`a.zone-row[href^="/zones/${a.id}?"]`).click()

  async function setScenario(zoneId: number, value: string) {
    await exchange('/zones/' + zoneId + '/scenario', 'PUT', id, 200, () => scenario.selectOption(value))
    await expect(scenario).toHaveValue(value)
  }
  async function refill(quantity: number) {
    await go('Ресурсы')
    await main.getByLabel('Объём, л').fill(String(quantity))
    const result = await exchange('/resources/water/refill', 'POST', id, 200,
      () => main.getByRole('button', { name: 'Пополнить' }).click())
    expect(result).toMatchObject({ quantity_l: quantity, water_l: quantity })
    await expect(main.getByText('Добавлено ' + quantity + ' л воды.')).toBeVisible()
  }
  async function advance(tick: number, water: number) {
    await go('Обзор')
    await expect(step).toBeEnabled({ timeout: 10_000 })
    const pending = await exchange<SimState>('/simulation/step', 'POST', id, 202, () => step.click())
    expect(pending).toMatchObject({ tick_no: tick - 1, pending_step: true, mode: 'PAUSED' })
    const expected = Date.parse(pending.simulated_at) + 300_000
    const clock = main.getByRole('region', { name: 'Симуляция' }).locator('time')
    await expect.poll(async () => Date.parse(await clock.getAttribute('datetime') ?? ''), { timeout: 10_000 }).toBe(expected)
    await expect(step).toBeEnabled()
    await expect(main.locator('.ops-metric').filter({ hasText: 'Вода в баке' }).locator('strong')).toHaveText(water + ' л')
  }

  await test.step('Зоны A и B второй фермы: засуха и жара', async () => {
    await main.getByRole('table', { name: 'Теплицы и зоны' }).getByRole('link', { name: 'A', exact: true }).click()
    for (const [zone, value] of [[a, 'DRY'], [b, 'HOT']] as const) {
      if (zone === b) await main.getByRole('navigation', { name: 'Другие зоны теплицы' }).getByRole('link', { name: 'B' }).click()
      await main.getByLabel('Культура').selectOption({ label: 'Томаты' })
      await exchange('/plantings', 'POST', id, 201, () => main.getByRole('button', { name: 'Создать посадку' }).click())
      await expect(main.getByRole('button', { name: 'Добавить сбор' })).toBeVisible()
      await setScenario(zone.id, value)
    }
    await refill(3)
    await advance(1, 0)
    await expect(main.locator(`a.zone-row[href^="/zones/${b.id}?"]`)).toContainText('Вентиляция')
    const report = await exchange<ZonesReport>('/reports/zones', 'GET', id, 200, () => go('Отчёты'))
    expect(report.items).toMatchObject([
      { zone_id: a.id, water_l: 3, energy_kwh: 0.015, pump_runtime_min: 3 },
      { zone_id: b.id, water_l: 0, energy_kwh: 0.0417, fan_runtime_min: 5 },
    ])
    expect(report.totals).toMatchObject({ water_l: 3, energy_kwh: 0.0567, readings_count: 4 })
    const table = main.getByRole('table', { name: 'Показатели по зонам' })
    await expect(table.getByRole('cell', { name: '0,015', exact: true })).toBeVisible()
    await expect(table.getByRole('cell', { name: '0,0417', exact: true })).toBeVisible()
  })

  await test.step('Отказ: ручной насос останавливается, одна тревога, подтверждение и восстановление', async () => {
    await refill(50)
    await go('Обзор')
    await openA()
    await exchange(/\/equipment\/\d+\/mode$/, 'PATCH', id, 200, () => main.getByLabel('Режим · Насос').selectOption('MANUAL'))
    const on = pump.getByRole('button', { name: 'Вкл.', exact: true })
    await exchange(/\/equipment\/\d+\/command$/, 'POST', id, 200, () => on.click())
    await expect(pump.getByText('Включён')).toBeVisible()
    await setScenario(a.id, 'SENSOR_OFFLINE')
    await advance(2, 50)
    await advance(3, 50)
    await openA()
    await expect(main.getByText('Отключён', { exact: true })).toBeVisible()
    await expect(pump.getByText('Выключен')).toBeVisible()
    const rejected = await exchange(/\/equipment\/\d+\/command$/, 'POST', id, 409, () => on.click())
    expect(rejected).toMatchObject({ error: { code: 'SENSOR_OFFLINE' } })
    await expect(pump.getByRole('alert')).toContainText('Нет свежего показания')
    await go(/^События/)
    const offline = main.getByRole('row').filter({ hasText: 'Датчик влажности отключён' })
    await expect(offline).toHaveCount(1)
    await exchange(/\/alerts\/\d+\/ack$/, 'POST', id, 200, () => offline.getByRole('button', { name: 'Подтвердить' }).click())
    await expect(offline).toContainText('Подтверждено')
    await offline.getByRole('link').click()
    await setScenario(a.id, 'NORMAL')
    await advance(4, 50)
    const readings = await exchange<Items<Reading>>('/zones/' + a.id + '/readings', 'GET', id, 200, openA)
    const times = (kind: Reading['kind']) => readings.items.filter((r) => r.kind === kind).map((r) => Date.parse(r.measured_at))
    const temperatures = times('TEMP')
    expect(temperatures).toHaveLength(4)
    expect(temperatures.map((time) => time - temperatures[0])).toEqual([0, 300_000, 600_000, 900_000])
    expect(times('MOISTURE')).toEqual([temperatures[0], temperatures[3]])
    await expect(main.getByText('На связи', { exact: true })).toHaveCount(2)
    await expect(pump.getByText('Выключен')).toBeVisible()
    await go(/^События/)
    await main.getByRole('button', { name: 'Вся история' }).click()
    await expect(offline).toHaveCount(1)
    await expect(offline).toContainText('Закрыто')
    await offline.getByRole('link').click()
    await setScenario(a.id, 'SENSOR_OFFLINE')
    await advance(5, 50)
    await go(/^События/)
    await expect(offline).toHaveCount(1)
    await expect(offline).toContainText('Открыто')
    await main.getByRole('button', { name: 'Вся история' }).click()
    await expect(offline).toHaveCount(2)
    await expect(offline.filter({ hasText: 'Закрыто' })).toHaveCount(1)
  })

  await test.step('Сводный режим не управляет временем, состояние первой фермы не изменилось', async () => {
    await go('Обзор')
    const switcher = page.getByRole('button', { name: /^Выбрать ферму/ })
    const farms = page.getByRole('group', { name: 'Рабочая ферма' })
    await switcher.click()
    const combined = await exchange<AllFarmsDashboard>('/dashboard', 'GET', 'all', 200,
      () => farms.getByRole('link', { name: 'Все фермы' }).click())
    expect(combined.resources).toBeNull()
    expect(combined.simulation).toBeNull()
    expect(combined.farm_simulations[id].tick_no).toBe(5)
    expect(combined.farm_simulations[1].tick_no).toBe(initial.simulation.tick_no)
    await expect(main.getByRole('heading', { name: 'Обзор ферм' })).toBeVisible()
    await expect(step).toHaveCount(0)
    await switcher.click()
    const after = await exchange<DashboardData>('/dashboard', 'GET', 1, 200,
      () => farms.getByRole('link', { name: 'SmartFarm', exact: true }).click())
    expect(after.simulation.simulated_at).toBe(initial.simulation.simulated_at)
    expect(after.resources).toEqual(initial.resources)
    expect(after.zones).toEqual(initial.zones)
    expect(after.active_alert_count).toBe(initial.active_alert_count)
    expect(errors).toEqual([])
  })
})
