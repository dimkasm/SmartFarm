import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import type { Alert, AssistantAnswer, AssistantProposal, Crop, DashboardData, Equipment, FarmBriefingData, Harvest, Movement, Planting, PlantingReport, ReportTotals, Resources, Zone, ZoneOverview, ZoneReport } from '../src/api/types'

const simulatedAt = '2026-01-01T10:30:00Z'
const resources: Resources = { water_l: 180, water_price_per_l: 0.1, energy_price_per_kwh: 5 }
const dashboard: DashboardData = {
  simulation: { simulated_at: simulatedAt, mode: 'PAUSED', pending_step: false, tick_no: 0, heartbeat_at: null, worker_alive: true },
  resources, active_alert_count: 0, zones: [],
}
const error = (code: string, message: string) => ({ error: { code, message, details: {} } })

const credentials = { username: 'operator', password: 'browser-test-password' }
const token = 'contract.test.access-token'

async function submitLogin(page: Page, password = credentials.password) {
  await page.getByLabel('Имя пользователя').fill(credentials.username)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
}

async function openAsOperator(page: Page, path: string) {
  await page.goto(path)
  await expect(page).toHaveURL('/login')
  await submitLogin(page)
  await expect(page).toHaveURL(path)
}

async function intercept(page: Page, handle: (route: Route, url: URL) => Promise<void> | undefined) {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/v1/auth/login') {
      expect(route.request().method()).toBe('POST')
      expect(route.request().headers().authorization).toBeUndefined()
      const answer = handle(route, url)
      if (answer) return answer
      expect(route.request().postDataJSON()).toEqual(credentials)
      return route.fulfill({ json: { access_token: token, token_type: 'bearer', expires_in: 900 } })
    }
    expect(route.request().headers().authorization).toBe(`Bearer ${token}`)
    const response = handle(route, url)
    if (response) return response
    if (url.pathname === '/api/v1/dashboard') return route.fulfill({ json: dashboard })
    if (url.pathname === '/api/v1/farms') return route.fulfill({ json: { items: [{ id: 1, name: 'Ферма браузерных тестов', greenhouses: [] }] } })
    if (url.pathname === '/api/v1/profile/features') return route.fulfill({ json: { assistant_avatar: true, ai_reports: true, telegram_bot: true } })
    if (url.pathname === '/api/v1/profile/telegram') return route.fulfill({ json: { bot_username: null, account: null, pending: null } })
    if (url.pathname === '/api/v1/resources') return route.fulfill({ json: resources })
    if (url.pathname === '/api/v1/alerts' || url.pathname === '/api/v1/resources/movements') {
      return route.fulfill({ json: { items: [], total: 0 } })
    }
    return route.fulfill({ status: 404, json: error('NOT_FOUND', 'Маршрут тестового сервера не найден.') })
  })
}

function briefingResponse(farmId: number, farmName: string): FarmBriefingData {
  return {
    farm_id: farmId, farm_name: farmName, generated_at: '2026-12-16T08:00:00Z', data_as_of: simulatedAt,
    time_mode: 'simulation', completeness: 'complete', explanation_source: 'template',
    items: [], zones: [], water: null, unavailable: [],
  }
}

test('профиль подключает Telegram только после подтверждения выбранного аккаунта', async ({ page }) => {
  const path = '/api/v1/profile/telegram'
  const url = 'https://t.me/SmartFarmTestBot?start=browser-test'
  const expiresAt = new Date(Date.now() + 600_000).toISOString()
  const account = { chat_id: '123456789', telegram_username: 'farm_operator' }
  const requestId = 'c0bf7965-4450-4af1-9498-2f33eba43149'
  let state: 'initial' | 'waiting' | 'claimed' | 'linked' = 'initial'
  await intercept(page, (route, target) => {
    if (target.pathname === path && route.request().method() === 'GET') return route.fulfill({ json: {
      bot_username: 'SmartFarmTestBot',
      account: state === 'linked' ? account : null,
      pending: state === 'waiting' || state === 'claimed'
        ? { request_id: requestId, expires_at: expiresAt, account: state === 'claimed' ? account : null } : null,
    } })
    if (target.pathname === `${path}/link`) {
      state = 'waiting'
      return route.fulfill({ json: { url, expires_at: expiresAt } })
    }
    if (target.pathname === `${path}/confirm`) {
      expect(state).toBe('claimed')
      expect(route.request().postDataJSON()).toEqual({ request_id: requestId })
      state = 'linked'
      return route.fulfill({ json: account })
    }
    if (target.pathname === path && route.request().method() === 'DELETE') {
      expect(state).toBe('linked')
      state = 'initial'
      return route.fulfill({ status: 204 })
    }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await openAsOperator(page, '/profile')
  await page.getByRole('button', { name: 'Подключить Telegram' }).click()
  await expect(page.getByRole('link', { name: 'Открыть Telegram' })).toHaveAttribute('href', url)
  await expect(page.getByRole('button', { name: 'Подтвердить подключение' })).toHaveCount(0)
  state = 'claimed'
  await expect(page.getByText('@farm_operator', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Подтвердить подключение' }).click()
  await expect(page.getByText('Подключён', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Отключить', exact: true }).click()
  await page.getByRole('button', { name: 'Отключить Telegram', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Подключить Telegram' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('кнопка Сохранить применяет черновик и меняет видимость кнопок ИИ и Telegram', async ({ page }) => {
  const settings = { assistant_avatar: false, ai_reports: true, telegram_bot: true }
  const saves: Partial<typeof settings>[] = []
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/profile/features') {
      if (route.request().method() === 'PATCH') {
        const { changes } = route.request().postDataJSON() as { changes: Partial<typeof settings> }
        saves.push(changes)
        Object.assign(settings, changes)
      }
      return route.fulfill({ json: settings })
    }
    if (url.pathname === '/api/v1/farms/1/assistant') return route.fulfill({ json: {
      farm_id: 1, source: 'model', message: 'Проверьте остаток воды.', evidence: [], proposal: null,
    } })
  })
  await openAsOperator(page, '/profile')
  const avatarSetting = page.getByRole('switch', { name: 'ИИ-аватар' })
  const reportsSetting = page.getByRole('switch', { name: 'ИИ-отчёты' })
  const telegramSetting = page.getByRole('switch', { name: 'Telegram-бот' })
  const telegramCard = page.getByRole('heading', { name: 'Telegram', exact: true })
  const save = page.getByRole('button', { name: 'Сохранить', exact: true })
  const openProfile = page.getByRole('link', { name: 'Профиль и настройки', exact: true })
  const openReports = page.getByRole('link', { name: 'Отчёты', exact: true })
  const openAssistant = page.getByRole('link', { name: 'Дежурный', exact: true })
  const openBriefing = page.getByRole('navigation', { name: 'Разделы SmartFarm' }).getByRole('link', { name: 'Сводка', exact: true })
  const reportButton = page.getByRole('button', { name: 'Сформировать разбор' })
  const avatarButton = page.getByRole('button', { name: 'ИИ-аватар' })
  await expect(save).toBeDisabled()
  await expect(openBriefing).toBeVisible()
  await expect(openAssistant).toHaveCount(0)
  await reportsSetting.click()
  await expect(save).toBeEnabled()
  await expect(openBriefing).toBeVisible()
  await openReports.click()
  await expect(reportButton).toBeVisible()
  expect(saves).toHaveLength(0)

  await openProfile.click()
  await expect(reportsSetting).toBeChecked()
  await avatarSetting.click()
  await reportsSetting.click()
  await telegramSetting.click()
  await expect(telegramCard).toBeVisible()
  await save.click()
  await expect(page.getByText('Настройки сохранены')).toBeVisible()
  await expect(telegramCard).toHaveCount(0)
  await expect(openBriefing).toHaveCount(0)
  await expect(openAssistant).toBeVisible()
  expect(saves).toEqual([{ assistant_avatar: true, ai_reports: false, telegram_bot: false }])

  await openReports.click()
  await expect(reportButton).toHaveCount(0)
  await openAssistant.click()
  await expect(avatarButton).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Сколько воды в баке?' }).click()
  await expect(page.getByText('Проверьте остаток воды.')).toBeVisible()
  await expect(page.locator('.assistant-avatar')).toBeVisible()
  await avatarButton.click()
  await expect(page.locator('.assistant-avatar')).toHaveCount(0)
  await avatarButton.click()
  await expect(page.locator('.assistant-avatar')).toBeVisible()

  await openProfile.click()
  await expect(avatarSetting).toBeChecked()
  await expect(reportsSetting).not.toBeChecked()
  await avatarSetting.click()
  await reportsSetting.click()
  await telegramSetting.click()
  await save.click()
  await expect(telegramCard).toBeVisible()
  await expect(openAssistant).toHaveCount(0)
  await expect(openBriefing).toBeVisible()
  await openReports.click()
  await expect(reportButton).toBeVisible()
  await openProfile.click()
  await reportsSetting.click()
  await telegramSetting.click()
  await save.click()
  await expect(openBriefing).toHaveCount(0)
  await expect(openAssistant).toHaveCount(0)
  await expect(openReports).toBeVisible()
  await page.getByRole('link', { name: 'Обзор', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Сводка по ферме' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Открыть дежурного' })).toHaveCount(0)
  await page.evaluate(() => {
    history.pushState(null, '', '/assistant')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page.getByRole('heading', { name: 'Раздел выключен' })).toBeVisible()
  await expect(avatarButton).toHaveCount(0)
})

test('дежурный показывает источник и исполняет команду только после подтверждения', async ({ page }) => {
  const proposal: AssistantProposal = {
    title: 'Добавить 12 л воды', detail: 'Пополнение попадёт в журнал ресурсов.',
    expires_at: '2026-12-17T13:00:00Z', target: { kind: 'resources', farm_id: 1 }, token: 'test-confirmation-token',
  }
  let executions = 0
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/farms') return route.fulfill({ json: { items: [
      { id: 1, name: 'Северная', greenhouses: [] }, { id: 2, name: 'Долина', greenhouses: [] },
    ] } })
    if (url.pathname === '/api/v1/farms/1/assistant') {
      const { question, history } = route.request().postDataJSON()
      if (question === 'А теперь что?') {
        expect(history).toEqual([
          { role: 'user', content: 'Добавь 12 л воды' }, { role: 'assistant', content: 'Подготовил действие.' },
        ])
        return route.fulfill({ json: { farm_id: 1, source: 'model', message: 'Сверьте остаток.', proposal: null, evidence: [] } })
      }
      expect(question).toBe('Добавь 12 л воды')
      const answer: AssistantAnswer = {
        farm_id: 1, source: 'model', message: 'Подготовил действие.', proposal,
        evidence: [{ kind: 'water', label: 'Остаток воды', value: '180', unit: 'л', target: proposal.target }],
      }
      return route.fulfill({ json: answer })
    }
    if (url.pathname === '/api/v1/farms/1/assistant/execute') {
      expect(route.request().postDataJSON()).toEqual({ token: proposal.token })
      executions++
      return route.fulfill({ json: { message: 'Пополнение записано.', status: 'completed', target: proposal.target } })
    }
  })
  await openAsOperator(page, '/?farm=1')
  await page.getByRole('navigation', { name: 'Разделы SmartFarm' }).getByRole('link', { name: 'Дежурный' }).click()
  await page.getByLabel('Вопрос дежурному').fill('Добавь 12 л воды')
  await page.getByRole('button', { name: 'Отправить' }).click()
  await expect(page.getByRole('link', { name: 'Остаток воды' })).toHaveAttribute('href', '/resources?farm=1')
  await expect(page.getByRole('heading', { name: 'Требуется подтверждение' })).toBeVisible()
  await expect(page.getByText('Добавить 12 л воды', { exact: true })).toBeVisible()
  expect(executions).toBe(0)
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Пополнение записано.')
  expect(executions).toBe(1)
  await page.getByLabel('Вопрос дежурному').fill('А теперь что?')
  await page.getByLabel('Вопрос дежурному').press('Enter')
  await expect(page.getByRole('log')).toContainText('Сверьте остаток.')
  await page.getByRole('button', { name: 'Выбрать ферму · Северная' }).click()
  await page.getByRole('group', { name: 'Рабочая ферма' }).getByRole('link', { name: 'Долина' }).click()
  await expect(page.getByRole('log')).not.toContainText('Добавь 12 л воды')
  await expect(page.getByText('Пополнение записано.')).toHaveCount(0)
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})

test('сводка раскрывает доказательства и предлагает повторить запрос после 503', async ({ page }) => {
  let attempts = 0
  await intercept(page, (route, url) => {
    if (url.pathname !== '/api/v1/farms/1/briefing') return
    expect(route.request().method()).toBe('GET')
    if (++attempts === 1) return route.fulfill({ status: 503, json: error('DB_UNAVAILABLE', 'База данных недоступна.') })
    const target = { kind: 'zone', zone_id: 7, farm_id: 1, reading_id: 21 } as const
    const data: FarmBriefingData = {
      ...briefingResponse(1, 'Ферма браузерных тестов'), completeness: 'partial',
      telegram_bot_username: 'SmartFarmTestBot',
      unavailable: ['Зона B. Проверка влажности недоступна.'],
      items: [{
        id: 'moisture:7', code: 'LOW_MOISTURE', priority: 'medium', title: 'Влажность ниже порога',
        explanation: 'Проверьте полив.', rule: 'Свежая влажность строго ниже порога.',
        at: simulatedAt, target, facts: [{ kind: 'moisture', label: 'Влажность почвы',
          value: '32.0000', threshold: '35.0000', unit: '%', at: simulatedAt, target }],
      }],
    }
    return route.fulfill({ json: data })
  })
  await page.setViewportSize({ width: 375, height: 812 })
  await openAsOperator(page, '/?farm=1')
  expect(attempts).toBe(0)
  await page.getByRole('link', { name: 'Сводка по ферме' }).click()
  await expect(page).toHaveURL('/briefing?farm=1')
  const region = page.getByRole('region', { name: 'Результат сводки' })
  await expect(region.getByRole('alert')).toContainText('База данных недоступна')
  await region.getByRole('button', { name: 'Повторить' }).click()
  await expect(region.getByRole('heading', { name: 'Влажность ниже порога' })).toBeVisible()
  await expect(region.getByText('Данные неполные')).toBeVisible()
  await expect(region.getByRole('link', { name: 'Открыть бота в Telegram' })).toHaveAttribute('href', 'https://t.me/SmartFarmTestBot')
  await expect(region.getByText('32 %', { exact: true }).first()).toBeVisible()
  await expect(region.getByText('Порог 35 %', { exact: true }).first()).toBeVisible()
  await expect(region.getByText('Свежая влажность строго ниже порога.')).toBeHidden()
  await region.getByText('Почему?', { exact: true }).click()
  await expect(region.getByText('Свежая влажность строго ниже порога.')).toBeVisible()
  await expect(region.getByRole('link', { name: 'Влажность почвы' })).toHaveAttribute('href', '/zones/7?reading=21&farm=1')
  await region.getByRole('button', { name: /Высокий/ }).click()
  await expect(region.getByRole('heading', { name: 'Влажность ниже порога' })).toHaveCount(0)
  await region.getByRole('button', { name: /Средний/ }).click()
  await expect(region.getByRole('heading', { name: 'Влажность ниже порога' })).toBeVisible()
  await region.getByText('Недоступные проверки (1)').click()
  await expect(region.getByText('Зона B. Проверка влажности недоступна.')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})

test('сводка ждёт выбора фермы и игнорирует запоздавший ответ после переключения', async ({ page }) => {
  const delayed = Promise.withResolvers<void>()
  let calls = 0
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/farms') return route.fulfill({ json: { items: [
      { id: 1, name: 'Северная', greenhouses: [] }, { id: 2, name: 'Долина', greenhouses: [] },
    ] } })
    if (url.pathname === '/api/v1/farms/1/briefing') {
      calls++
      return delayed.promise.then(() => route.fulfill({ json: briefingResponse(1, 'Запоздалая сводка') }))
    }
    if (url.pathname === '/api/v1/farms/2/briefing') {
      calls++
      return route.fulfill({ json: briefingResponse(2, 'Долина') })
    }
  })
  await openAsOperator(page, '/briefing?farm=all')
  const region = page.getByRole('region', { name: 'Результат сводки' })
  await expect(page.getByRole('heading', { name: 'Выберите ферму для сводки' })).toBeVisible()
  expect(calls).toBe(0)
  await page.getByRole('main').getByRole('link', { name: 'Северная' }).click()
  await expect(region.getByText('Формируем сводку…', { exact: true })).toBeVisible()
  await expect.poll(() => calls).toBe(1)
  const sidebar = page.getByRole('button', { name: /Выбрать ферму · Северная/ })
  await sidebar.click()
  await page.getByRole('group', { name: 'Рабочая ферма' }).getByRole('link', { name: 'Долина', exact: true }).click()
  delayed.resolve()
  await expect(page).toHaveURL('/briefing?farm=2')
  await expect(region.getByText('По доступным данным предупреждений нет.')).toBeVisible()
  await expect(region.getByText('Запоздалая сводка')).toHaveCount(0)
  expect(calls).toBe(2)
})

test('дежурный зоны отправляет её ID и подтверждает остановку ручного полива', async ({ page }) => {
  const zone: ZoneOverview = {
    ...emptyZone, id: 8, name: 'Рассада', equipment: [{
      id: 80, zone_id: 8, kind: 'PUMP', mode: 'MANUAL', is_on: true, manual_requested: true, power_kw: 0.3, flow_l_min: 1,
    }],
  }
  const target = { kind: 'zone', zone_id: 8, farm_id: 1 } as const
  let executions = 0
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/zones/8') return route.fulfill({ json: zone })
    if (url.pathname === '/api/v1/plantings' || url.pathname === '/api/v1/zones/8/readings') return route.fulfill({ json: { items: [] } })
    if (url.pathname === '/api/v1/farms/1/assistant') {
      expect(route.request().postDataJSON()).toMatchObject({ zone_id: 8 })
      return route.fulfill({ json: { farm_id: 1, source: 'model', message: 'Полив запущен вручную.', proposal: null,
        evidence: [{ kind: 'equipment', label: 'Рассада · ручной полив', target }] } })
    }
    if (url.pathname === '/api/v1/farms/1/assistant/prepare') {
      expect(route.request().postDataJSON()).toEqual({ zone_id: 8, kind: 'prepare_stop_irrigation' })
      return route.fulfill({ json: { title: 'Остановить полив в зоне Рассада', detail: 'Ручной режим', target,
        expires_at: '2026-12-17T13:00:00Z', token: 'test-stop-irrigation-token' } })
    }
    if (url.pathname === '/api/v1/farms/1/assistant/execute') {
      expect(route.request().postDataJSON()).toEqual({ token: 'test-stop-irrigation-token' })
      executions++
      return route.fulfill({ json: { message: 'Полив остановлен.', status: 'completed', target } })
    }
  })
  await openAsOperator(page, '/zones/8?farm=1')
  const assistant = page.getByRole('region', { name: 'Дежурный по зоне' })
  await assistant.getByRole('button', { name: 'Разобрать зону' }).click()
  await assistant.getByRole('button', { name: 'Проверь показания и полив этой зоны' }).click()
  await expect(assistant.getByRole('link', { name: 'Рассада · ручной полив' })).toHaveAttribute('href', '/zones/8?farm=1')
  await assistant.getByRole('button', { name: 'Остановить ручной полив' }).click()
  await expect(assistant.getByText('Остановить полив в зоне Рассада')).toBeVisible()
  expect(executions).toBe(0)
  await assistant.getByRole('button', { name: 'Подтвердить', exact: true }).click()
  await expect(assistant.getByRole('status')).toHaveText('Полив остановлен.')
  expect(executions).toBe(1)
})

test('ожидание шага, сохранение последнего состояния при 503 и восстановление', async ({ page }) => {
  let phase: 'idle' | 'pending' | 'failure' | 'done' = 'idle'
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/simulation/step') {
      expect(route.request().method()).toBe('POST')
      phase = 'pending'
      return route.fulfill({ status: 202, json: { ...dashboard.simulation, pending_step: true } })
    }
    if (url.pathname !== '/api/v1/dashboard') return
    if (phase === 'failure') return route.fulfill({ status: 503, json: error('UNAVAILABLE', 'Симулятор временно недоступен.') })
    if (phase === 'pending') return route.fulfill({ json: { ...dashboard, simulation: { ...dashboard.simulation, pending_step: true } } })
    if (phase === 'done') return route.fulfill({ json: {
      ...dashboard, simulation: { ...dashboard.simulation, tick_no: 1, simulated_at: '2026-01-01T10:35:00Z' },
      resources: { ...resources, water_l: 175 },
    } })
  })

  await openAsOperator(page, '/')
  const step = page.getByRole('button', { name: 'Шаг +5 мин' })
  await step.click()
  await expect(page.getByText('В ожидании шага')).toBeVisible()
  await expect(step).toBeDisabled()
  await expect(page.getByRole('main')).toContainText('180')
  phase = 'failure'
  await expect(page.getByRole('alert')).toContainText('Показаны данные последнего успешного обновления.')
  await expect(page.getByRole('main')).toContainText('180')
  phase = 'done'
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByRole('main')).toContainText('13:35')
  await expect(page.getByRole('main')).toContainText('175')
  await expect(step).toBeEnabled()
})

test('повтор пополнения после перезагрузки использует тот же UUID', async ({ page }) => {
  const operationKeys: string[] = []
  await intercept(page, (route, url) => {
    if (url.pathname !== '/api/v1/resources/water/refill') return
    const payload = route.request().postDataJSON() as { quantity_l: number; operation_key: string }
    expect(payload.quantity_l).toBe(50)
    operationKeys.push(payload.operation_key)
    return operationKeys.length === 1
      ? route.fulfill({ status: 503, json: error('UNAVAILABLE', 'Подтверждение потеряно, повторите запрос.') })
      : route.fulfill({ json: { water_l: 230, movement_id: 1, quantity_l: 50 } })
  })

  await openAsOperator(page, '/resources')
  await page.getByLabel('Объём, л').fill('50')
  await page.getByRole('button', { name: 'Пополнить' }).click()
  await expect(page.getByRole('alert')).toContainText('Подтверждение потеряно')
  await page.reload()
  await expect(page).toHaveURL('/login')
  await submitLogin(page)
  await expect(page).toHaveURL('/resources')
  await expect(page.getByLabel('Объём, л')).toHaveValue('50')
  await page.getByRole('button', { name: 'Пополнить' }).click()
  await expect(page.getByText('Добавлено 50 л воды.')).toBeVisible()
  expect(operationKeys).toHaveLength(2)
  expect(operationKeys[0]).toMatch(/^[a-f\d]{8}-[a-f\d-]{27}$/i)
  expect(operationKeys[1]).toBe(operationKeys[0])
})

test('E12: контрольные числа, взвешенный итог и урожай за весь цикл', async ({ page }) => {
  const zone: ZoneReport = {
    zone_id: 1, zone_name: 'Зона A', water_l: 10, energy_kwh: 0.1333, resource_cost: 1.6665,
    good_kg: 13, waste_kg: 3, pump_runtime_min: 10, fan_runtime_min: 10,
    readings_count: 4, out_of_range_count: 1, out_of_range_pct: 25,
  }
  const totals: ReportTotals = {
    water_l: 10, energy_kwh: 0.1333, resource_cost: 1.6665, good_kg: 13, waste_kg: 3,
    pump_runtime_min: 10, fan_runtime_min: 10, readings_count: 5, out_of_range_count: 2, out_of_range_pct: 40,
  }
  const quiet: ZoneReport = {
    zone_id: 3, zone_name: 'Зона C', water_l: 0, energy_kwh: 0, resource_cost: 0, good_kg: 0, waste_kg: 0,
    pump_runtime_min: 0, fan_runtime_min: 0, readings_count: 0, out_of_range_count: 0, out_of_range_pct: null,
  }
  const other: ZoneReport = {
    ...quiet, zone_id: 2, zone_name: 'Зона B', readings_count: 1, out_of_range_count: 1, out_of_range_pct: 100,
  }
  const planting: PlantingReport = {
    planting_id: 1, zone_id: 1, crop_name: 'Томаты', status: 'ACTIVE', expected_kg: 150,
    good_kg: 18, waste_kg: 3, yield_kg_m2: 0.36, completion_pct: 12, planted_at: '2026-01-01T08:00:00Z', finished_at: null,
  }
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/dashboard') {
      return route.fulfill({ json: { ...dashboard, zones: [zone, other, quiet].map((row) => ({
        ...emptyZone, id: row.zone_id, name: row.zone_name,
      })) } })
    }
    if (url.pathname === '/api/v1/reports/zones') {
      const selected = url.searchParams.get('zone_id')
      const items = selected ? [zone, other, quiet].filter((row) => String(row.zone_id) === selected) : [zone, other, quiet]
      return route.fulfill({ json: { from: url.searchParams.get('from'), to: url.searchParams.get('to'), items, totals: selected ? items[0] : totals } })
    }
    if (url.pathname === '/api/v1/reports/plantings') return route.fulfill({ json: { items: [planting] } })
  })

  await openAsOperator(page, '/reports')
  await page.getByLabel('Начало периода', { exact: true }).fill('01.01.2026, 13:00')
  await page.getByLabel('Конец периода', { exact: true }).fill('01.01.2026, 13:30')
  const query = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return url.pathname === '/api/v1/reports/zones' && url.searchParams.get('from') === '2026-01-01T10:00:00.000Z'
  })
  await page.getByRole('button', { name: 'Применить' }).click()
  expect(new URL((await query).url()).searchParams.get('to')).toBe('2026-01-01T10:30:00.000Z')
  const zoneRow = (name: string) => page.getByRole('row').filter({
    has: page.getByRole('rowheader', { name, exact: true }),
  })
  const area = zoneRow('Зона A')
  await expect(area.getByRole('cell', { name: '10', exact: true }).first()).toBeVisible()
  await expect(area.getByRole('cell', { name: '13', exact: true })).toBeVisible()
  await expect(area).toContainText('0,1333')
  await expect(area).toContainText('1,67')
  await expect(area).toContainText('25%')
  await expect(zoneRow('Зона B')).toContainText('100%')
  await expect(zoneRow('Зона C')).toContainText('—')
  await expect(page.getByRole('row', { name: /Итого/ })).toContainText('40%')
  const crop = page.getByRole('row', { name: /Томаты/ })
  await expect(crop).toContainText('18')
  await expect(crop).toContainText('0,36')
  await expect(crop).toContainText('12%')
  const zoneFilter = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return url.pathname === '/api/v1/reports/zones' && url.searchParams.get('zone_id') === '1'
  })
  await page.getByLabel('Зона', { exact: true }).selectOption('1')
  await zoneFilter
  await expect(zoneRow('Зона B')).toHaveCount(0)
  await expect(page.getByRole('row', { name: /Итого/ })).toContainText('25%')
})

test('фильтр периода следует за модельным временем и сохраняет незаконченный ввод', async ({ page }) => {
  let latest = simulatedAt
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/dashboard') {
      return route.fulfill({ json: { ...dashboard, simulation: { ...dashboard.simulation, simulated_at: latest } } })
    }
    if (url.pathname === '/api/v1/reports/zones') {
      return route.fulfill({ json: { from: url.searchParams.get('from'), to: url.searchParams.get('to'), items: [], totals: {} } })
    }
    if (url.pathname === '/api/v1/reports/plantings') return route.fulfill({ json: { items: [] } })
  })

  await openAsOperator(page, '/reports')
  const start = page.getByLabel('Начало периода', { exact: true })
  const end = page.getByLabel('Конец периода', { exact: true })
  await expect(end).toHaveValue('01.01.2026, 13:31')

  latest = '2026-01-01T10:35:00Z'
  await expect(end).toHaveValue('01.01.2026, 13:36')
  await start.fill('01.01.2026, 13:00')
  latest = '2026-01-01T10:40:00Z'
  await expect(page.getByText('1 янв. 2026 г., 13:41', { exact: false })).toBeVisible()
  await expect(start).toHaveValue('01.01.2026, 13:00')
  await expect(end).toHaveValue('01.01.2026, 13:36')

  const applied = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return url.pathname === '/api/v1/reports/zones'
      && url.searchParams.get('from') === '2026-01-01T10:00:00.000Z'
      && url.searchParams.get('to') === '2026-01-01T10:36:00.000Z'
  })
  await page.getByRole('button', { name: 'Применить' }).click()
  await applied
})

test('календарь доступен с клавиатуры и передаёт московское время в UTC', async ({ page }) => {
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/reports/zones') {
      return route.fulfill({ json: { from: url.searchParams.get('from'), to: url.searchParams.get('to'), items: [], totals: {} } })
    }
    if (url.pathname === '/api/v1/reports/plantings') return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 360, height: 800 })
  await openAsOperator(page, '/reports')
  const end = page.getByLabel('Конец периода', { exact: true })
  const calendar = page.getByRole('button', { name: 'Календарь · конец периода' })
  await calendar.click()
  const dialog = page.getByRole('dialog', { name: 'Конец периода' })
  const firstDay = dialog.getByRole('button', { name: '1 января 2026 г.', exact: true })
  await expect(firstDay).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(calendar).toBeFocused()
  await expect(end).toHaveValue('01.01.2026, 13:31')

  await calendar.click()
  await expect(firstDay).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(dialog.getByRole('button', { name: '2 января 2026 г.', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await dialog.getByLabel('Время').fill('14:20')
  await dialog.getByRole('button', { name: 'Выбрать' }).click()
  await expect(end).toHaveValue('02.01.2026, 14:20')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)

  const start = page.getByLabel('Начало периода', { exact: true })
  await start.fill('31.02.2026, 13:00')
  const apply = page.getByRole('button', { name: 'Применить' })
  await apply.click()
  await expect(page.getByRole('alert')).toContainText('ДД.ММ.ГГГГ')
  await start.fill('01.01.2026, 13:00')
  const applied = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return url.pathname === '/api/v1/reports/zones' && url.searchParams.get('to') === '2026-01-02T11:20:00.000Z'
  })
  await apply.click()
  await applied
})

test('на ширине 768 px меню доступно по имени и с клавиатуры', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 })
  await intercept(page, () => undefined)
  await openAsOperator(page, '/')
  const menu = page.getByRole('navigation', { name: 'Разделы SmartFarm' })
  const link = menu.getByRole('link', { name: 'Ресурсы' })
  await link.focus()
  await expect(link).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/resources')
  await expect(page.getByRole('main')).toBeFocused()
})

test('E14: прямой маршрут требует входа, пароль не остаётся в поле, запросы получают Bearer', async ({ page }) => {
  let protectedRequests = 0
  await intercept(page, (route, url) => {
    if (url.pathname !== '/api/v1/auth/login') {
      protectedRequests += 1
      return
    }
    const input = route.request().postDataJSON() as { password: string }
    return input.password === credentials.password
      ? route.fulfill({ json: { access_token: token, token_type: 'bearer', expires_in: 900 } })
      : route.fulfill({ status: 401, json: error('INVALID_CREDENTIALS', 'Неверное имя пользователя или пароль.') })
  })

  await page.goto('/resources')
  await expect(page.getByRole('heading', { name: 'Вход оператора' })).toBeVisible()
  await expect(page).toHaveURL('/login')
  await expect(page.getByText('Вода в баке')).toHaveCount(0)
  expect(protectedRequests).toBe(0)
  await submitLogin(page, 'wrong-password')
  await expect(page.getByRole('alert')).toContainText('Неверное имя пользователя или пароль.')
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveValue('')
  expect(protectedRequests).toBe(0)

  await submitLogin(page)
  await expect(page).toHaveURL('/resources')
  await expect(page.getByText('Вода в баке')).toBeVisible()
  expect(protectedRequests).toBeGreaterThan(0)
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.cookie]))
  expect(stored).not.toContain(token)

  await expect(page.getByRole('button', { name: 'Выйти', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Профиль и настройки', exact: true }).click()
  await expect(page.getByRole('heading', { name: credentials.username, exact: true })).toBeVisible()
  await page.getByRole('link', { name: /Оформление/ }).click()
  await expect(page).toHaveURL('/appearance')
  await page.getByRole('link', { name: 'Профиль', exact: true }).click()
  await expect(page).toHaveURL('/profile')
  await page.getByRole('button', { name: 'Выйти' }).click()
  await expect(page).toHaveURL('/login')
  await expect(page.getByText('Вода в баке')).toHaveCount(0)
})

test('E14: Retry-After блокирует повторную отправку до окончания паузы', async ({ page }) => {
  let attempted = 0
  await intercept(page, (route, url) => {
    if (url.pathname !== '/api/v1/auth/login') return
    attempted++
    return route.fulfill({
      status: 429, headers: { 'Retry-After': '2' },
      json: error('TOO_MANY_ATTEMPTS', 'Слишком много попыток входа.'),
    })
  })
  await page.goto('/login')
  await submitLogin(page)
  await expect(page.getByRole('alert')).toContainText(/Повторите через \d с/)
  const button = page.getByRole('button', { name: 'Войти', exact: true })
  await expect(button).toBeDisabled()
  await expect(button).toBeEnabled({ timeout: 5000 })
  expect(attempted).toBe(1)
})

test('E15: срок истекает в браузере без изменения модельного времени', async ({ page }) => {
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/auth/login') {
      return route.fulfill({ json: { access_token: token, token_type: 'bearer', expires_in: 2 } })
    }
  })
  await openAsOperator(page, '/resources')
  await expect(page.getByText('Вода в баке')).toBeVisible()
  await expect(page).toHaveURL('/login')
  await expect(page.getByRole('alert')).toContainText('Сеанс завершён. Войдите снова.')
  await expect(page.getByText('Вода в баке')).toHaveCount(0)
})

test('E15: 401 возвращает на экран входа и команда не повторяется после входа', async ({ page }) => {
  let commands = 0
  await intercept(page, (route, url) => {
    if (url.pathname !== '/api/v1/simulation/step') return
    commands++
    return route.fulfill({ status: 401, json: error('UNAUTHORIZED', 'Сеанс завершён.') })
  })
  await openAsOperator(page, '/')
  await page.getByRole('button', { name: 'Шаг +5 мин' }).click()
  await expect(page).toHaveURL('/login')
  await expect(page.getByText('Вода в баке')).toHaveCount(0)
  await submitLogin(page)
  await expect(page.getByRole('button', { name: 'Шаг +5 мин' })).toBeEnabled()
  expect(commands).toBe(1)
})

const crop: Crop = {
  id: 1, name: 'Томаты', growth_days: 90, yield_kg_m2: 3,
  moisture_min: 55, moisture_target: 65, moisture_max: 75, temp_min: 20, temp_target: 25, temp_max: 28,
}
const emptyZone: ZoneOverview = {
  id: 4, name: 'Зона D', greenhouse_id: 1, greenhouse_name: 'Теплица 1', area_m2: 40,
  active_planting_id: null, planting: null, scenario: 'NORMAL', active_alert_count: 0,
  sensors: [
    { id: 1, kind: 'TEMP', status: 'ONLINE', value: 24, measured_at: simulatedAt, is_stale: false },
    { id: 2, kind: 'MOISTURE', status: 'OFFLINE', value: 65, measured_at: simulatedAt, is_stale: true },
  ],
  equipment: [],
}
const plantingSeed: Planting = {
  id: 9, zone_id: 4, crop_id: 1, crop_name: crop.name, quantity: 20, status: 'ACTIVE',
  planted_at: simulatedAt, expected_at: '2026-04-01T10:30:00Z', finished_at: null,
  expected_kg: 120, area_m2_snapshot: 40,
  moisture_min: 55, moisture_target: 65, moisture_max: 75, temp_min: 20, temp_target: 25, temp_max: 28,
}

test('T019: медленный REST-ответ дашборда не накладывается на следующий опрос', async ({ page }) => {
  let observe = false
  let inflight = 0
  let maxInflight = 0
  let reads = 0
  await intercept(page, (route, url) => {
    if (url.pathname !== '/api/v1/dashboard') return
    if (!observe) return route.fulfill({ json: dashboard })
    return (async () => {
      reads++
      maxInflight = Math.max(maxInflight, ++inflight)
      if (reads === 1) await new Promise((resolve) => setTimeout(resolve, 2300))
      await route.fulfill({ json: dashboard })
      inflight--
    })()
  })
  await openAsOperator(page, '/')
  await expect(page.getByRole('heading', { name: 'Состояние зон' })).toBeVisible()
  observe = true
  await expect.poll(() => reads).toBe(1)
  await expect.poll(() => reads, { timeout: 6000 }).toBeGreaterThanOrEqual(2)
  expect(maxInflight).toBe(1)
})

test('T023: сценарий зоны, режим и ручная команда идут через REST', async ({ page }) => {
  let pump: Equipment = {
    id: 7, zone_id: 4, mode: 'AUTO', kind: 'PUMP', is_on: false, manual_requested: false, power_kw: 0.3, flow_l_min: 1,
  }
  let scenario = emptyZone.scenario
  let simulation = dashboard.simulation
  await intercept(page, (route, url) => {
    const req = route.request()
    if (url.pathname === '/api/v1/dashboard') return route.fulfill({ json: { ...dashboard, simulation, zones: [emptyZone] } })
    if (url.pathname === '/api/v1/simulation/mode') {
      expect(req.method()).toBe('POST')
      const requested = req.postDataJSON() as { mode: 'RUNNING' | 'PAUSED' }
      expect(requested.mode).toBe(simulation.mode === 'PAUSED' ? 'RUNNING' : 'PAUSED')
      simulation = { ...simulation, mode: requested.mode }
      return route.fulfill({ json: simulation })
    }
    if (url.pathname === '/api/v1/zones/4') return route.fulfill({ json: { ...emptyZone, scenario, equipment: [pump] } })
    if (url.pathname === '/api/v1/plantings' || url.pathname === '/api/v1/zones/4/readings') return route.fulfill({ json: { items: [] } })
    if (url.pathname === '/api/v1/crops') return route.fulfill({ json: { items: [crop] } })
    if (url.pathname === '/api/v1/zones/4/scenario') {
      expect(req.method()).toBe('PUT')
      expect(req.postDataJSON()).toEqual({ scenario: 'HOT' })
      scenario = 'HOT'
      return route.fulfill({ json: { zone_id: 4, scenario } })
    }
    if (url.pathname === '/api/v1/equipment/7/mode') {
      expect(req.method()).toBe('PATCH')
      expect(req.postDataJSON()).toEqual({ mode: 'MANUAL' })
      pump = { ...pump, mode: 'MANUAL' }
      return route.fulfill({ json: pump })
    }
    if (url.pathname === '/api/v1/equipment/7/command') {
      expect(req.method()).toBe('POST')
      expect(req.postDataJSON()).toEqual({ command: 'ON' })
      pump = { ...pump, is_on: true, manual_requested: true }
      return route.fulfill({ json: pump })
    }
  })
  await openAsOperator(page, '/')
  await page.getByRole('button', { name: 'Запустить', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Шаг +5 мин' })).toBeDisabled()
  await page.getByRole('button', { name: 'Пауза', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Шаг +5 мин' })).toBeEnabled()
  await page.getByRole('main').getByRole('link', { name: /Зона D/ }).click()
  await expect(page.getByText('Отключён', { exact: true })).toBeVisible()
  await expect(page.getByText('Нет показаний за этот период').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Вкл.' })).toBeDisabled()
  await page.getByLabel('Сценарий зоны').selectOption('HOT')
  await expect(page.getByLabel('Сценарий зоны')).toHaveValue('HOT')
  await page.getByLabel('Режим · Насос').selectOption('MANUAL')
  await page.getByRole('button', { name: 'Вкл.' }).click()
  await expect(page.getByText('Включён', { exact: true })).toBeVisible()
})

test('T029 и T031: посадка, два сбора, ошибка формы и история после завершения', async ({ page }) => {
  let planting: Planting | null = null
  let finished: Planting | null = null
  const harvests: Harvest[] = []
  await intercept(page, (route, url) => {
    const req = route.request()
    if (url.pathname === '/api/v1/zones/4') return route.fulfill({ json: { ...emptyZone, planting, active_planting_id: planting?.id ?? null } })
    if (url.pathname === '/api/v1/zones/4/readings') return route.fulfill({ json: { items: [] } })
    if (url.pathname === '/api/v1/crops') return route.fulfill({ json: { items: [crop] } })
    if (url.pathname === '/api/v1/plantings' && req.method() === 'GET') return route.fulfill({ json: { items: finished ? [finished] : [] } })
    if (url.pathname === '/api/v1/plantings' && req.method() === 'POST') {
      expect(req.postDataJSON()).toEqual({ zone_id: 4, crop_id: 1, quantity: 20 })
      planting = plantingSeed
      return route.fulfill({ status: 201, json: planting })
    }
    if (url.pathname === '/api/v1/plantings/9/harvests') {
      if (req.method() === 'GET') return route.fulfill({ json: { items: harvests } })
      const { total_kg, waste_kg } = req.postDataJSON() as { total_kg: number; waste_kg: number }
      if (waste_kg > total_kg) return route.fulfill({
        status: 422, json: error('VALIDATION_ERROR', 'Брак больше общей массы.'),
      })
      const harvest = { id: harvests.length + 1, planting_id: 9, harvested_at: simulatedAt, total_kg, waste_kg, good_kg: total_kg - waste_kg }
      harvests.push(harvest)
      return route.fulfill({ status: 201, json: harvest })
    }
    if (url.pathname === '/api/v1/plantings/9/finish') {
      finished = { ...plantingSeed, status: 'FINISHED', finished_at: simulatedAt }
      planting = null
      return route.fulfill({ json: finished })
    }
  })
  await openAsOperator(page, '/zones/4')
  await page.getByLabel('Культура').selectOption('1')
  await page.getByRole('button', { name: 'Создать посадку' }).click()
  const save = page.getByRole('dialog').getByRole('button', { name: 'Сохранить' })
  for (const [total, waste] of [['12', '2'], ['4', '1'], ['4', '9']]) {
    await page.getByRole('button', { name: 'Добавить сбор' }).click()
    await page.getByLabel('Общая масса, кг').fill(total)
    await page.getByLabel('Брак, кг').fill(waste)
    await save.click()
    if (waste !== '9') await expect(page.getByRole('dialog')).toBeHidden()
  }
  await expect(page.getByRole('alert')).toContainText('Брак больше общей массы.')
  await expect(page.getByLabel('Брак, кг')).toHaveValue('9')
  await page.getByRole('dialog').getByRole('button', { name: 'Отмена' }).click()
  await expect(page.getByText('13 / 120 кг')).toBeVisible()
  await page.getByRole('button', { name: 'Завершить посадку' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Завершить' }).click()
  await expect(page.getByRole('button', { name: 'Создать посадку' })).toBeVisible()
  await page.getByText('Завершённые посадки (1)').click()
  await expect(page.getByText('13 / 120 кг')).toBeVisible()
  expect(harvests).toHaveLength(2)
})

test('T039: подтверждение остаётся в активных событиях, фильтр журнала отправляет kind', async ({ page }) => {
  let alert: Alert = {
    id: 2, farm_id: 1, zone_id: null, code: 'WATER_EMPTY', severity: 'CRITICAL', status: 'OPEN',
    opened_at: simulatedAt, acknowledged_at: null, resolved_at: null,
  }
  const movement: Movement = {
    id: 1, kind: 'WATER_L', direction: 'REFILL', quantity: 180, unit_price: 0.1,
    occurred_at: simulatedAt, run_id: null, zone_id: null, operation_key: 'seed-water',
  }
  const filters = new Set<string | null>()
  await intercept(page, (route, url) => {
    if (url.pathname === '/api/v1/alerts') {
      filters.add(url.searchParams.get('active_only'))
      return route.fulfill({ json: { items: [alert], total: 1 } })
    }
    if (url.pathname === '/api/v1/alerts/2/ack') {
      expect(route.request().method()).toBe('POST')
      alert = { ...alert, status: 'ACKNOWLEDGED', acknowledged_at: simulatedAt }
      return route.fulfill({ json: alert })
    }
    if (url.pathname === '/api/v1/resources/movements') {
      const match = url.searchParams.get('kind') !== 'ENERGY_KWH'
      return route.fulfill({ json: { items: match ? [movement] : [], total: match ? 1 : 0 } })
    }
  })
  await openAsOperator(page, '/alerts')
  await page.getByRole('button', { name: 'Подтвердить' }).click()
  await expect(page.getByText('Подтверждено', { exact: true })).toBeVisible()
  await expect(page.getByText('В баке закончилась вода')).toBeVisible()
  expect([...filters]).toEqual(['true'])
  const history = page.waitForRequest((request) => new URL(request.url()).searchParams.get('active_only') === 'false')
  await page.getByRole('button', { name: 'Вся история' }).click()
  await history
  await expect(page.getByText('В баке закончилась вода')).toBeVisible()
  expect([...filters]).toEqual(['true', 'false'])

  await page.getByRole('navigation').getByRole('link', { name: 'Ресурсы' }).click()
  await expect(page.getByText('Пополнение воды')).toBeVisible()
  const applied = page.waitForRequest((request) => new URL(request.url()).searchParams.get('kind') === 'ENERGY_KWH')
  await page.getByRole('group', { name: 'Ресурс' }).getByRole('button', { name: 'Энергия' }).click()
  await applied
  await expect(page.getByText('Движений за этот период нет')).toBeVisible()
})

test('T029: ошибка сохранения зоны оставляет имя и площадь в форме', async ({ page }) => {
  const zones: Zone[] = []
  let sequence = 0
  await intercept(page, (route, url) => {
    const req = route.request()
    if (url.pathname === '/api/v1/farms') return route.fulfill({ json: { items: [{ id: 1, name: 'Ферма', greenhouses: [{ id: 1, name: 'Теплица 1', zones }] }] } })
    if (url.pathname === '/api/v1/crops') return route.fulfill({ json: { items: [crop] } })
    if (url.pathname === '/api/v1/zones') {
      const draft = req.postDataJSON() as Pick<Zone, 'name' | 'area_m2' | 'greenhouse_id'>
      expect(draft).toEqual({ name: 'Зона E', area_m2: 30, greenhouse_id: 1 })
      if (sequence++ === 0) return route.fulfill({ status: 409, json: error('DUPLICATE_NAME', 'Такая зона уже есть.') })
      const created = { ...draft, id: 5, active_planting_id: null }
      zones.push(created)
      return route.fulfill({ status: 201, json: created })
    }
    if (url.pathname === '/api/v1/zones/5' && req.method() === 'DELETE') {
      zones.pop()
      return route.fulfill({ status: 204 })
    }
  })
  await openAsOperator(page, '/farm')
  await page.getByRole('button', { name: 'Добавить зону' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название').fill('Зона E')
  await dialog.getByLabel('Площадь, м²').fill('30')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Такая зона уже есть.')
  await expect(dialog.getByLabel('Название')).toHaveValue('Зона E')
  await expect(dialog.getByLabel('Площадь, м²')).toHaveValue('30')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('link', { name: 'Зона E' })).toBeVisible()
  await page.getByRole('button', { name: 'Удалить Зона E' }).click()
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Зона E' })).toHaveCount(0)
})


test('тему входа можно менять до авторизации, выбор и иллюстрация сохраняются', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/login')
  const selector = page.getByRole('combobox', { name: 'Тема оформления' })
  const artwork = page.locator('.login-illustration canvas')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(artwork).toBeInViewport()
  await expect.poll(() => artwork.evaluate((canvas: HTMLCanvasElement) =>
    canvas.width > 0 && !!canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0),
  )).toBe(true)
  await selector.selectOption('light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.reload()
  await expect(selector).toHaveValue('light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.setViewportSize({ width: 375, height: 812 })
  const form = await page.getByRole('button', { name: 'Войти', exact: true }).boundingBox()
  const drawing = await artwork.boundingBox()
  expect(form!.y + form!.height).toBeLessThan(drawing!.y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await selector.selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})
