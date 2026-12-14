export interface Period { from: string; to: string }

const MOSCOW_OFFSET = 3 * 3_600_000

export function moscowDateTime(timestamp: number) {
  return new Date(timestamp + MOSCOW_OFFSET).toISOString().slice(0, 16)
}

export function formatPeriodInput(timestamp: number) {
  const [day, time] = moscowDateTime(timestamp).split('T')
  return `${day.split('-').reverse().join('.')}, ${time}`
}

export function parsePeriodInput(value: string) {
  const match = /^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{2}:\d{2})$/.exec(value.trim())
  if (!match) return NaN
  const [, day, month, year, time] = match
  if (year === '0000') return NaN
  const local = `${year}-${month}-${day}T${time}`
  const timestamp = Date.parse(`${local}+03:00`)
  return Number.isFinite(timestamp) && moscowDateTime(timestamp) === local ? timestamp : NaN
}

export function recentPeriod(now: string, hours = 24): Period {
  const timestamp = Date.parse(now)
  return {
    from: new Date(timestamp - hours * 3_600_000).toISOString(),
    to: new Date(Math.floor(timestamp / 60_000) * 60_000 + 60_000).toISOString(),
  }
}
