import { Check } from 'lucide-react'
import { useState } from 'react'
import { endpoint, mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Alert, Page, ZoneOverview } from '../api/types'
import { Empty, Field, Link, Loading, Notice, PageTitle, Pagination, Panel } from '../components/ui'
import { alertNames, timestamp } from '../format'

const alertStatus = { OPEN: 'Открыто', ACKNOWLEDGED: 'Подтверждено', RESOLVED: 'Закрыто' }
export function Alerts({ zones, refreshOverview }: { zones: ZoneOverview[]; refreshOverview: () => void }) {
  const [filter, setFilter] = useState<'active' | 'history'>('active')
  const [zoneId, setZoneId] = useState('')
  const [severity, setSeverity] = useState('')
  const [offset, setOffset] = useState(0)
  const limit = 20
  const alerts = useResource<Page<Alert>>(endpoint('/alerts', { active_only: filter === 'active' ? 'true' : 'false', limit, offset, zone_id: zoneId, severity }), 2500)
  const action = useAction()

  async function acknowledge(id: number) {
    if (await action.run(async () => {
      const update = await mutate<Alert>(`/alerts/${id}/ack`, 'POST', {})
      alerts.update((page) => ({ ...page, items: page.items.map((item) => item.id === id ? update : item) }))
    })) { alerts.refresh(); refreshOverview() }
  }

  return <>
    <PageTitle title="События" />
    <div className="filter-bar">
      <div className="segments" role="group" aria-label="Статус событий">{(['active', 'history'] as const).map((value) => <button key={value}
        aria-pressed={filter === value} onClick={() => { setFilter(value); setOffset(0); action.clear() }}>{value === 'active' ? 'Активные' : 'Вся история'}</button>)}</div>
      <Field label="Зона"><select aria-label="Зона" value={zoneId} onChange={(event) => { setZoneId(event.target.value); setOffset(0) }}>
        <option value="">Все зоны</option><option value="farm">Вся ферма</option>{zones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name}</option>)}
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
            <tbody>{alerts.data.items.map((alert) => <tr key={alert.id}>
              <th scope="row"><strong>{alertNames[alert.code]}</strong><small className={`event-severity ${alert.severity === 'CRITICAL' ? 'critical' : ''}`}>{alert.severity === 'CRITICAL' ? 'Критично' : 'Предупреждение'}</small></th>
              <td>{alert.zone_id === null ? 'Ферма' : <Link className="inline-link" href={`/zones/${alert.zone_id}`}>{zones.find((zone) => zone.id === alert.zone_id)?.name ?? `Зона ${alert.zone_id}`}</Link>}</td>
              <td><time dateTime={alert.opened_at}>{timestamp(alert.opened_at)}</time></td>
              <td><span className="event-status" data-status={alert.status}>{alertStatus[alert.status]}</span>{alert.resolved_at && <small className="resolved-time">{timestamp(alert.resolved_at)}</small>}</td>
              <td className="event-action">{alert.status === 'OPEN' && <button className="button compact" disabled={action.pending} onClick={() => void acknowledge(alert.id)}><Check size={15} aria-hidden="true" />Подтвердить</button>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <Pagination offset={offset} limit={limit} total={alerts.data.total} onChange={setOffset} />
      </> : <Empty title={filter === 'active' ? 'Активных событий нет' : 'История пока пуста'} />}
    </Panel>}
  </>
}
