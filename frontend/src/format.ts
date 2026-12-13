export const number = (value: number | null | undefined, digits = 1) =>
  value == null ? '—' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: digits }).format(value)
const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' })
const calendar = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Moscow' })
export const time = (value: string | null) => value ? clock.format(new Date(value)) : '—'
export const date = (value: string) => calendar.format(new Date(value))
export const timestamp = (value: string | null) => value ? `${date(value)}, ${time(value)}` : '—'
export const scenarioNames = { NORMAL: 'Обычный режим', DRY: 'Засуха', HOT: 'Жара', SENSOR_OFFLINE: 'Отказ датчика влажности' }
export const alertNames = {
  WATER_EMPTY: 'В баке закончилась вода', SENSOR_OFFLINE_MOISTURE: 'Датчик влажности отключён',
  SENSOR_OFFLINE_TEMP: 'Датчик температуры отключён', LOW_MOISTURE: 'Низкая влажность почвы', HIGH_TEMP: 'Перегрев в зоне',
}
