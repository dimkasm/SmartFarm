import { ChevronRight, Droplets, Fan, Sprout, Star, Thermometer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { endpoint, mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Alert, EquipmentMode, Farm, Items, Page, Planting, Reading, Scenario, Sensor, ZoneOverview } from '../api/types'
import { EquipmentControls } from '../components/EquipmentControls'
import { HarvestPanel } from '../components/HarvestPanel'
import { TimeChart } from '../components/TimeChart'
import { PlantingForm } from '../components/PlantingForm'
import { PeriodFilter } from '../components/PeriodFilter'
import { recentPeriod } from '../period'
import type { Period } from '../period'
import { Badge, Empty, Field, Link, Loading, Notice, PageTitle, Panel } from '../components/ui'
import { catalogReturn } from '../navigation'
import { alertReading, orderAlerts, plantingTiming } from '../farmModel'
import { alertNames, date, number, scenarioNames, timestamp } from '../format'
import { ZoneAssistant } from './Assistant'

interface IrrigationRecord { started_at: string; ended_at: string | null; mode: EquipmentMode }

export function ZonePage({ id, simulatedAt, farm, starred, toggleStar, recordZone, details, refreshOverview, showAssistant }: {
  id: number; simulatedAt?: string; farm?: Farm; starred: boolean; toggleStar: (id: number) => void; recordZone: (id: number) => void;
  details: URLSearchParams; refreshOverview: () => void; showAssistant: boolean
}) {
  const path = `/zones/${id}`
  const zone = useResource<ZoneOverview>(path, 2000)
  const past = useResource<Items<Planting>>(endpoint('/plantings', { zone_id: id, status: 'FINISHED' }))
  const [customPeriod, setCustomPeriod] = useState<Period>()
  const period = customPeriod ?? (simulatedAt ? recentPeriod(simulatedAt) : undefined)
  const history = useResource<Items<Reading>>(period && zone.data ? endpoint(`${path}/readings`, { from: period.from, to: period.to }) : null, 2500)
  const events = useResource<Page<Alert>>(zone.data ? endpoint('/alerts', { active_only: 'true', zone_id: id, limit: 50 }) : null, 2500)
  const selectedEvent = Number(details.get('event')) || undefined
  const readingId = details.get('reading')
  const runId = details.get('irrigation')
  const selectedReading = useResource<Reading>(readingId && /^[1-9]\d*$/.test(readingId) ? `${path}/readings/${readingId}` : null)
  const selectedRun = useResource<IrrigationRecord>(runId && /^[1-9]\d*$/.test(runId) ? `${path}/irrigation/${runId}` : null)
  const action = useAction()
  const availableId = zone.data?.id
  useEffect(() => {
    if (availableId !== undefined) recordZone(availableId)
  }, [availableId, recordZone])

  function refresh() { zone.refresh(); past.refresh(); history.refresh(); events.refresh(); refreshOverview() }
  async function setScenario(scenario: Scenario) {
    if (await action.run(() => mutate(`${path}/scenario`, 'PUT', { scenario }))) refresh()
  }
  const data = zone.data
  const house = farm?.greenhouses.find(({ id: houseId }) => houseId === data?.greenhouse_id)
  const otherZones = house?.zones.filter((item) => item.id !== id) ?? []
  const fan = data?.equipment.find((unit) => unit.kind === 'FAN')
  const timing = data?.planting ? plantingTiming(data.planting, simulatedAt) : undefined

  return <>
    <nav className="breadcrumbs" aria-label="Расположение">
      <Link href={catalogReturn(new URLSearchParams(location.search))}>{farm?.name ?? 'Теплицы и зоны'}</Link>
      {data && <><ChevronRight size={15} /><Link href={`/greenhouses/${data.greenhouse_id}`}>{data.greenhouse_name}</Link>
        <ChevronRight size={15} /><span>{data.name}</span></>}
    </nav>
    <PageTitle title={data?.name ?? 'Зона'} description={data ? `${number(data.area_m2)} м² · ${data.planting?.crop_name ?? 'Свободна'}` : undefined}>
      {data && <button className="button" aria-pressed={starred} onClick={() => toggleStar(id)}>
        <Star size={17} fill={starred ? 'currentColor' : 'none'} />{starred ? 'В избранном' : 'В избранное'}
      </button>}
    </PageTitle>
    <Notice message={zone.error} retry={zone.refresh} stale={!!data} />
    {zone.loading && <Loading />}
    {data && <div className="stack">
      {readingId && <Panel title="Выбранное показание">
        <Notice message={selectedReading.error} retry={selectedReading.refresh} />
        {selectedReading.loading && <Loading label="Загрузка показания…" />}
        {selectedReading.data && <div className="row">
          <strong>{selectedReading.data.kind === 'MOISTURE' ? 'Влажность почвы' : 'Температура'}</strong>
          <span>{number(selectedReading.data.value, 4)} {selectedReading.data.kind === 'MOISTURE' ? '%' : '°C'}</span>
          <time dateTime={selectedReading.data.measured_at}>{timestamp(selectedReading.data.measured_at)}</time>
        </div>}
      </Panel>}
      {runId && <Panel title="Выбранный запуск полива">
        <Notice message={selectedRun.error} retry={selectedRun.refresh} />
        {selectedRun.loading && <Loading label="Загрузка записи о поливе…" />}
        {selectedRun.data && <div className="row">
          <strong>{selectedRun.data.mode === 'AUTO' ? 'Автоматический полив' : 'Ручной полив'}</strong>
          <span>Запуск <time dateTime={selectedRun.data.started_at}>{timestamp(selectedRun.data.started_at)}</time></span>
          {selectedRun.data.ended_at && <span>Окончание <time dateTime={selectedRun.data.ended_at}>{timestamp(selectedRun.data.ended_at)}</time></span>}
        </div>}
      </Panel>}
      <div className="zone-intro">
        <Panel title="Посадка" className="zone-planting" action={<Sprout size={21} />}>
          {data.planting ? <><strong>{data.planting.crop_name} <small>· {data.planting.quantity} раст.</small></strong>
            <p>Посадка {date(data.planting.planted_at)} · План сбора {date(data.planting.expected_at)}</p>
            {timing && <div className="crop-timing"><progress max={100} value={timing.progress} aria-label="Время до планового сбора" /><small>{timing.elapsed} дн. с посадки · {timing.remaining}</small></div>}
          </> : <p>Зона свободна. <a className="inline-link" href="#zone-planting">Создать посадку</a></p>}
        </Panel>
        <Panel title="Вентиляция" className="zone-fan" action={<Fan size={21} />}>
          <strong>{fan ? (fan.is_on ? 'Включена' : 'Выключена') : 'Нет данных'}</strong>
          {fan && <p>{fan.mode === 'AUTO' ? 'Автоматический режим' : 'Ручной режим'}</p>}
          <a className="inline-link" href="#zone-equipment">Управление оборудованием</a>
        </Panel>
      </div>
      {farm && showAssistant && <ZoneAssistant key={data.id} farm={farm} zone={data} refresh={refresh} />}
      {otherZones.length > 0 && <nav className="siblings row" aria-label="Другие зоны теплицы"><small>В этой теплице</small>{otherZones.map((item) =>
        <Link key={item.id} className="button compact" href={`/zones/${item.id}`}>{item.name}</Link>)}</nav>}
      <Panel title="События зоны" action={<Link className="text-link" href={`/alerts?zone=${id}`}>Журнал зоны</Link>}>
        <Notice message={events.error} retry={events.refresh} stale={!!events.data} />
        {events.loading && <small role="status">Загрузка событий…</small>}
        {events.data && (events.data.items.length ? <div className="zone-alerts">
          {[...events.data.items].sort((a, b) => Number(b.id === selectedEvent) - Number(a.id === selectedEvent) || orderAlerts(a, b)).map((event) =>
            <article key={event.id} data-selected={event.id === selectedEvent} id={`event-${event.id}`}>
              <Badge tone={event.severity === 'CRITICAL' ? 'bad' : 'warn'}>{event.severity === 'CRITICAL' ? 'Критично' : 'Предупреждение'}</Badge>
              <strong>{alertNames[event.code]}</strong>
              {alertReading(event, data) && <span>{alertReading(event, data)}</span>}
              <time dateTime={event.opened_at}>{timestamp(event.opened_at)}</time>
            </article>)}
        </div> : <small>Активных событий нет</small>)}
      </Panel>
      <Panel title="Показания датчиков" subtitle="Последние 24 модельных часа по умолчанию.">
        {period && <PeriodFilter period={period} onApply={setCustomPeriod} />}
        <Notice message={history.error} retry={history.refresh} stale={!!history.data} />
        {history.loading && <small className="muted" role="status">Обновляем историю…</small>}
        <div className="sensor-grid">{data.sensors.map((sensor) => <SensorChart key={sensor.id} sensor={sensor}
          readings={history.data?.items.filter((reading) => reading.kind === sensor.kind)}
          target={sensor.kind === 'TEMP' ? data.planting?.temp_target : data.planting?.moisture_target}
          limits={data.planting && (sensor.kind === 'TEMP' ? [data.planting.temp_min, data.planting.temp_max] : [data.planting.moisture_min, data.planting.moisture_max]) || undefined} />)}</div>
      </Panel>
      <div id="zone-equipment">
      <Panel title="Оборудование" subtitle="Ручные команды доступны после смены режима.">
        <div className="equipment-grid">{data.equipment.map((equipment) => <EquipmentControls key={equipment.id} equipment={equipment} refresh={refresh} />)}</div>
        <div className="scenario"><Field label="Сценарий зоны"><select aria-label="Сценарий зоны" value={data.scenario} disabled={action.pending} onChange={(event) => void setScenario(event.target.value as Scenario)}>
          {Object.entries(scenarioNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></Field><small>Сценарий применяется на следующем шаге.</small></div>
        <Notice message={action.error} />
      </Panel>
      </div>
      <div id="zone-planting">{data.planting ? <HarvestPanel key={data.planting.id} planting={data.planting} refresh={refresh} /> : <Panel title="Новая посадка" subtitle="Сейчас зона свободна."><PlantingForm zoneId={id} refresh={refresh} /></Panel>}</div>
      <Notice message={past.error} retry={past.refresh} />
      {past.data?.items.length ? <details className="history-details"><summary>Завершённые посадки ({past.data.items.length})</summary><div className="stack">
        {past.data.items.map((planting) => <HarvestPanel key={planting.id} planting={planting} refresh={refresh} />)}
      </div></details> : null}
    </div>}
  </>
}

function SensorChart({ sensor, readings, target, limits }: { sensor: Sensor; readings?: Reading[]; target?: number; limits?: [number, number] }) {
  const moisture = sensor.kind === 'MOISTURE'
  const unit = moisture ? '%' : ' °C'
  const Icon = moisture ? Droplets : Thermometer
  const observed = readings?.map((row) => row.value) ?? []
  const floor = moisture ? 0 : Math.min(0, limits?.[0] ?? 0, ...observed)
  const ceiling = moisture ? 100 : Math.max(40, limits?.[1] ?? 40, ...observed)

  return <section className="sensor">
    <div className="row between"><h3><Icon size={17} />{moisture ? 'Влажность почвы' : 'Температура'}</h3>
      <Badge tone={sensor.status === 'OFFLINE' ? 'bad' : sensor.is_stale ? 'warn' : 'good'}>{sensor.status === 'OFFLINE' ? 'Отключён' : sensor.is_stale ? 'Данные устарели' : 'На связи'}</Badge>
    </div>
    <div className="sensor-value"><strong>{number(sensor.value)}{sensor.value !== null && <small>{unit}</small>}</strong><div><small>{sensor.measured_at ? `${sensor.is_stale || sensor.status === 'OFFLINE' ? 'Последнее показание' : 'Измерено'} · ${timestamp(sensor.measured_at)}` : 'Показаний ещё нет'}</small>{target !== undefined && <small>Цель {number(target)}{unit}</small>}{limits && <small>Диапазон {number(limits[0])}–{number(limits[1])}{unit}</small>}</div></div>
    {readings?.length ? <TimeChart readings={readings} low={floor} high={ceiling} target={target} lowLimit={limits?.[0]} highLimit={limits?.[1]} unit={unit} tone={moisture ? 'wet' : 'warm'} />
      : readings && <Empty title="Нет показаний за этот период" detail="Выберите другой диапазон." />}
  </section>
}
