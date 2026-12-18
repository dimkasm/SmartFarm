import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

test.beforeAll(async ({ request }) => {
  const health = await request.get('/api/v1/health', { timeout: 5000, maxRedirects: 0 }).catch(() => undefined)
  if (!health?.ok()) throw new Error('SmartFarm API недоступен. Запустите backend и PostgreSQL перед live-проверкой.')
  expect(await health.json()).toMatchObject({ status: 'ok', db: true })
})

test('REST защищает чтение и команды, health и прямые ссылки доступны без токена', async ({ request }) => {
  for (const path of ['/farms', '/farms/1', '/greenhouses/2', '/appearance', '/profile']) {
    const shell = await request.get(path)
    expect(shell.status()).toBe(200)
    expect(shell.headers()['content-type']).toContain('text/html')
  }
  for (const headers of [{}, { Authorization: 'Bearer invalid-token' }]) {
    const read = await request.get('/api/v1/dashboard', { headers })
    expect(read.status()).toBe(401)
    expect(read.headers()['www-authenticate']).toMatch(/^Bearer\b/i)
    expect(await read.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
    expect((await request.get('/api/v1/farms', { headers })).status()).toBe(401)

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
  await page.getByRole('link', { name: 'Профиль и настройки', exact: true }).click()
  await expect(page.getByRole('heading', { name: username, exact: true })).toBeVisible()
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

async function openAiSection(page: Page, setting: string, section: string) {
  const { username, password } = credentials()
  await page.goto('/profile?farm=all')
  await page.getByLabel('Имя пользователя').fill(username)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  const control = page.getByRole('switch', { name: setting, exact: true })
  if (!await control.isChecked()) {
    await control.click()
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  }
  await page.getByRole('navigation', { name: 'Разделы SmartFarm' }).getByRole('link', { name: section, exact: true }).click()
}

test('дежурный оформляет пополнение в PostgreSQL после подтверждения', async ({ page }) => {
  test.skip(process.env.SMARTFARM_E2E_ASSISTANT !== '1', 'Используйте изолированный стенд с фикстурой сводки.')
  await openAiSection(page, 'ИИ-аватар', 'Дежурный')
  await page.getByRole('link', { name: 'Демо сводки · Северная' }).click()
  const readWater = async () => {
    const response = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/assistant') && response.status() === 200)
    await page.getByLabel('Вопрос дежурному').fill('Сколько воды в баке?')
    await page.getByLabel('Вопрос дежурному').press('Enter')
    const { evidence } = await (await response).json()
    return Number(evidence.find((fact: { kind: string }) => fact.kind === 'water').value)
  }
  const initial = await readWater()
  await page.getByLabel('Пополнение бака, л').fill('12.5')
  await page.getByRole('button', { name: 'Подготовить пополнение' }).click()
  await expect(page.getByText('Добавить 12,5 л воды')).toBeVisible()
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  expect(await readWater()).toBe(initial)
  await page.getByRole('button', { name: 'Подготовить пополнение' }).click()
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click()
  await expect(page.getByText(/Пополнение записано/)).toBeVisible()
  expect(await readWater()).toBe(initial + 12.5)
  await page.getByRole('link', { name: 'Открыть результат' }).click()
  await expect(page.getByRole('heading', { name: 'Журнал движений' })).toBeVisible()
})

test('сводка двух ферм открывает измерение, полив и инцидент из PostgreSQL', async ({ page }) => {
  test.skip(process.env.SMARTFARM_E2E_BRIEFING !== '1', 'Загрузите изолированную фикстуру farm_briefing.sql.')
  await openAiSection(page, 'ИИ-отчёты', 'Сводка')
  const summary = page.getByRole('region', { name: 'Результат сводки' })
  await page.getByRole('main').getByRole('link', { name: 'Демо сводки · Северная' }).click()
  await expect(summary.getByText('Порог 35 %', { exact: true }).first()).toBeVisible()
  await expect(summary.getByText('Показания влажности устарели', { exact: false }).first()).toBeVisible()
  const moisture = summary.getByRole('listitem').filter({ hasText: 'Влажность ниже порога' })
  await moisture.getByText('Почему?', { exact: true }).click()
  await moisture.getByRole('link', { name: 'Влажность почвы' }).click()
  await expect(page.getByRole('heading', { name: 'Выбранное показание' })).toBeVisible()
  await expect(page.getByText('32 %', { exact: true }).first()).toBeVisible()
  await page.goBack()
  await summary.getByText('Последний полив по зонам').click()
  await expect(summary.getByText('Нет записи о поливе').first()).toBeVisible()
  await summary.getByRole('link', { name: /10:20/ }).click()
  await expect(page.getByRole('heading', { name: 'Выбранный запуск полива' })).toBeVisible()
  await expect(page.getByText('Автоматический полив', { exact: true })).toBeVisible()
  await page.goBack()
  await summary.getByRole('link', { name: 'Открыть событие' }).click()
  await expect(page.getByRole('heading', { name: 'Выбранное событие' })).toBeVisible()
  await expect(page.getByText('В баке закончилась вода', { exact: true }).first()).toBeVisible()

  await page.getByRole('navigation', { name: 'Разделы SmartFarm' }).getByRole('link', { name: 'Сводка', exact: true }).click()
  await page.getByRole('button', { name: 'Выбрать ферму · Демо сводки · Северная' }).click()
  await page.getByRole('group', { name: 'Рабочая ферма' }).getByRole('link', { name: 'Демо сводки · Долина' }).click()
  await expect(summary.getByRole('heading', { name: /Перегрев в зоне/i })).toBeVisible()
  await expect(summary.getByText('73 л', { exact: true })).toBeVisible()
  await expect(summary.getByText('Порог 35 %', { exact: true })).toHaveCount(0)
})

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

test('React: CRUD зон и культур, посадка и история двух сборов на реальном API', async ({ page }) => {
  test.skip(process.env.SMARTFARM_E2E_ALLOW_MUTATIONS !== '1', 'Запустите на отдельном проекте Compose с чистым seed.')
  await page.goto('/farm')
  const { username, password } = credentials()
  await page.getByLabel('Имя пользователя').fill(username)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page).toHaveURL('/farm')

  const main = page.getByRole('main')
  await main.getByRole('searchbox').fill('Теплица 02')
  await main.getByRole('link', { name: 'Теплица 2', exact: true }).click()
  await expect(page).toHaveURL(/\/greenhouses\/2/)
  await expect(main.getByRole('heading', { name: 'Зоны теплицы' })).toBeVisible()
  await expect(main.getByRole('table')).toContainText('Салат')
  const floor = main.getByRole('group', { name: 'Зоны на плане' })
  await expect(floor.getByRole('button', { name: 'C', exact: true })).toContainText('Салат')
  await floor.getByRole('button', { name: 'D', exact: true }).click()
  const inspector = main.getByRole('complementary', { name: 'Выбранная зона' })
  await expect(inspector.getByRole('heading', { name: 'D', exact: true })).toBeVisible()
  await expect(inspector.getByRole('link', { name: 'Открыть зону для посадки' })).toHaveAttribute('href', /\/zones\/4/)
  await expect(main.getByRole('navigation', { name: 'Теплицы фермы' }).getByRole('link', { name: 'Теплица 2' })).toHaveAttribute('aria-current', 'page')
  await main.getByRole('button', { name: 'Добавить зону' }).click()
  await expect(page.getByRole('dialog').getByLabel('Теплица')).toHaveValue('2')
  await page.getByRole('dialog').getByRole('button', { name: 'Отмена' }).click()
  await page.goBack()
  await expect(main.getByRole('searchbox')).toHaveValue('Теплица 02')
  await main.getByRole('searchbox').fill('')
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: 'Сохранить', exact: true })
  await main.getByRole('button', { name: 'Добавить зону' }).click()
  await dialog.getByLabel('Название').fill('Зона приёмки')
  await dialog.getByLabel('Площадь, м²').fill('25')
  await save.click()
  await expect(main.getByRole('link', { name: 'Зона приёмки', exact: true })).toBeVisible()

  await main.getByRole('button', { name: 'Изменить Зона приёмки' }).click()
  await dialog.getByLabel('Название').fill('Зона после правки')
  await save.click()
  await expect(main.getByRole('link', { name: 'Зона после правки', exact: true })).toBeVisible()
  await main.getByRole('button', { name: 'Удалить Зона после правки' }).click()
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()
  await expect(main.getByRole('link', { name: 'Зона после правки', exact: true })).toHaveCount(0)

  await main.getByRole('button', { name: 'Удалить A', exact: true }).click()
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('историю')
  await dialog.getByRole('button', { name: 'Отмена' }).click()
  await expect(main.getByRole('link', { name: 'A', exact: true })).toBeVisible()

  await main.getByRole('button', { name: 'Культуры', exact: true }).click()
  await main.getByRole('button', { name: 'Добавить сорт' }).click()
  await dialog.getByLabel('Название').fill('Редис приёмки')
  for (const [label, value] of [
    ['Дней до готовности', '20'], ['Урожайность, кг/м²', '3'],
    ['Влажность · минимум, %', '45'], ['Влажность · цель, %', '60'], ['Влажность · максимум, %', '75'],
    ['Температура · минимум, °C', '15'], ['Температура · цель, °C', '20'], ['Температура · максимум, °C', '25'],
  ]) {
    await dialog.getByLabel(label, { exact: true }).fill(value)
  }
  await save.click()
  await expect(main.getByRole('rowheader', { name: 'Редис приёмки' })).toBeVisible()
  await main.getByRole('button', { name: 'Изменить Редис приёмки' }).click()
  await dialog.getByLabel('Дней до готовности').fill('24')
  await save.click()
  await expect(main.getByRole('row', { name: /Редис приёмки/ })).toContainText('24')
  await main.getByRole('button', { name: 'Удалить Редис приёмки' }).click()
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()
  await expect(main.getByRole('rowheader', { name: 'Редис приёмки' })).toHaveCount(0)

  await main.getByRole('button', { name: 'Теплицы и зоны' }).click()
  await main.getByRole('link', { name: 'D', exact: true }).click()
  await expect(main.getByRole('heading', { name: 'Новая посадка' })).toBeVisible()
  await main.getByLabel('Культура').selectOption({ label: 'Томаты' })
  await main.getByLabel('Количество растений').fill('11')
  await main.getByRole('button', { name: 'Создать посадку' }).click()
  await expect(main.getByRole('heading', { name: 'Томаты' })).toBeVisible()
  await main.getByRole('button', { name: 'Изменить количество' }).click()
  await dialog.getByLabel('Количество растений').fill('14')
  await save.click()
  await expect(main.locator('.plant-summary')).toContainText('14')

  async function fillHarvest(total: string, waste: string) {
    await main.getByRole('button', { name: 'Добавить сбор' }).click()
    await dialog.getByLabel('Общая масса, кг').fill(total)
    await dialog.getByLabel('Брак, кг').fill(waste)
  }

  await fillHarvest('12', '13')
  const invalidHarvest = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/harvests'),
  )
  await save.click()
  expect((await invalidHarvest).status()).toBe(422)
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByLabel('Брак, кг')).toHaveValue('13')

  await dialog.getByLabel('Брак, кг').fill('2')
  await save.click()
  await expect(dialog).toBeHidden()
  await fillHarvest('4', '1')
  await save.click()
  await expect(main.getByText('13 / 120 кг')).toBeVisible()

  await main.getByRole('button', { name: 'Завершить посадку' }).click()
  await dialog.getByRole('button', { name: 'Завершить', exact: true }).click()
  await expect(main.getByRole('button', { name: 'Создать посадку' })).toBeVisible()
  await main.getByText('Завершённые посадки (1)').click()
  await expect(main.getByText('13 / 120 кг')).toBeVisible()
  await expect(main.getByRole('button', { name: 'Добавить сбор' })).toHaveCount(0)
})


test('четыре зоны в теплице, создание и переключение ферм через реальный API', async ({ page }) => {
  test.skip(process.env.SMARTFARM_E2E_ALLOW_MUTATIONS !== '1', 'Запустите на отдельном проекте Compose с чистым seed.')
  await page.goto('/greenhouses/1')
  const { username, password } = credentials()
  await page.getByLabel('Имя пользователя').fill(username)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  const floor = page.getByRole('group', { name: 'Зоны на плане' })
  await expect(floor.getByRole('button')).toHaveCount(2)
  await page.getByRole('button', { name: 'Редактировать план' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Площадь теплицы, м²')).toHaveValue('100')
  await expect(dialog.getByRole('button', { name: 'Убрать зону 1' })).toBeDisabled()
  await dialog.getByLabel('Количество зон').fill('4')
  await dialog.getByRole('button', { name: 'Разбить поровну' }).click()
  await expect(dialog.getByRole('region', { name: 'Предпросмотр плана' }).getByText('25 м²')).toHaveCount(4)
  const saved = page.waitForResponse((response) =>
    response.request().method() === 'PUT' && new URL(response.url()).pathname === '/api/v1/greenhouses/1',
  )
  await dialog.getByRole('button', { name: 'Сохранить план' }).click()
  expect((await saved).status()).toBe(200)
  await expect(floor.getByRole('button')).toHaveCount(4)
  await expect(floor.getByRole('button', { name: 'A', exact: true })).toContainText('25 м²')
  await expect(page.getByRole('complementary', { name: 'Выбранная зона' })).toContainText('Томаты')

  await test.step('Создать, переименовать и переключить ферму на ширине 360 px', async () => {
    await page.setViewportSize({ width: 360, height: 800 })
    const menu = page.getByRole('button', { name: 'Открыть меню' })
    const sidebar = page.getByRole('navigation', { name: 'Разделы SmartFarm' })
    await menu.click()
    await sidebar.getByRole('link', { name: 'Фермы', exact: true }).click()
    await page.getByRole('button', { name: 'Добавить ферму' }).click()
    await dialog.getByLabel('Название фермы').fill('Новая площадка')
    await dialog.getByRole('button', { name: 'Создать ферму' }).click()
    await expect(page.getByRole('heading', { name: 'Новая площадка' })).toBeVisible()
    await page.getByRole('button', { name: 'Переименовать Новая площадка' }).click()
    await dialog.getByLabel('Название фермы').fill('Тепличная долина')
    await dialog.getByRole('button', { name: 'Сохранить' }).click()
    await expect(dialog).toBeHidden()
    await page.getByRole('searchbox', { name: 'Поиск по ферме или теплице' }).fill('ДОЛИНА')
    await expect(page.getByRole('link', { name: 'Открыть SmartFarm' })).toHaveCount(0)
    await page.getByRole('link', { name: 'Открыть Тепличная долина' }).click()
    await expect(page).toHaveURL(/\/farms\/\d+\?farm=\d+/)
    await expect(page.getByRole('heading', { name: 'Тепличная долина' })).toBeVisible()
    await expect(page.getByText('Теплиц пока нет')).toBeVisible()
    await page.getByRole('link', { name: 'Каталог теплиц' }).click()
    await expect(page.getByRole('link', { name: 'Теплица 1' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Добавить теплицу' })).toBeVisible()
    await menu.click()
    const switcher = page.getByRole('button', { name: /^Выбрать ферму/ })
    await switcher.click()
    const farm = page.getByRole('group', { name: 'Рабочая ферма' })
    await expect(farm.getByRole('link', { name: 'Тепличная долина' })).toHaveAttribute('aria-current', 'true')
    await farm.getByRole('link', { name: 'SmartFarm', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Теплица 1', exact: true })).toBeVisible()
    await menu.click()
    await switcher.click()
    await farm.getByRole('link', { name: 'Все фермы' }).click()
    await expect(page).toHaveURL('/farm?farm=all')
    await expect(page.getByRole('link', { name: 'Теплица 1', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Добавить теплицу' })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  })
})
