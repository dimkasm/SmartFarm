import { Bell, Check, CircleAlert } from 'lucide-react'
import { useState } from 'react'
import { endpoint, mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Alert, Page, ZoneOverview } from '../api/types'
import { Badge, Empty, Link, Loading, Notice, PageTitle, Pagination, Panel } from '../components/ui'
import { alertNames, timestamp } from '../format'

const alertStatus = { OPEN: 'Открыто', ACKNOWLEDGED: 'Подтверждено', RESOLVED: 'Закрыто' }
export function Alerts({ zones, refreshOverview }: { zones: ZoneOverview[]; refreshOverview: () => void }) {
  const [filter, setFilter] = useState<'active' | 'history'>('active')
  const [offset, setOffset] = useState(0)
  const limit = 20
  const alerts = useResource<Page<Alert>>(endpoint('/alerts', { active_only: filter === 'active' ? 'true' : 'false', limit, offset }), 2500)
  const action = useAction()

  async function acknowledge(id: number) {
    if (await action.run(async () => {
      const update = await mutate<Alert>(`/alerts/${id}/ack`, 'POST', {})
      alerts.update((page) => ({ ...page, items: page.items.map((item) => item.id === id ? update : item) }))
    })) { alerts.refresh(); refreshOverview() }
  }

  return <>
    <PageTitle title="События" description="Отклонения условий выращивания и состояние датчиков." />
    <div className="tabs" aria-label="Статус событий">{(['active', 'history'] as const).map((value) => <button key={value}
      aria-pressed={filter === value} onClick={() => { setFilter(value); setOffset(0); action.clear() }}>{value === 'active' ? 'Активные' : 'Вся история'}</button>)}</div>
    <Notice message={alerts.error} retry={alerts.refresh} stale={!!alerts.data} /><Notice message={action.error} />
    {alerts.loading && <Loading />}
    {alerts.data && <Panel title={filter === 'active' ? 'Активные события' : 'История событий'}>
      {alerts.data.items.length ? <>
        <div className="alert-list">{alerts.data.items.map((alert) => <article key={alert.id} className="alert-row">
          <div className={`alert-icon ${alert.severity === 'CRITICAL' ? 'critical' : ''}`}>{alert.severity === 'CRITICAL' ? <CircleAlert size={20} /> : <Bell size={19} />}</div>
          <div className="alert-copy"><strong>{alertNames[alert.code]}</strong><small>{alert.zone_id === null ? 'Ферма' : <Link href={`/zones/${alert.zone_id}`}>{zones.find((zone) => zone.id === alert.zone_id)?.name ?? `Зона ${alert.zone_id}`}</Link>} · {timestamp(alert.opened_at)} UTC</small>
            {alert.resolved_at && <small>Закрыто · {timestamp(alert.resolved_at)} UTC</small>}</div>
          <div className="alert-actions"><small>{alert.severity === 'CRITICAL' ? 'Критично' : 'Предупреждение'}</small><Badge tone={alert.status === 'RESOLVED' ? 'good' : alert.severity === 'CRITICAL' ? 'bad' : 'warn'}>{alertStatus[alert.status]}</Badge>
            {alert.status === 'OPEN' && <button className="button compact" disabled={action.pending} onClick={() => void acknowledge(alert.id)}><Check size={15} />Подтвердить</button>}</div>
        </article>)}</div>
        <Pagination offset={offset} limit={limit} total={alerts.data.total} onChange={setOffset} />
      </> : <Empty title={filter === 'active' ? 'Активных событий нет' : 'История пока пуста'} />}
    </Panel>}
  </>
}
