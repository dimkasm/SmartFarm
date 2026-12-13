import { Check } from 'lucide-react'
import { useState } from 'react'
import { endpoint, isDemo, mutate, request } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Alert, Farm, Page, ZoneOverview } from '../api/types'
import { Empty, Field, Link, Loading, Notice, PageTitle, Pagination, Panel } from '../components/ui'
import { linkToFarm } from '../workspaceRoutes'
import { alertReading, farmName, zonePath } from '../farmModel'
import { alertNames, timestamp } from '../format'

const alertStatus = { OPEN: 'Открыто', ACKNOWLEDGED: 'Подтверждено', RESOLVED: 'Закрыто' }
async function findEvent(path: string, init?: RequestInit): Promise<Alert | null> {
  const match = new URL(path, location.origin).searchParams
  const filter = match.get('zone')
  const id = Number(match.get('event'))
  const limit = 100
  for (let offset = 0; ; offset += limit) {
    const page = await request<Page<Alert>>(endpoint('/alerts', { active_only: 'false', zone_id: filter ?? undefined, limit, offset }), init)
    const event = page.items.find((item) => item.id === id)
    if (event) return event
    if (offset + limit >= page.total || !page.items.length) return null
  }
}

export function Alerts({ zones, farms, demo, query, refreshOverview }: {
  zones: ZoneOverview[]; farms: Farm[]; demo: boolean; query: URLSearchParams; refreshOverview: () => void
}) {
  const [filter, setFilter] = useState<'active' | 'history'>('active')
  const [zoneId, setZoneId] = useState(query.get('zone') ?? '')
  const [severity, setSeverity] = useState('')
  const [offset, setOffset] = useState(0)
  const limit = 20
  const alerts = useResource<Page<Alert>>(endpoint('/alerts', { active_only: filter === 'active' ? 'true' : 'false', limit, offset, zone_id: zoneId, severity }), 2500)
  const eventId = query.get('event')
  const event = useResource<Alert | null>(eventId ? endpoint('/alerts', { event: eventId, zone: query.get('zone') ?? undefined }) : null, undefined, findEvent)
  const action = useAction()
  const allFarms = isDemo && farms.length > 1

  function zoneLabel(zone: ZoneOverview) {
    return zonePath(zone, allFarms ? farmName(farms, zone.id) : undefined)
  }

  async function acknowledge(id: number) {
    if (await action.run(async () => {
      const update = await mutate<Alert>(`/alerts/${id}/ack`, 'POST', {})
      alerts.update((page) => ({ ...page, items: page.items.map((item) => item.id === id ? update : item) }))
      event.update((previous) => previous?.id === update.id ? update : previous)
    })) { alerts.refresh(); event.refresh(); refreshOverview() }
  }

  return <>
    <PageTitle title="События" />
    {eventId && <Panel className="selected-event" title="Выбранное событие">
      <Notice message={event.error} retry={event.refresh} />
      {event.loading && <Loading label="Поиск события…" />}
      {event.data === null && <Empty title="Событие не найдено" />}
      {event.data && <div className="row between">
        <div><strong>{alertNames[event.data.code]}</strong><p>{farms.find((farm) => farm.id === event.data?.farm_id)?.name ?? 'Ферма'} · {timestamp(event.data.opened_at)} · {alertStatus[event.data.status]}</p></div>
        {event.data.status === 'OPEN' && (!allFarms
          ? <button className="button compact" disabled={action.pending} onClick={() => void acknowledge(event.data!.id)}><Check size={15} />Подтвердить</button>
          : <Link className="button compact" href={linkToFarm(`/alerts?event=${event.data.id}&zone=farm`, event.data.farm_id, demo)}>Открыть на ферме</Link>)}
      </div>}
    </Panel>}
    <div className="filter-bar">
      <div className="segments" role="group" aria-label="Статус событий">{(['active', 'history'] as const).map((value) => <button key={value}
        aria-pressed={filter === value} onClick={() => { setFilter(value); setOffset(0); action.clear() }}>{value === 'active' ? 'Активные' : 'Вся история'}</button>)}</div>
      <Field label="Зона"><select aria-label="Зона" value={zoneId} onChange={(event) => { setZoneId(event.target.value); setOffset(0) }}>
        <option value="">Все зоны</option><option value="farm">Вся ферма</option>{zones.map((zone) => <option key={zone.id} value={zone.id}>{zoneLabel(zone)}</option>)}
      </select></Field>
      <Field label="Важность"><select aria-label="Важность" value={severity} onChange={(event) => { setSeverity(event.target.value); setOffset(0) }}>
        <option value="">Любая</option><option value="WARNING">Предупреждения</option><option value="CRITICAL">Критические</option>
      </select></Field>
    </div>
    <Notice message={alerts.error} retry={alerts.refresh} stale={!!alerts.data} /><Notice message={action.error} />
    {alerts.loading && <Loading />}
    {alerts.data && <Panel className="event-log">
      {alerts.data.items.length ? <>
        <div className="table-scroll" tabIndex={0}>
          <table aria-label={filter === 'active' ? 'Активные события' : 'История событий'}>
            <thead><tr><th>Событие</th><th>Зона</th><th>Обнаружено</th><th>Статус</th><th><span className="sr-only">Действие</span></th></tr></thead>
            <tbody>{alerts.data.items.map((alert) => {
              const zone = zones.find((item) => item.id === alert.zone_id)
              const reading = alertReading(alert, zone)
              return <tr key={alert.id} data-selected={String(alert.id) === eventId}>
              <th scope="row"><strong>{alertNames[alert.code]}</strong><small className={`event-severity ${alert.severity === 'CRITICAL' ? 'critical' : ''}`}>{alert.severity === 'CRITICAL' ? 'Критично' : 'Предупреждение'}</small>{reading && <small className="event-severity">{reading}</small>}</th>
              <td>{alert.zone_id === null ? farms.find((farm) => farm.id === alert.farm_id)?.name ?? 'Ферма'
                : <Link className="inline-link" href={linkToFarm(`/zones/${alert.zone_id}?event=${alert.id}`, alert.farm_id, demo)}>{zone ? zoneLabel(zone) : `Зона ${alert.zone_id}`}</Link>}</td>
              <td><time dateTime={alert.opened_at}>{timestamp(alert.opened_at)}</time></td>
              <td><span className="event-status" data-status={alert.status}>{alertStatus[alert.status]}</span>{alert.resolved_at && <small className="resolved-time">{timestamp(alert.resolved_at)}</small>}</td>
              <td className="event-action">{alert.status === 'OPEN' && !allFarms && String(alert.id) !== eventId && <button className="button compact" disabled={action.pending} onClick={() => void acknowledge(alert.id)}><Check size={15} aria-hidden="true" />Подтвердить</button>}</td>
            </tr>})}</tbody>
          </table>
        </div>
        <Pagination offset={offset} limit={limit} total={alerts.data.total} onChange={setOffset} />
      </> : <Empty title={filter === 'active' ? 'Активных событий нет' : 'История пока пуста'} />}
    </Panel>}
  </>
}
