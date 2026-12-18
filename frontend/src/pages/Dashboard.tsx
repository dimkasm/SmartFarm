import { ArrowUpRight, Bell, ClipboardList, Clock3, Droplets, Fan, LayoutGrid, List, Pause, Play, Sprout, StepForward, Thermometer, Warehouse } from 'lucide-react'
import { useState } from 'react'
import { mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Alert, Farm, Page, SimState, WorkspaceDashboard, ZoneOverview } from '../api/types'
import { Badge, Empty, Link, Loading, Notice, PageTitle, Panel, TextLink } from '../components/ui'
import { GreenhousePreview } from '../components/GreenhousePlan'
import { linkToFarm } from '../workspaceRoutes'
import { alertReading, farmName, houseIndex, orderAlerts, zonePath } from '../farmModel'
import type { HouseEntry } from '../farmModel'
import { alertNames, date, number, time, timestamp } from '../format'

type DashboardResource = ReturnType<typeof useResource<WorkspaceDashboard>>

export function Dashboard({ dashboard, farms, allFarms, showBriefing, showAssistant }: {
  dashboard: DashboardResource; farms: Farm[]; allFarms: boolean; showBriefing: boolean; showAssistant: boolean
}) {
  const { data, error, loading, refresh, update } = dashboard
  const actions = useAction()
  const critical = useResource<Page<Alert>>('/alerts?active_only=true&limit=6&severity=CRITICAL', 3000)
  const warnings = useResource<Page<Alert>>('/alerts?active_only=true&limit=6&severity=WARNING', 3000)
  const [expectedTick, setExpectedTick] = useState<number>()
  const [view, setView] = useState<'map' | 'list'>('map')
  const sim = data?.simulation
  const waiting = !!sim && expectedTick !== undefined && sim.tick_no < expectedTick
  const pending = waiting || !!sim?.pending_step

  function submit(step: boolean) {
    if (!sim) return
    void actions.run(async () => {
      const current = step
        ? await mutate<SimState>('/simulation/step', 'POST', {})
        : await mutate<SimState>('/simulation/mode', 'POST', { mode: sim.mode === 'RUNNING' ? 'PAUSED' : 'RUNNING' })
      if (step) setExpectedTick(current.tick_no + 1)
      update((previous) => previous.simulation ? { ...previous, simulation: current } : previous)
      refresh()
    })
  }

  const zones = data?.zones ?? []
  const index = houseIndex(farms, zones)
  const attention = [...(critical.data?.items ?? []), ...(warnings.data?.items ?? [])]
    .filter((alert, position, list) => list.findIndex((item) => item.id === alert.id) === position)
    .sort(orderAlerts).slice(0, 6)

  return <>
    <PageTitle title={allFarms ? 'Обзор ферм' : 'Обзор фермы'} description={allFarms ? undefined : farms[0]?.name}>
      {(showBriefing || showAssistant) && <>
        {showBriefing && <Link href="/briefing" className="button"><ClipboardList size={16} aria-hidden="true" />Сводка по ферме</Link>}
        {showAssistant && <Link href="/assistant" className="button">Открыть дежурного<ArrowUpRight size={16} aria-hidden="true" /></Link>}
      </>}
    </PageTitle>
    <Notice message={error} stale={!!data} retry={refresh} />
    <Notice message={actions.error} />
    {loading && <Loading />}
    {data && <>
      {sim ? <section className="simulation-bar" aria-label="Симуляция">
        <div className="simulation-clock"><div className="workspace-icon"><Clock3 size={20} /></div><div><small>Модельное время</small><strong><time dateTime={sim.simulated_at}>{time(sim.simulated_at)}</time> <span>{date(sim.simulated_at)}</span></strong></div></div>
        <Badge tone={!sim.worker_alive ? 'bad' : pending ? 'warn' : sim.mode === 'RUNNING' ? 'good' : 'default'}>
          {!sim.worker_alive ? 'Симулятор недоступен' : pending ? 'В ожидании шага' : sim.mode === 'RUNNING' ? 'Симуляция идёт' : 'На паузе'}
        </Badge>
        <div className="row simulation-actions">
          <button className="button" disabled={actions.pending || pending || sim.mode !== 'PAUSED' || !sim.worker_alive} onClick={() => submit(true)}><StepForward size={17} />Шаг +5 мин</button>
          <button className="button primary" disabled={actions.pending || pending || !sim.worker_alive} onClick={() => submit(false)}>
            {sim.mode === 'RUNNING' ? <Pause size={17} /> : <Play size={17} />}{sim.mode === 'RUNNING' ? 'Пауза' : 'Запустить'}
          </button>
        </div>
      </section> : <section className="simulation-bar" aria-label="Симуляция"><div className="simulation-clock"><div className="workspace-icon"><Clock3 size={20} /></div><div><strong>Симуляция</strong><small>Выберите ферму, чтобы управлять её модельным временем</small></div></div>
        <div className="row simulation-actions">{farms.map((farm) => <Link className="button" key={farm.id} href={linkToFarm('/', farm.id)}>{farm.name}</Link>)}</div>
      </section>}

      <div className="ops-metrics">
        {allFarms && <Metric Icon={LayoutGrid} label="Фермы" value={farms.length} href="/farms" />}
        <Metric Icon={Warehouse} label="Теплицы" value={index.length} href="/farm?type=houses" />
        <Metric Icon={Sprout} label="Зоны с посадками" value={zones.filter((zone) => zone.planting).length} unit={`из ${zones.length}`} href="/farm?type=zones&state=planted" />
        <Metric Icon={Bell} label="Активные события" value={data.active_alert_count} unit={critical.data?.total ? `критичных: ${critical.data.total}` : undefined} href="/alerts" />
        {data.resources && <Metric Icon={Droplets} label="Вода в баке" value={data.resources.water_l} unit="л" href="/resources" />}
      </div>

      <div className="ops-content">
        <div className="stack">
          {farms.length > 0 && <Panel title={allFarms ? 'Фермы' : 'Карта теплиц'} action={<div className="segments icon-segments" role="group" aria-label="Вид теплиц">
            <button aria-pressed={view === 'map'} onClick={() => setView('map')} aria-label="Карта"><LayoutGrid size={17} /></button>
            <button aria-pressed={view === 'list'} onClick={() => setView('list')} aria-label="Список"><List size={17} /></button>
          </div>}>
            {farms.map((farm) => {
              const entries = index.filter((item) => item.farm.id === farm.id)
              const counts = data && 'farm_alert_counts' in data ? data.farm_alert_counts[farm.id] : undefined
              const activeClock = data && 'farm_simulations' in data ? data.farm_simulations[farm.id] : undefined
              return <section className="farm-board" key={farm.id} aria-label={farm.name}>
                {allFarms && <div className="farm-board-head">
                  <div><h3><Link href={linkToFarm('/farm', farm.id)}>{farm.name}<ArrowUpRight size={15} /></Link></h3>
                    <small>Теплиц: {entries.length} · Зон: {entries.reduce((total, entry) => total + entry.zones.length, 0)}</small></div>
                  <div className="row">{activeClock && <small>{time(activeClock.simulated_at)} · {activeClock.mode === 'RUNNING' ? 'Идёт' : 'Пауза'}</small>}
                    {counts && <><Badge tone={counts.CRITICAL ? 'bad' : 'default'}>Критичных: {counts.CRITICAL}</Badge><Badge tone={counts.WARNING ? 'warn' : 'default'}>Предупреждений: {counts.WARNING}</Badge></>}
                  </div>
                </div>}
                {entries.length ? <div className={view === 'map' ? 'house-map' : 'house-list'} data-featured={entries.length <= 4}>{entries.map((entry) => <HouseTile key={entry.house.id} entry={entry} />)}</div>
                  : <Empty title="На ферме пока нет теплиц" />}
              </section>
            })}
          </Panel>}
          {!allFarms && <Panel title="Состояние зон">
            {zones.length ? <div>{zones.map((zone) => <ZoneRow key={zone.id} zone={zone} />)}</div> : <Empty title="Зоны ещё не добавлены" />}
          </Panel>}
        </div>
        <Panel title="Требуют внимания" action={<Link className="icon-button" href="/alerts" aria-label="Открыть журнал событий"><ArrowUpRight size={18} /></Link>}>
          <Notice message={critical.error} retry={critical.refresh} stale={!!critical.data} />
          <Notice message={warnings.error} retry={warnings.refresh} stale={!!warnings.data} />
          {(critical.loading || warnings.loading) && !attention.length && <Loading label="Загрузка событий…" />}
          {attention.length ? <div className="attention-list">
            {attention.map((alert) => {
              const zone = zones.find((item) => item.id === alert.zone_id)
              const farm = farms.find((item) => item.id === alert.farm_id)
              const context = farm?.name ?? (zone ? farmName(farms, zone.id) : undefined)
              const href = alert.zone_id === null ? `/alerts?event=${alert.id}&zone=farm` : `/zones/${alert.zone_id}?event=${alert.id}`
              const reading = alertReading(alert, zone)
              return <Link key={alert.id} href={linkToFarm(href, alert.farm_id)} className="attention-row" data-severity={alert.severity}>
                <span className="attention-level">{alert.severity === 'CRITICAL' ? 'Критично' : 'Предупреждение'}</span>
                <strong>{alertNames[alert.code]}<ArrowUpRight size={15} /></strong>
                <span>{zonePath(zone, context) || 'Ферма'}</span>
                {reading && <span>{reading}</span>}<time dateTime={alert.opened_at}>{timestamp(alert.opened_at)}</time>
              </Link>
            })}
          </div> : critical.data && warnings.data && <Empty title="Активных событий нет" />}
          <div className="panel-foot"><TextLink href="/alerts">Журнал событий</TextLink></div>
        </Panel>
      </div>
    </>}
  </>
}

function Metric({ Icon, label, value, unit, href }: { Icon: typeof LayoutGrid; label: string; value: number; unit?: string; href: string }) {
  return <Link className="ops-metric" href={href}>
    <span className="workspace-icon"><Icon size={17} /></span><span className="ops-metric-text"><small>{label}</small><strong>{number(value)} {unit && <small>{unit}</small>}</strong></span><ArrowUpRight className="ops-metric-arrow" size={15} />
  </Link>
}

function HouseTile({ entry }: { entry: HouseEntry }) {
  const { farm, house, zones } = entry
  const alerts = zones.reduce((total, { live }) => total + (live?.active_alert_count ?? 0), 0)
  const crops = [...new Set(zones.flatMap(({ live }) => live?.planting?.crop_name ?? []))]
  const planted = zones.filter(({ zone }) => zone.active_planting_id !== null).length
  const hasReadings = zones.some(({ live }) => live?.sensors.some((sensor) => !sensor.is_stale && sensor.value !== null))
  return <Link className="house-tile" href={linkToFarm(`/greenhouses/${house.id}`, farm.id)}>
    <GreenhousePreview zones={zones} />
    <div className="house-tile-body">
      <strong>{house.name}<ArrowUpRight size={17} /></strong>
      <small>{crops.join(', ') || (planted ? 'Уточняем культуры' : 'Нет посадок')}</small>
      <span className="house-tile-note">
        <small>{planted} / {zones.length} зон занято</small>
        {alerts > 0 ? <Badge tone="warn">Событий: {alerts}</Badge> : <small>{hasReadings ? 'Событий нет' : 'Нет показаний'}</small>}
      </span>
    </div>
  </Link>
}

function ZoneRow({ zone }: { zone: ZoneOverview }) {
  const temp = zone.sensors.find((sensor) => sensor.kind === 'TEMP')
  const moisture = zone.sensors.find((sensor) => sensor.kind === 'MOISTURE')
  const enabled = zone.equipment.filter((unit) => unit.is_on)
  return <Link className="zone-row" href={`/zones/${zone.id}`}>
    <div className="zone-name"><div><strong>{zone.name}</strong><small>{zone.greenhouse_name} · {zone.planting?.crop_name ?? 'Свободна'}</small></div></div>
    <span className="zone-value"><Thermometer size={15} /><strong>{number(temp?.value)}{temp?.value != null && ' °C'}</strong>{temp?.is_stale && <small>устар.</small>}</span>
    <span className="zone-value"><Droplets size={15} /><strong>{number(moisture?.value)}{moisture?.value != null && '%'}</strong>{moisture?.is_stale && <small>устар.</small>}</span>
    <span className="zone-equipment">{enabled.length > 0 ? <><Fan size={15} />{enabled.map((unit) => unit.kind === 'PUMP' ? 'Полив' : 'Вентиляция').join(', ')}</> : <>{zone.active_alert_count > 0 ? <Badge tone="warn">Внимание</Badge> : <span className="muted">Оборудование выкл.</span>}</>}</span>
    <ArrowUpRight className="zone-arrow" size={17} aria-hidden="true" />
  </Link>
}
