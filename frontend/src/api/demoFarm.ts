import type {
  Alert, Crop, Equipment, Farm, Harvest, Movement, Planting, PlantingReport, Reading,
  ReportTotals, Resources, Scenario, Sensor, SimState, ZoneOverview, ZoneReport,
} from './types'

const t0 = '2026-01-01T08:00:00.000Z'
const addTime = (time: string, minutes: number) => new Date(Date.parse(time) + minutes * 60_000).toISOString()
const round = (value: number, precision = 4) => Number(value.toFixed(precision))
const scale = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export const json = (value: unknown, status = 200) => Response.json(value, { status })
export const fail = (status: number, code: string, message: string) => json({ error: { code, message, details: {} } }, status)
export const invalid = (message: string) => fail(422, 'VALIDATION_ERROR', message)
export const missing = () => fail(404, 'NOT_FOUND', 'Запись не найдена.')

export function filterAlerts(alerts: Alert[], search: URLSearchParams) {
  const zoneId = search.get('zone_id')
  const severity = search.get('severity')
  return alerts.filter((alert) =>
    (search.get('active_only') === 'false' || alert.status !== 'RESOLVED')
    && (!zoneId || (zoneId === 'farm' ? alert.zone_id === null : alert.zone_id === Number(zoneId)))
    && (!severity || alert.severity === severity),
  ).sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at) || b.id - a.id)
}

export function paginated<T>(records: T[], search: URLSearchParams) {
  const offset = Number(search.get('offset') ?? '0')
  const limit = Number(search.get('limit') ?? '100')
  return json({ items: records.slice(offset, offset + limit), total: records.length })
}

export function createDemoFarm(farmId: number, name: string) {
  const crops: Crop[] = [
    { id: 1, name: 'Томаты', growth_days: 90, yield_kg_m2: 3, moisture_min: 55, moisture_target: 65, moisture_max: 75, temp_min: 20, temp_target: 25, temp_max: 28 },
    { id: 2, name: 'Огурцы', growth_days: 60, yield_kg_m2: 4, moisture_min: 60, moisture_target: 72, moisture_max: 85, temp_min: 21, temp_target: 26, temp_max: 30 },
    { id: 3, name: 'Салат', growth_days: 35, yield_kg_m2: 2, moisture_min: 50, moisture_target: 65, moisture_max: 80, temp_min: 15, temp_target: 20, temp_max: 24 },
  ]
  const sim: SimState = { simulated_at: t0, mode: 'PAUSED', pending_step: false, tick_no: 0, heartbeat_at: null, worker_alive: true }
  const resources: Resources = { water_l: farmId === 1 ? 180 : 240, water_price_per_l: 0.1, energy_price_per_kwh: 5 }
  const greenhouses = Array.from({ length: 10 }, (_, index) => ({
    id: farmId * 100 + index + 1,
    name: `Теплица ${String(index + 1).padStart(2, '0')}`,
  }))
  let sequence = farmId * 10000 + 1000
  let nextStepAt = Infinity
  function nextId() { return ++sequence }

  function makeZone(id: number, name: string, greenhouse: number, area: number, temperature: number | null, moisture: number | null): ZoneOverview {
    return {
      id, greenhouse_id: greenhouse, greenhouse_name: greenhouses.find((item) => item.id === greenhouse)!.name,
      name, area_m2: area, active_planting_id: null, scenario: 'NORMAL', planting: null, active_alert_count: 0,
      sensors: [
        { id: id * 2, kind: 'TEMP', status: 'ONLINE', value: temperature, measured_at: temperature === null ? null : t0, is_stale: temperature === null },
        { id: id * 2 + 1, kind: 'MOISTURE', status: 'ONLINE', value: moisture, measured_at: moisture === null ? null : t0, is_stale: moisture === null },
      ],
      equipment: [
        { id: id * 2, zone_id: id, kind: 'PUMP', mode: 'AUTO', is_on: false, manual_requested: false, power_kw: 0.3, flow_l_min: 1 },
        { id: id * 2 + 1, zone_id: id, kind: 'FAN', mode: 'AUTO', is_on: false, manual_requested: false, power_kw: 0.5, flow_l_min: 0 },
      ],
    }
  }

  const zones = greenhouses.flatMap((house, index) => ['A', 'B', 'C'].map((letter, column) => {
    const offset = index * 3 + column
    return makeZone(farmId * 1000 + offset + 1, `Зона ${letter}`, house.id,
      42 + (offset * 13 + farmId * 7) % 52, 21 + (offset * 17 + farmId * 3) % 9, 58 + (offset * 7) % 19)
  }))
  const plantingRecords: Planting[] = []
  const harvests: Harvest[] = []
  const readings: (Reading & { zone: number; planting: Planting | null })[] = []
  const movements: Movement[] = [{
    id: 1, kind: 'WATER_L', direction: 'REFILL', quantity: resources.water_l, unit_price: 0.1,
    occurred_at: t0, run_id: null, zone_id: null, operation_key: 'seed-water',
  }]
  const runtime: { zone: number; kind: Equipment['kind']; start: string; end: string }[] = []
  const alerts: Alert[] = []
  const appliedScenarios = new Map<number, Scenario>()
  const conditions = new Map(zones.map((zone) => [
    zone.id, { temperature: zone.sensors[0].value ?? 24, moisture: zone.sensors[1].value ?? 65 },
  ]))

  function plant(zone: ZoneOverview, crop: Crop, quantity: number) {
    const { id: cropId, name, growth_days, yield_kg_m2, ...thresholds } = crop
    const planting: Planting = {
      ...thresholds, id: nextId(), zone_id: zone.id, crop_id: cropId, crop_name: name,
      quantity, planted_at: sim.simulated_at, expected_at: addTime(sim.simulated_at, growth_days * 1440),
      finished_at: null, status: 'ACTIVE', expected_kg: round(zone.area_m2 * yield_kg_m2), area_m2_snapshot: zone.area_m2,
    }
    plantingRecords.push(planting)
    zone.planting = planting
    zone.active_planting_id = planting.id
    return planting
  }
  for (const [index, zone] of zones.entries()) {
    if (index % 5 !== 4) {
      const crop = crops[(Math.floor(index / 3) + index + farmId) % crops.length]
      const planting = plant(zone, crop, 26 + index * 2)
      const days = 3 + (index * 7 + farmId * 11) % crop.growth_days
      planting.planted_at = addTime(t0, -days * 1440)
      planting.expected_at = addTime(planting.planted_at, crop.growth_days * 1440)
    }
    for (const sensor of zone.sensors) {
      for (let index = 0; index <= 16; index++) {
        const offset = index === 16 ? 0 : Math.sin(index / 3 + zone.id) * (sensor.kind === 'TEMP' ? 1.8 : 5)
        readings.push({
          sensor_id: sensor.id, kind: sensor.kind, value: round(sensor.value! + offset, 1),
          measured_at: addTime(t0, (index - 16) * 60), zone: zone.id, planting: index === 16 ? zone.planting : null,
        })
      }
    }
  }

  function syncAlert(zoneId: number | null, code: Alert['code'], active: boolean, at: string) {
    const existing = alerts.find((alert) => alert.zone_id === zoneId && alert.code === code && alert.status !== 'RESOLVED')
    if (active && !existing) {
      alerts.push({
        id: nextId(), farm_id: farmId, zone_id: zoneId, code,
        severity: code === 'WATER_EMPTY' || code === 'SENSOR_OFFLINE_MOISTURE' ? 'CRITICAL' : 'WARNING',
        status: 'OPEN', opened_at: at, acknowledged_at: null, resolved_at: null,
      })
    } else if (!active && existing) {
      existing.status = 'RESOLVED'
      existing.resolved_at = at
    }
  }

  function updateAlertCounts() {
    for (const zone of zones) zone.active_alert_count = alerts.filter((alert) => alert.zone_id === zone.id && alert.status !== 'RESOLVED').length
  }
  const overheated = zones[farmId === 1 ? 3 : 6]
  overheated.sensors[0].value = 34.8
  conditions.get(overheated.id)!.temperature = 34.8
  readings.find((reading) => reading.sensor_id === overheated.sensors[0].id && reading.measured_at === t0)!.value = 34.8
  syncAlert(overheated.id, 'HIGH_TEMP', true, t0)
  const offline = zones[farmId === 1 ? 8 : 9]
  offline.scenario = 'SENSOR_OFFLINE'
  offline.sensors[1].status = 'OFFLINE'
  offline.sensors[1].is_stale = true
  offline.sensors[1].measured_at = addTime(t0, -60)
  const latestOffline = readings.findIndex((reading) => reading.sensor_id === offline.sensors[1].id && reading.measured_at === t0)
  readings.splice(latestOffline, 1)
  offline.sensors[1].value = readings.find((reading) => reading.sensor_id === offline.sensors[1].id && reading.measured_at === offline.sensors[1].measured_at)!.value
  syncAlert(offline.id, 'SENSOR_OFFLINE_MOISTURE', true, addTime(t0, -20))
  if (farmId === 2) {
    movements.push({ id: nextId(), kind: 'WATER_L', direction: 'USE', quantity: resources.water_l,
      unit_price: resources.water_price_per_l, occurred_at: addTime(t0, -5), run_id: null, zone_id: null, operation_key: 'seed-use' })
    resources.water_l = 0
    syncAlert(null, 'WATER_EMPTY', true, addTime(t0, -5))
  }
  updateAlertCounts()

  function addUsage(zone: ZoneOverview, unit: Equipment, quantity: number, minutes: number, water: boolean) {
    if (quantity <= 0) return
    const kind = water ? 'WATER_L' : 'ENERGY_KWH'
    movements.push({
      id: nextId(), kind, direction: 'USE', quantity, unit_price: water ? resources.water_price_per_l : resources.energy_price_per_kwh,
      occurred_at: sim.simulated_at, run_id: unit.id, zone_id: zone.id, operation_key: `demo:${sim.tick_no}:${unit.id}:${kind}`,
    })
    if (!water) runtime.push({ zone: zone.id, kind: unit.kind, start: sim.simulated_at, end: addTime(sim.simulated_at, minutes) })
  }

  function sensorFor(zone: ZoneOverview, unit: Equipment) {
    return zone.sensors[unit.kind === 'PUMP' ? 1 : 0]
  }

  function tick() {
    const end = addTime(sim.simulated_at, 5)
    for (const zone of zones) {
      const planting = zone.planting
      const condition = conditions.get(zone.id)!
      if (planting && appliedScenarios.get(zone.id) !== zone.scenario) {
        if (zone.scenario === 'DRY') condition.moisture = Math.min(condition.moisture, planting.moisture_min - 5)
        if (zone.scenario === 'HOT') condition.temperature = Math.max(condition.temperature, planting.temp_max + 3)
      }
      appliedScenarios.set(zone.id, zone.scenario)
      const offline = zone.scenario === 'SENSOR_OFFLINE'
      const [pump, fan] = zone.equipment

      for (const unit of zone.equipment) {
        const blocked = !planting || (unit.kind === 'PUMP' && (offline || resources.water_l <= 0))
        if (blocked || !planting) {
          unit.is_on = false
          unit.manual_requested = false
        } else if (unit.mode === 'MANUAL') {
          unit.is_on = unit.manual_requested
        } else if (unit.kind === 'PUMP') {
          unit.is_on = condition.moisture <= planting.moisture_min || (unit.is_on && condition.moisture < planting.moisture_target)
        } else {
          unit.is_on = condition.temperature >= planting.temp_max || (unit.is_on && condition.temperature > planting.temp_target)
        }
      }

      const water = pump.is_on ? Math.min(resources.water_l, pump.flow_l_min * 5) : 0
      const pumpMinutes = water / pump.flow_l_min
      resources.water_l = round(resources.water_l - water)
      addUsage(zone, pump, water, pumpMinutes, true)
      addUsage(zone, pump, round(pumpMinutes * pump.power_kw / 60), pumpMinutes, false)
      if (fan.is_on) addUsage(zone, fan, round(5 * fan.power_kw / 60), 5, false)
      condition.moisture = scale(condition.moisture - (zone.scenario === 'DRY' ? 0.5 : 0.12) + 0.8 * water, 0, 100)
      const outside = zone.scenario === 'HOT' ? 34 : 24
      condition.temperature = scale(condition.temperature + (outside - condition.temperature) / 60 - (fan.is_on ? 1 : 0), -20, 60)
      if (resources.water_l === 0 || (pump.mode === 'AUTO' && planting && condition.moisture >= planting.moisture_target)) {
        pump.is_on = false
        pump.manual_requested = false
      }
      if (fan.mode === 'AUTO' && planting && condition.temperature <= planting.temp_target) fan.is_on = false

      for (const sensor of zone.sensors) {
        const isOffline = sensor.kind === 'MOISTURE' && offline
        sensor.status = isOffline ? 'OFFLINE' : 'ONLINE'
        sensor.is_stale = isOffline
        if (isOffline) continue
        sensor.value = round(sensor.kind === 'TEMP' ? condition.temperature : condition.moisture, 2)
        sensor.measured_at = end
        readings.push({ sensor_id: sensor.id, kind: sensor.kind, value: sensor.value, measured_at: end, zone: zone.id, planting })
      }
      syncAlert(zone.id, 'SENSOR_OFFLINE_MOISTURE', offline, end)
      if (!offline || !planting) syncAlert(zone.id, 'LOW_MOISTURE', !!planting && condition.moisture < planting.moisture_min, end)
      syncAlert(zone.id, 'HIGH_TEMP', !!planting && condition.temperature > planting.temp_max, end)
    }
    syncAlert(null, 'WATER_EMPTY', resources.water_l === 0, end)
    updateAlertCounts()
    sim.simulated_at = end
    sim.tick_no++
    sim.pending_step = false
    nextStepAt = sim.mode === 'RUNNING' ? Date.now() + 2000 : Infinity
  }

  const conflict = (code: string, message: string) => fail(409, code, message)
  const empty = () => new Response(null, { status: 204 })
  const items = <T>(records: T[]) => json({ items: records })
  const zoneFields = ({ id, greenhouse_id, name, area_m2, active_planting_id }: ZoneOverview) => ({ id, greenhouse_id, name, area_m2, active_planting_id })
  const thresholdsValid = (crop: Crop) => crop.moisture_min >= 0 && crop.moisture_min < crop.moisture_target
    && crop.moisture_target < crop.moisture_max && crop.moisture_max <= 100
    && crop.temp_min < crop.temp_target && crop.temp_target < crop.temp_max
  const positive = (value: number) => Number.isFinite(value) && value > 0
  const validName = (name: string) => typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 100

  function inPeriod(time: string, search: URLSearchParams) {
    const value = Date.parse(time)
    return value >= Date.parse(search.get('from') ?? '') && value < Date.parse(search.get('to') ?? '')
  }
  function validPeriod(search: URLSearchParams) {
    return Date.parse(search.get('from') ?? '') < Date.parse(search.get('to') ?? '')
  }
  function sum<T>(values: T[], field: (value: T) => number) {
    return round(values.reduce((total, value) => total + field(value), 0))
  }
  function newTotals(): ReportTotals {
    return { water_l: 0, energy_kwh: 0, resource_cost: 0, good_kg: 0, waste_kg: 0, pump_runtime_min: 0, fan_runtime_min: 0, readings_count: 0, out_of_range_count: 0, out_of_range_pct: null }
  }
  function zoneReport(zone: ZoneOverview, search: URLSearchParams): ZoneReport {
    const usage = movements.filter((item) => item.zone_id === zone.id && item.direction === 'USE' && inPeriod(item.occurred_at, search))
    const measured = readings.filter((item) => item.zone === zone.id && item.planting !== null && inPeriod(item.measured_at, search))
    const picks = harvests.filter((item) => inPeriod(item.harvested_at, search) && plantingRecords.find((p) => p.id === item.planting_id)?.zone_id === zone.id)
    const minutes = (kind: Equipment['kind']) => sum(runtime.filter((run) => run.zone === zone.id && run.kind === kind), (run) => Math.max(0,
      Math.min(Date.parse(run.end), Date.parse(search.get('to')!)) - Math.max(Date.parse(run.start), Date.parse(search.get('from')!))) / 60_000)
    const outside = measured.filter((item) => {
      const p = item.planting!
      return item.kind === 'TEMP' ? item.value < p.temp_min || item.value > p.temp_max : item.value < p.moisture_min || item.value > p.moisture_max
    }).length
    return {
      zone_id: zone.id, zone_name: zone.name, water_l: sum(usage.filter((item) => item.kind === 'WATER_L'), (item) => item.quantity),
      energy_kwh: sum(usage.filter((item) => item.kind === 'ENERGY_KWH'), (item) => item.quantity),
      resource_cost: sum(usage, (item) => item.quantity * item.unit_price), good_kg: sum(picks, (item) => item.good_kg),
      waste_kg: sum(picks, (item) => item.waste_kg), pump_runtime_min: minutes('PUMP'), fan_runtime_min: minutes('FAN'),
      readings_count: measured.length, out_of_range_count: outside, out_of_range_pct: measured.length ? round(100 * outside / measured.length) : null,
    }
  }
  function plantingReport(planting: Planting): PlantingReport {
    const { id, zone_id, crop_name, status, expected_kg, area_m2_snapshot, planted_at, finished_at } = planting
    const picks = harvests.filter((harvest) => harvest.planting_id === id)
    const good_kg = sum(picks, (item) => item.good_kg)
    return { planting_id: id, zone_id, crop_name, status, expected_kg, good_kg,
      waste_kg: sum(picks, (item) => item.waste_kg), yield_kg_m2: round(good_kg / area_m2_snapshot),
      completion_pct: round(100 * good_kg / expected_kg), planted_at, finished_at }
  }

  function catalog(): Farm {
    return {
      id: farmId, name,
      greenhouses: greenhouses.map((house) => ({ ...house, zones: zones.filter((zone) => zone.greenhouse_id === house.id).map(zoneFields) })),
    }
  }

  function advance() {
    if (Date.now() >= nextStepAt) tick()
    sim.heartbeat_at = new Date().toISOString()
  }

  function handle(url: URL, init?: RequestInit): Response {
    const { pathname, searchParams } = url
    const [, resource, entry, action] = pathname.split('/')
    const id = Number(entry)
    const method = init?.method ?? 'GET'
    const body: Record<string, unknown> = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    if (method === 'GET') {
      switch (resource) {
        case 'health': return json({ status: 'ok', db: true })
        case 'dashboard': return json({ simulation: sim, resources, zones, active_alert_count: alerts.filter((a) => a.status !== 'RESOLVED').length })
        case 'farm': return json(catalog())
        case 'crops': return items(crops)
        case 'simulation': return json(sim)
        case 'zones': {
          const zone = zones.find((item) => item.id === id)
          if (!zone) return missing()
          if (action !== 'readings') return json(zone)
          if (!validPeriod(searchParams)) return invalid('Начало периода должно быть раньше окончания.')
          const matches = readings.filter((reading) => reading.zone === id && inPeriod(reading.measured_at, searchParams)
            && (!searchParams.has('kind') || reading.kind === searchParams.get('kind')))
          if (matches.length > 10_000) return fail(422, 'RANGE_TOO_LARGE', 'Сократите период показаний.')
          return items(matches.map(({ sensor_id, kind, measured_at, value }) => ({ sensor_id, kind, measured_at, value }))
            .sort((a, b) => Date.parse(a.measured_at) - Date.parse(b.measured_at)))
        }
        case 'plantings': {
          if (action === 'harvests') return plantingRecords.some((p) => p.id === id) ? items(harvests.filter((h) => h.planting_id === id)) : missing()
          return items(plantingRecords.filter((p) => (!searchParams.has('zone_id') || p.zone_id === Number(searchParams.get('zone_id')))
            && (!searchParams.has('status') || p.status === searchParams.get('status'))))
        }
        case 'resources':
          if (entry !== 'movements') return json(resources)
          if (!validPeriod(searchParams)) return invalid('Начало периода должно быть раньше окончания.')
          return paginated(movements.filter((m) => inPeriod(m.occurred_at, searchParams) && (!searchParams.has('kind') || m.kind === searchParams.get('kind'))).reverse(), searchParams)
        case 'alerts': return paginated(filterAlerts(alerts, searchParams), searchParams)
        case 'reports': {
          if (!validPeriod(searchParams)) return invalid('Начало периода должно быть раньше окончания.')
          const zoneId = Number(searchParams.get('zone_id'))
          if (entry === 'plantings') return items(plantingRecords.filter((p) => (!zoneId || p.zone_id === zoneId)
            && Date.parse(p.planted_at) < Date.parse(searchParams.get('to')!)
            && (!p.finished_at || Date.parse(p.finished_at) > Date.parse(searchParams.get('from')!))).map(plantingReport))
          const results = zones.filter((zone) => !zoneId || zone.id === zoneId).map((zone) => zoneReport(zone, searchParams))
          const totals = newTotals()
          const sumFields = ['water_l', 'energy_kwh', 'resource_cost', 'good_kg', 'waste_kg', 'pump_runtime_min', 'fan_runtime_min', 'readings_count', 'out_of_range_count'] as const
          for (const key of sumFields) totals[key] = sum(results, (row) => row[key])
          totals.out_of_range_pct = totals.readings_count ? round(100 * totals.out_of_range_count / totals.readings_count) : null
          return json({ from: searchParams.get('from'), to: searchParams.get('to'), items: results, totals })
        }
      }
    }

    if (resource === 'simulation') {
      if (entry === 'step') {
        if (sim.mode !== 'PAUSED' || sim.pending_step) return conflict('STEP_PENDING', 'Одиночный шаг доступен в режиме паузы.')
        sim.pending_step = true
        nextStepAt = Date.now() + 650
      } else {
        if (sim.pending_step) return conflict('STEP_PENDING', 'Дождитесь завершения шага.')
        if (body.mode !== 'RUNNING' && body.mode !== 'PAUSED') return invalid('Укажите режим симуляции.')
        sim.mode = body.mode
        nextStepAt = sim.mode === 'RUNNING' ? Date.now() + 2000 : Infinity
      }
      return json(sim, entry === 'step' ? 202 : 200)
    }
    if (resource === 'zones') {
      const zone = zones.find((item) => item.id === id)
      if (method !== 'POST' && !zone) return missing()
      if (zone && action === 'scenario') {
        const allowed = ['NORMAL', 'DRY', 'HOT', 'SENSOR_OFFLINE']
        if (!allowed.includes(String(body.scenario))) return invalid('Неизвестный сценарий.')
        zone.scenario = body.scenario as Scenario
        return json({ zone_id: id, scenario: zone.scenario })
      }
      const hasHistory = zone && (plantingRecords.some((p) => p.zone_id === id) || readings.some((r) => r.zone === id) || alerts.some((a) => a.zone_id === id))
      if (method === 'DELETE' && zone) {
        if (hasHistory) return conflict('HISTORY_EXISTS', 'Зону с посадками или показаниями удалить нельзя.')
        zones.splice(zones.indexOf(zone), 1)
        conditions.delete(id)
        return empty()
      }
      const name = String(body.name ?? zone?.name ?? '').trim()
      const area = Number(body.area_m2 ?? zone?.area_m2)
      const greenhouse = zone?.greenhouse_id ?? Number(body.greenhouse_id)
      if (!validName(name) || !positive(area) || !greenhouses.some((g) => g.id === greenhouse)) return invalid('Укажите название, теплицу и положительную площадь.')
      if (zones.some((z) => z.greenhouse_id === greenhouse && z.name === name && z.id !== id)) return conflict('DUPLICATE_NAME', 'В теплице уже есть зона с таким названием.')
      if (zone) {
        if (hasHistory && area !== zone.area_m2) return conflict('HISTORY_EXISTS', 'Площадь зоны с историей изменить нельзя.')
        Object.assign(zone, { name, area_m2: area })
        return json(zoneFields(zone))
      }
      const created = makeZone(nextId(), name, greenhouse, area, null, null)
      zones.push(created)
      conditions.set(created.id, { temperature: 24, moisture: 65 })
      return json(zoneFields(created), 201)
    }
    if (resource === 'crops') {
      const crop = crops.find((item) => item.id === id)
      if (method !== 'POST' && !crop) return missing()
      if (method === 'DELETE' && crop) {
        if (plantingRecords.some((p) => p.crop_id === id)) return conflict('HISTORY_EXISTS', 'У культуры есть связанные посадки.')
        crops.splice(crops.indexOf(crop), 1)
        return empty()
      }
      const result = { ...crop, ...body, id: crop?.id ?? nextId() } as Crop
      if (!validName(result.name) || !Number.isInteger(result.growth_days) || !positive(result.growth_days)
        || !positive(result.yield_kg_m2) || !thresholdsValid(result)) return invalid('Проверьте название, срок, урожайность и порядок порогов.')
      result.name = result.name.trim()
      if (crops.some((c) => c.name === result.name && c.id !== result.id)) return conflict('DUPLICATE_NAME', 'Культура с таким названием уже есть.')
      if (crop) Object.assign(crop, result)
      else crops.push(result)
      return json(result, crop ? 200 : 201)
    }
    if (resource === 'plantings') {
      if (!entry) {
        const zone = zones.find((item) => item.id === Number(body.zone_id))
        const crop = crops.find((item) => item.id === Number(body.crop_id))
        const quantity = Number(body.quantity)
        if (!zone || !crop) return missing()
        if (zone.planting) return conflict('ZONE_OCCUPIED', 'В зоне уже есть активная посадка.')
        if (!Number.isInteger(quantity) || !positive(quantity)) return invalid('Укажите целое количество растений больше нуля.')
        return json(plant(zone, crop, quantity), 201)
      }
      const planting = plantingRecords.find((item) => item.id === id)
      if (!planting) return missing()
      if (planting.status !== 'ACTIVE') return conflict('INVALID_STATE', 'Посадка уже завершена.')
      if (action === 'finish') {
        const zone = zones.find((item) => item.id === planting.zone_id)!
        planting.status = 'FINISHED'
        planting.finished_at = sim.simulated_at
        zone.planting = null
        zone.active_planting_id = null
        for (const unit of zone.equipment) {
          unit.is_on = false
          unit.manual_requested = false
        }
        syncAlert(zone.id, 'LOW_MOISTURE', false, sim.simulated_at)
        syncAlert(zone.id, 'HIGH_TEMP', false, sim.simulated_at)
        updateAlertCounts()
        return json(planting)
      }
      if (action === 'harvests') {
        const total = Number(body.total_kg)
        const waste = Number(body.waste_kg)
        if (!positive(total) || !Number.isFinite(waste) || waste < 0 || waste > total) return invalid('Масса должна быть больше нуля, а брак — не больше общей массы.')
        const harvest = { id: nextId(), planting_id: id, harvested_at: sim.simulated_at, total_kg: total, waste_kg: waste, good_kg: round(total - waste) }
        harvests.push(harvest)
        return json(harvest, 201)
      }
      const quantity = Number(body.quantity)
      if (!Number.isInteger(quantity) || !positive(quantity)) return invalid('Укажите целое количество растений больше нуля.')
      planting.quantity = quantity
      return json(planting)
    }
    if (resource === 'equipment') {
      const zone = zones.find((item) => item.equipment.some((unit) => unit.id === id))
      const unit = zone?.equipment.find((item) => item.id === id)
      if (!zone || !unit) return missing()
      if (action === 'mode') {
        if (body.mode !== 'AUTO' && body.mode !== 'MANUAL') return invalid('Неизвестный режим оборудования.')
        if (unit.mode !== body.mode) {
          unit.mode = body.mode
          unit.is_on = false
          unit.manual_requested = false
        }
        return json(unit)
      }
      if (unit.mode !== 'MANUAL') return conflict('MODE_CONFLICT', 'Для ручной команды переключите режим оборудования.')
      if (body.command !== 'ON' && body.command !== 'OFF') return invalid('Неизвестная команда.')
      const on = body.command === 'ON'
      const sensor: Sensor = sensorFor(zone, unit)
      if (on && !zone.planting) return conflict('INVALID_STATE', 'В зоне нет активной посадки.')
      if (on && sensor.is_stale) return conflict('SENSOR_OFFLINE', 'Нет актуальных данных датчика.')
      if (on && unit.kind === 'PUMP' && resources.water_l <= 0) return conflict('WATER_EMPTY', 'В баке закончилась вода.')
      unit.is_on = on
      unit.manual_requested = on
      return json(unit)
    }
    if (resource === 'resources' && entry === 'water' && action === 'refill') {
      const quantity = Number(body.quantity_l)
      const key = String(body.operation_key ?? '')
      if (!positive(quantity) || quantity < 0.0001 || !key) return invalid('Укажите положительный объём пополнения.')
      const old = movements.find((m) => m.operation_key === key)
      if (old && (old.kind !== 'WATER_L' || old.direction !== 'REFILL' || old.quantity !== round(quantity))) {
        return conflict('IDEMPOTENCY_CONFLICT', 'Этот ключ уже использован для другой операции.')
      }
      if (old) return json({ water_l: resources.water_l, movement_id: old.id, quantity_l: old.quantity })
      const movement = nextId()
      resources.water_l = round(resources.water_l + quantity)
      movements.push({ id: movement, zone_id: null, kind: 'WATER_L', direction: 'REFILL', quantity: round(quantity),
        unit_price: resources.water_price_per_l, occurred_at: sim.simulated_at, run_id: null, operation_key: key })
      return json({ water_l: resources.water_l, movement_id: movement, quantity_l: round(quantity) })
    }
    if (resource === 'alerts' && action === 'ack') {
      const alert = alerts.find((item) => item.id === id)
      if (!alert) return missing()
      if (alert.status === 'RESOLVED') return conflict('INVALID_STATE', 'Событие уже закрыто.')
      if (alert.status === 'OPEN') {
        alert.status = 'ACKNOWLEDGED'
        alert.acknowledged_at = sim.simulated_at
      }
      return json(alert)
    }
    return missing()
  }

  return { id: farmId, catalog, sim, resources, zones, alerts, advance, handle }
}
