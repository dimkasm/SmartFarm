import { test, expect } from '@playwright/test'

test('Архив Картахены · периоды, пропуски и отчёты симуляции', async ({ page }) => {
  const username = process.env.SMARTFARM_E2E_USERNAME
  const password = process.env.SMARTFARM_E2E_PASSWORD
  test.skip(!username || !password, 'Нужен сервер с загруженным архивом и тестовым оператором.')
  test.setTimeout(60_000)
  await page.goto('/')
  await page.getByLabel('Имя пользователя').fill(username!)
  await page.locator('input[name=password]').fill(password!)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.getByRole('link', { name: 'Отчёты', exact: true }).first().click()
  await page.getByRole('button', { name: 'Климатический архив' }).click()
  const main = page.getByRole('main')
  await expect(main.getByRole('table', { name: 'Качество измерений' }).getByRole('row')).toHaveCount(14)
  const from = main.getByLabel('С (включительно)')
  const to = main.getByLabel('До (исключая)')
  const apply = main.getByRole('button', { name: 'Применить' })
  await from.fill('2024-03-06T23:57')
  await to.fill('2024-03-07T00:04')
  await main.getByLabel('Группировка').selectOption('hour')
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().includes('/reports/climate-archive?')),
    apply.click(),
  ])
  expect(new URL(response.url()).searchParams.has('farm')).toBeFalsy()
  expect((await response.json()).rows_count).toBe(7)
  await expect(main.getByRole('button', { name: /Температура · датчик 0/ })).toContainText('11,875')
  await main.getByRole('button', { name: /Температура · датчик 1/ }).click()
  await expect(main.getByText('Нет измерений этого сигнала за период')).toBeVisible()
  await to.fill('2024-03-06T23:57')
  await apply.click()
  await expect(main.getByText('За выбранный период записей нет')).toBeVisible()
  await main.getByRole('button', { name: 'Весь архив' }).click()
  await expect(main.getByText(/1\s*046\s*878 минутных записей/)).toBeVisible({ timeout: 25_000 })
  await main.getByLabel('Группировка').selectOption('hour')
  await expect(apply).toBeDisabled()
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await main.getByRole('button', { name: 'Симуляция' }).click()
  await expect(main.getByText('Итоги за период').or(main.getByText('Выберите ферму'))).toBeVisible()
})
