import { ArrowLeft, Droplets, Thermometer } from 'lucide-react'
import { useState } from 'react'
import { endpoint, mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Items, Planting, Reading, Scenario, Sensor, ZoneOverview } from '../api/types'
import { EquipmentControls } from '../components/EquipmentControls'
import { HarvestPanel } from '../components/HarvestPanel'
import { TimeChart } from '../components/TimeChart'
import { PlantingForm } from '../components/PlantingForm'
import { PeriodFilter } from '../components/PeriodFilter'
import { recentPeriod } from '../period'
import type { Period } from '../period'
import { Badge, Empty, Field, Link, Loading, Notice, PageTitle, Panel } from '../components/ui'
import { number, scenarioNames, timestamp } from '../format'

export function ZonePage({ id, simulatedAt, refreshOverview }: { id: number; simulatedAt?: string; refreshOverview: () => void }) {
  const path = `/zones/${id}`
  const zone = useResource<ZoneOverview>(path, 2000)
  const past = useResource<Items<Planting>>(endpoint('/plantings', { zone_id: id, status: 'FINISHED' }))
  const [customPeriod, setCustomPeriod] = useState<Period>()
  const period = customPeriod ?? (simulatedAt ? recentPeriod(simulatedAt) : undefined)
  const history = useResource<Items<Reading>>(period && zone.data ? endpoint(`${path}/readings`, { from: period.from, to: period.to }) : null, 2500)
  const action = useAction()

  function refresh() { zone.refresh(); past.refresh(); history.refresh(); refreshOverview() }
  async function setScenario(scenario: Scenario) {
    if (await action.run(() => mutate(`${path}/scenario`, 'PUT', { scenario }))) refresh()
  }
  const data = zone.data
  return <>
    <Link href="/farm" className="back"><ArrowLeft size={16} />Теплицы и зоны</Link>
    <PageTitle title={data?.name ?? 'Зона'} description={data ? `${data.greenhouse_name} · ${number(data.area_m2)} м² · ${data.planting?.crop_name ?? 'Свободна'}` : undefined}>
      {data && <Badge tone={data.active_alert_count ? 'warn' : 'good'}>{data.active_alert_count ? `Открытые события: ${data.active_alert_count}` : 'Активных событий нет'}</Badge>}
    </PageTitle>
    <Notice message={zone.error} retry={zone.refresh} stale={!!data} />
    {zone.loading && <Loading />}
    {data && <div className="stack">
      <Panel title="Показания датчиков" subtitle="Последние 24 модельных часа по умолчанию.">
        {period && <PeriodFilter period={period} onApply={setCustomPeriod} />}
        <Notice message={history.error} retry={history.refresh} stale={!!history.data} />
        {history.loading && <small className="muted" role="status">Обновляем историю…</small>}
        <div className="sensor-grid">{data.sensors.map((sensor) => <SensorChart key={sensor.id} sensor={sensor}
          readings={history.data?.items.filter((reading) => reading.kind === sensor.kind)}
          target={sensor.kind === 'TEMP' ? data.planting?.temp_target : data.planting?.moisture_target} />)}</div>
      </Panel>
      <Panel title="Оборудование" subtitle="Ручные команды доступны после смены режима.">
        <div className="equipment-grid">{data.equipment.map((equipment) => <EquipmentControls key={equipment.id} equipment={equipment} refresh={refresh} />)}</div>
        <div className="scenario"><Field label="Сценарий зоны"><select aria-label="Сценарий зоны" value={data.scenario} disabled={action.pending} onChange={(event) => void setScenario(event.target.value as Scenario)}>
          {Object.entries(scenarioNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></Field><small>Сценарий применяется на следующем шаге.</small></div>
        <Notice message={action.error} />
      </Panel>
      {data.planting ? <HarvestPanel key={data.planting.id} planting={data.planting} refresh={refresh} /> : <Panel title="Новая посадка" subtitle="Сейчас зона свободна."><PlantingForm zoneId={id} refresh={refresh} /></Panel>}
      <Notice message={past.error} retry={past.refresh} />
      {past.data?.items.length ? <details className="history-details"><summary>Завершённые посадки ({past.data.items.length})</summary><div className="stack">
        {past.data.items.map((planting) => <HarvestPanel key={planting.id} planting={planting} refresh={refresh} />)}
      </div></details> : null}
    </div>}
  </>
}

function SensorChart({ sensor, readings, target }: { sensor: Sensor; readings?: Reading[]; target?: number }) {
  const moisture = sensor.kind === 'MOISTURE'
  const unit = moisture ? '%' : ' °C'
  const Icon = moisture ? Droplets : Thermometer
  const observed = readings?.map((row) => row.value) ?? []
  const floor = moisture ? 0 : Math.min(0, ...observed)
  const ceiling = moisture ? 100 : Math.max(40, ...observed)

  return <section className="sensor">
    <div className="row between"><h3><Icon size={17} />{moisture ? 'Влажность почвы' : 'Температура'}</h3>
      <Badge tone={sensor.status === 'OFFLINE' ? 'bad' : sensor.is_stale ? 'warn' : 'good'}>{sensor.status === 'OFFLINE' ? 'Отключён' : sensor.is_stale ? 'Данные устарели' : 'На связи'}</Badge>
    </div>
    <div className="sensor-value"><strong>{number(sensor.value)}{sensor.value !== null && <small>{unit}</small>}</strong><div><small>{sensor.measured_at ? `Показание · ${timestamp(sensor.measured_at)} UTC` : 'Показаний ещё нет'}</small>{target !== undefined && <small>Цель {number(target)}{unit}</small>}</div></div>
    {readings?.length ? <TimeChart readings={readings} low={floor} high={ceiling} target={target} unit={unit} tone={moisture ? 'wet' : 'warm'} />
      : readings && <Empty title="Нет показаний за этот период" detail="Выберите другой диапазон." />}
  </section>
}
