import { ArrowDown, ArrowUpRight, Bell, ChevronDown, Droplets, Fan, Sprout, Thermometer, TriangleAlert } from 'lucide-react'
import type { Sensor, SensorKind, ZoneOverview } from '../api/types'
import { date, number, timestamp } from '../format'
import { plantingTiming } from '../farmModel'
import type { HouseEntry } from '../farmModel'
import { EquipmentControls } from './EquipmentControls'
import { Badge, Empty, Link, Panel } from './ui'

type PlanZone = HouseEntry['zones'][number]
const layers = [
  { id: 'plants', label: 'Посадки', Icon: Sprout },
  { id: 'climate', label: 'Климат', Icon: Thermometer },
  { id: 'equipment', label: 'Оборудование', Icon: Fan },
] as const
export type PlanLayer = typeof layers[number]['id']

function activeBed({ zone }: PlanZone) {
  return zone.active_planting_id !== null
}

function sensorFor(zone: ZoneOverview | undefined, kind: SensorKind) {
  return zone?.sensors.find((sensor) => sensor.kind === kind)
}

function sensorLabel(sensor?: Sensor) {
  if (!sensor) return 'Нет данных'
  if (sensor.status === 'OFFLINE') return 'Отключён'
  if (sensor.value === null) return 'Нет данных'
  if (sensor.is_stale) return 'Устарело'
  return `${number(sensor.value)}${sensor.kind === 'TEMP' ? ' °C' : '%'}`
}

function cropLabel({ zone, live }: PlanZone) {
  return live?.planting?.crop_name ?? (zone.active_planting_id === null ? 'Свободна' : 'Посадка')
}

function BedRows() {
  return <span className="bed-rows" aria-hidden="true"><i /><i /><i /></span>
}

export function GreenhousePreview({ zones }: { zones: PlanZone[] }) {
  const visible = zones.slice(0, 6)
  return <div className="greenhouse-preview" aria-hidden="true">
    <div className="preview-shell">
      <div className="preview-floor" data-single={visible.length === 1}>
        {visible.map((item) => <span className="preview-bed" key={item.zone.id} data-planted={activeBed(item)} data-alert={!!item.live?.active_alert_count}>
          <BedRows />
        </span>)}
        {!visible.length && <span className="preview-empty" />}
      </div>
      <span className="preview-canopy" />
      <span className="preview-entry" />
    </div>
    {zones.length > visible.length && <span className="preview-more">+{zones.length - visible.length}</span>}
  </div>
}

export function GreenhousePlan({ entry, layer, selectedId, simulatedAt, dataStale, zoneHref, onLayer, onSelect, refresh }: {
  entry: HouseEntry; layer: PlanLayer; selectedId?: number; simulatedAt?: string; dataStale: boolean
  zoneHref: (zoneId: number) => string; onLayer: (layer: PlanLayer) => void; onSelect: (id: number) => void; refresh: () => void
}) {
  const selected = entry.zones.find(({ zone }) => zone.id === selectedId) ?? entry.zones[0]

  return <section className="greenhouse-workbench" aria-label="Управление теплицей">
    <Panel title="План теплицы" subtitle="Условное расположение грядок" className="greenhouse-map-panel">
      <div className="plan-toolbar">
        <div className="segments plan-layers" role="group" aria-label="Слой плана">
          {layers.map(({ id, label, Icon }) => <button key={id} type="button" aria-pressed={layer === id} onClick={() => onLayer(id)}><Icon size={16} />{label}</button>)}
        </div>
        {dataStale && <Badge tone="warn">Данные устарели</Badge>}
        {selected && <a className="text-link plan-jump" href="#plan-zone-inspector">Выбранная зона<ArrowDown size={14} /></a>}
      </div>
      {selected ? <div className="greenhouse-drawing">
        <div className="drawing-top"><span>Вид сверху</span><span>{entry.house.name}</span></div>
        <div className="greenhouse-frame">
          <div className="greenhouse-floor" data-single={entry.zones.length === 1} role="group" aria-label="Зоны на плане">
            {entry.zones.map((item) => <PlanBed key={item.zone.id} item={item} layer={layer} selected={item.zone.id === selected.zone.id} onSelect={onSelect} />)}
          </div>
          <div className="greenhouse-aisle" aria-hidden="true"><span>Проход</span></div>
        </div>
        <div className="drawing-entry" aria-hidden="true"><ArrowDown size={14} />Вход</div>
      </div> : <Empty title="На плане пока нет зон" detail="Добавьте зону, чтобы увидеть её на плане." />}
      {selected && <div className="plan-legend" aria-label="Обозначения">
        <span><i data-type="planted" />С посадкой</span><span><i data-type="free" />Свободная</span><span><TriangleAlert size={14} />Есть события</span>
      </div>}
    </Panel>
    {selected && <ZoneInspector key={selected.zone.id} item={selected} simulatedAt={simulatedAt}
      dataStale={dataStale} href={zoneHref(selected.zone.id)} refresh={refresh} />}
  </section>
}

function PlanBed({ item, layer, selected, onSelect }: {
  item: PlanZone; layer: PlanLayer; selected: boolean; onSelect: (id: number) => void
}) {
  const { zone, live } = item
  const alerts = live?.active_alert_count ?? 0
  const pump = live?.equipment.find((unit) => unit.kind === 'PUMP')
  const fan = live?.equipment.find((unit) => unit.kind === 'FAN')
  return <button type="button" className="plan-bed" data-planted={activeBed(item)} data-alert={alerts > 0}
    aria-label={zone.name} aria-describedby={`plan-bed-data-${zone.id}`} aria-pressed={selected} aria-controls="plan-zone-inspector" onClick={() => onSelect(zone.id)}>
    <span className="bed-heading"><strong>{zone.name}</strong>{alerts > 0 && <span className="bed-alert"><TriangleAlert size={14} />{alerts}</span>}</span>
    <BedRows />
    <span className="bed-details" id={`plan-bed-data-${zone.id}`} key={layer}>
      {layer === 'plants' && <><span>{cropLabel(item)}</span><small>{number(zone.area_m2)} м²</small></>}
      {layer === 'climate' && <><span><Thermometer size={14} /><span className="sr-only">Температура </span>{sensorLabel(sensorFor(live, 'TEMP'))}</span><small><Droplets size={14} /><span className="sr-only">Влажность </span>{sensorLabel(sensorFor(live, 'MOISTURE'))}</small></>}
      {layer === 'equipment' && <>
        <span data-running={pump?.is_on === true}><Droplets size={14} />{pump ? (pump.is_on ? 'Полив идёт' : 'Полив выкл.') : 'Полив · нет данных'}</span>
        <small data-running={fan?.is_on === true}><Fan size={14} />{fan ? (fan.is_on ? 'Вентиляция идёт' : 'Вентиляция выкл.') : 'Вентиляция · нет данных'}</small>
      </>}
    </span>
  </button>
}

function ZoneInspector({ item, simulatedAt, dataStale, href, refresh }: {
  item: PlanZone; simulatedAt?: string; dataStale: boolean; href: string; refresh: () => void
}) {
  const { zone, live } = item
  const planting = live?.planting
  const timing = planting ? plantingTiming(planting, simulatedAt) : undefined
  const temperature = sensorFor(live, 'TEMP')
  const moisture = sensorFor(live, 'MOISTURE')
  const latest = [temperature?.measured_at, moisture?.measured_at]
    .filter((value): value is string => !!value)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0]
  const alerts = live?.active_alert_count
  return <aside id="plan-zone-inspector" className="plan-inspector" aria-label="Выбранная зона">
    <div className="inspector-heading">
      <div><h2>{zone.name}</h2><p>{cropLabel(item)} · {number(zone.area_m2)} м²</p></div>
      {alerts ? <Link className="inspector-alert" href={`/alerts?zone=${zone.id}`} aria-label={`События зоны: ${alerts}`}><Bell size={17} />{alerts}</Link> : null}
    </div>
    <div className="inspector-readings">
      <div><small><Thermometer size={15} />Температура</small><strong>{sensorLabel(temperature)}</strong></div>
      <div><small><Droplets size={15} />Влажность</small><strong>{sensorLabel(moisture)}</strong></div>
    </div>
    {latest && <p className="inspector-updated">Последнее измерение {timestamp(latest)}</p>}
    {planting && <div className="inspector-harvest">
      <small>План сбора</small><strong>{date(planting.expected_at)} · {number(planting.expected_kg)} кг</strong>
      {timing && <><progress max={100} value={timing.progress} aria-label="Время до планового сбора" /><small>{timing.remaining}</small></>}
    </div>}
    {live?.equipment.length && !dataStale ? <details className="plan-equipment">
      <summary>Управление оборудованием<ChevronDown size={16} /></summary>
      <div>{live.equipment.map((unit) => <EquipmentControls key={unit.id} equipment={unit} refresh={refresh} />)}</div>
    </details> : null}
    <Link href={href} className="button primary inspector-open">{zone.active_planting_id === null ? 'Открыть зону для посадки' : 'Открыть карточку зоны'}<ArrowUpRight size={17} /></Link>
  </aside>
}
