import type { Alert, Farm, Planting, Zone, ZoneOverview } from './api/types'
import { number } from './format'

export interface HouseEntry {
  farm: Farm
  house: Farm['greenhouses'][number]
  zones: { zone: Zone; live?: ZoneOverview }[]
}

export function houseIndex(farms: Farm[], zones: ZoneOverview[]): HouseEntry[] {
  const live = new Map(zones.map((zone) => [zone.id, zone]))
  return farms.flatMap((farm) => farm.greenhouses.map((house) => ({
    farm, house, zones: house.zones.map((zone) => ({ zone, live: live.get(zone.id) })),
  })))
}

export function zonePath(zone?: { name: string; greenhouse_name: string }, farm?: string) {
  return [farm, zone?.greenhouse_name, zone?.name].filter(Boolean).join(' / ')
}

export function farmName(farms: Farm[], zoneId: number) {
  return farms.find((farm) => farm.greenhouses.some((house) => house.zones.some((zone) => zone.id === zoneId)))?.name
}

const normalize = (value: string) => value.toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/\d+/g, (digits) => digits.replace(/^0+(?=\d)/, ''))
export function searchMatches(query: string, ...text: string[]) {
  const haystack = normalize(text.join(' '))
  return normalize(query).trim().split(/\s+/).every((word) => haystack.includes(word))
}

export function plantingTiming(planting: Planting, simulatedAt?: string) {
  if (!simulatedAt) return undefined
  const day = 86_400_000
  const modelTime = Date.parse(simulatedAt)
  const start = Date.parse(planting.planted_at)
  const end = Date.parse(planting.expected_at)
  if (![modelTime, start, end].every(Number.isFinite) || end <= start) return undefined
  const elapsed = Math.max(0, modelTime - start)
  const remaining = Math.ceil((end - modelTime) / day)
  return {
    elapsed: Math.floor(elapsed / day),
    progress: Math.min(100, 100 * elapsed / (end - start)),
    remaining: remaining > 0 ? `Ещё ${remaining} дн.` : 'Плановая дата наступила',
  }
}

export function alertReading(alert: Alert, zone?: ZoneOverview) {
  const temp = alert.code === 'HIGH_TEMP'
  if (!temp && alert.code !== 'LOW_MOISTURE') return undefined
  const sensor = zone?.sensors.find((item) => item.kind === (temp ? 'TEMP' : 'MOISTURE'))
  if (!sensor || sensor.status === 'OFFLINE' || sensor.is_stale || sensor.value === null) return undefined
  const threshold = temp ? zone?.planting?.temp_max : zone?.planting?.moisture_min
  const unit = temp ? ' °C' : '%'
  return `Сейчас ${number(sensor.value)}${unit}${threshold === undefined ? '' : `, порог ${number(threshold)}${unit}`}`
}

export function orderAlerts(a: Alert, b: Alert) {
  return Number(b.severity === 'CRITICAL') - Number(a.severity === 'CRITICAL')
    || Date.parse(b.opened_at) - Date.parse(a.opened_at) || b.id - a.id
}
