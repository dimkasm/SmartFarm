import { ArrowUpRight, Bell, Droplets, Fan, Hourglass, Pause, Play, StepForward, Thermometer, Warehouse } from 'lucide-react'
import { useState } from 'react'
import { mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Alert, DashboardData, Page, SimState, ZoneOverview } from '../api/types'
import { Badge, Empty, Link, Loading, Notice, PageTitle, Panel, TextLink } from '../components/ui'
import { alertNames, number, time } from '../format'

type DashboardResource = ReturnType<typeof useResource<DashboardData>>

export function Dashboard({ dashboard }: { dashboard: DashboardResource }) {
  const { data, error, loading, refresh, update } = dashboard
  const actions = useAction()
  const activity = useResource<Page<Alert>>('/alerts?active_only=false&limit=5', 2500)
  const [expectedTick, setExpectedTick] = useState<number>()
  const sim = data?.simulation
  const waiting = !!sim && expectedTick !== undefined && sim.tick_no < expectedTick

  function submit(step: boolean) {
    if (!sim) return
    void actions.run(async () => {
      const current = step
        ? await mutate<SimState>('/simulation/step', 'POST', {})
        : await mutate<SimState>('/simulation/mode', 'POST', { mode: sim.mode === 'RUNNING' ? 'PAUSED' : 'RUNNING' })
      if (step) setExpectedTick(current.tick_no + 1)
      update((previous) => ({ ...previous, simulation: current }))
      refresh()
    })
  }
  const pending = waiting || !!sim?.pending_step

  return <>
    <PageTitle title="Обзор фермы" description="Показания датчиков, оборудование и состояние теплиц.">
      {sim && <><button className="button" disabled={actions.pending || pending || sim.mode !== 'PAUSED' || !sim.worker_alive} onClick={() => submit(true)}><StepForward size={17} />Шаг +5 мин</button>
        <button className="button primary" disabled={actions.pending || pending || !sim.worker_alive} onClick={() => submit(false)}>{sim.mode === 'RUNNING' ? <Pause size={17} /> : <Play size={17} />}{sim.mode === 'RUNNING' ? 'Пауза' : 'Запустить'}</button></>}
    </PageTitle>
    <Notice message={error} stale={!!data} retry={refresh} />
    <Notice message={actions.error} />
    {loading && <Loading />}
    {data && sim && <>
      <div className="kpi-grid">
        <article className="metric"><span><Hourglass size={17} />Модельное время</span><strong>{time(sim.simulated_at)}<small> UTC</small></strong><Badge tone={sim.mode === 'RUNNING' ? 'good' : 'default'}>{pending ? 'В ожидании шага' : sim.mode === 'RUNNING' ? 'Симуляция идёт' : 'На паузе'}</Badge></article>
        <article className="metric"><span><Droplets size={18} />Вода в баке</span><strong>{number(data.resources.water_l)}<small> л</small></strong><TextLink href="/resources">Журнал ресурсов</TextLink></article>
        <article className="metric"><span><Warehouse size={18} />Активные посадки</span><strong>{data.zones.filter((zone) => zone.planting).length}<small> из {data.zones.length} зон</small></strong><TextLink href="/farm">Управление зонами</TextLink></article>
        <article className="metric"><span><Bell size={17} />Активные события</span><strong>{data.active_alert_count}</strong><TextLink href="/alerts">Журнал событий</TextLink></article>
      </div>
      <div className="dashboard-body">
        <Panel title="Состояние зон" subtitle={`${data.zones.length} зон выращивания`} action={<Badge tone={sim.worker_alive && !error ? 'good' : 'bad'}>{sim.worker_alive && !error ? 'Симулятор на связи' : 'Симулятор недоступен'}</Badge>}>
          {data.zones.length ? <div className="zones-list">{data.zones.map((zone) => <ZoneRow key={zone.id} zone={zone} />)}</div> : <Empty title="Зоны ещё не добавлены" />}
        </Panel>
        <Panel title="Последние события" action={<Link className="icon-button" href="/alerts" aria-label="Открыть журнал событий"><ArrowUpRight size={18} /></Link>}>
          <Notice message={activity.error} retry={activity.refresh} stale={!!activity.data} />
          {activity.loading && <Loading label="Загрузка событий…" />}
          {activity.data && (activity.data.items.length ? <div className="timeline">
            {activity.data.items.map((alert) => <article key={alert.id}><i className={alert.severity === 'CRITICAL' ? 'critical' : ''} /><div><strong>{alertNames[alert.code]}</strong><small>{alert.zone_id === null ? 'Ферма' : data.zones.find((z) => z.id === alert.zone_id)?.name ?? 'Зона'} · {time(alert.opened_at)} UTC</small></div></article>)}
          </div> : <Empty title="Событий пока нет" />)}
          <div className="panel-foot"><TextLink href="/alerts">Все события</TextLink></div>
        </Panel>
      </div>
    </>}
  </>
}

function ZoneRow({ zone }: { zone: ZoneOverview }) {
  const temp = zone.sensors.find((sensor) => sensor.kind === 'TEMP')
  const moisture = zone.sensors.find((sensor) => sensor.kind === 'MOISTURE')
  const enabled = zone.equipment.filter((unit) => unit.is_on)
  return <Link className="zone-row" href={`/zones/${zone.id}`}>
    <div className="zone-name"><span className="zone-mark"><Warehouse size={17} /></span><div><strong>{zone.name}</strong><small>{zone.greenhouse_name} · {zone.planting?.crop_name ?? 'Свободна'}</small></div></div>
    <span className="zone-value"><Thermometer size={15} /><strong>{number(temp?.value)}{temp?.value != null && ' °C'}</strong>{temp?.is_stale && <small>устар.</small>}</span>
    <span className="zone-value"><Droplets size={15} /><strong>{number(moisture?.value)}{moisture?.value != null && '%'}</strong>{moisture?.is_stale && <small>устар.</small>}</span>
    <span className="zone-equipment">{enabled.length > 0 ? <><Fan size={15} />{enabled.map((unit) => unit.kind === 'PUMP' ? 'Полив' : 'Вентиляция').join(', ')}</> : <>{zone.active_alert_count > 0 ? <Badge tone="warn">Внимание</Badge> : <span className="muted">Оборудование выкл.</span>}</>}</span>
    <ArrowUpRight className="zone-arrow" size={17} aria-hidden="true" />
  </Link>
}
