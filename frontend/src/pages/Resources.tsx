import { Droplets, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { endpoint, isDemo, mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Movement, Page, Resources, ZoneOverview } from '../api/types'
import { PeriodFilter } from '../components/PeriodFilter'
import { recentPeriod } from '../period'
import type { Period } from '../period'
import { Empty, Field, Link, Loading, Notice, PageTitle, Pagination, Panel } from '../components/ui'
import { zonePath } from '../farmModel'
import { number, timestamp } from '../format'

type RefillOperation = { quantity: number; key: string }
function savedOperation(refillKey: string): RefillOperation | undefined {
  const raw = sessionStorage.getItem(refillKey)
  if (!raw) return undefined
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && 'quantity' in value && 'key' in value
      && typeof value.quantity === 'number' && value.quantity > 0 && typeof value.key === 'string') {
      return { quantity: value.quantity, key: value.key }
    }
  } catch {
    sessionStorage.removeItem(refillKey)
  }
  return undefined
}

export function ResourcesPage({ simulatedAt, zones, farmId, defaultFarmId, refreshOverview }: {
  simulatedAt?: string; zones: ZoneOverview[]; farmId?: number; defaultFarmId?: number; refreshOverview: () => void
}) {
  const refillKey = isDemo ? `smartfarm.refill.demo.${farmId}`
    : farmId === defaultFarmId ? 'smartfarm.refill.api' : `smartfarm.refill.api.${farmId}`
  const zoneIndex = new Map(zones.map((zone) => [zone.id, zone]))
  const resources = useResource<Resources>('/resources', 2500)
  const [selection, setSelection] = useState<Period>()
  const [kind, setKind] = useState('')
  const [offset, setOffset] = useState(0)
  const [saved] = useState(() => savedOperation(refillKey))
  const [amount, setAmount] = useState(saved ? String(saved.quantity) : '')
  const [success, setSuccess] = useState<string>()
  const operation = useRef(saved)
  const action = useAction()
  const period = selection ?? (simulatedAt ? recentPeriod(simulatedAt) : undefined)
  const limit = 20
  const journal = useResource<Page<Movement>>(period ? endpoint('/resources/movements', { ...period, kind, offset, limit }) : null, 2500)

  async function refill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const quantity = Number(amount)
    if (!Number.isFinite(quantity) || quantity <= 0) return
    if (operation.current?.quantity !== quantity) {
      operation.current = { quantity, key: crypto.randomUUID() }
      sessionStorage.setItem(refillKey, JSON.stringify(operation.current))
    }
    const key = operation.current.key
    setSuccess(undefined)
    const completed = await action.run(async () => {
      const updated = await mutate<{ water_l: number; quantity_l: number }>('/resources/water/refill', 'POST', { quantity_l: quantity, operation_key: key })
      resources.update((previous) => ({ ...previous, water_l: updated.water_l }))
      setSuccess(`Добавлено ${number(updated.quantity_l, 4)} л воды.`)
    })
    if (completed) {
      operation.current = undefined
      sessionStorage.removeItem(refillKey)
      setAmount('')
      resources.refresh(); setOffset(0); journal.refresh(); refreshOverview()
    }
  }

  return <>
    <PageTitle title="Ресурсы" />
    <Notice message={resources.error} retry={resources.refresh} stale={!!resources.data} />
    <div className="stack">
      <div className="two">
        <Panel title="Вода в баке"><div className="headline-metric"><span className="metric-icon"><Droplets size={23} /></span><strong>{number(resources.data?.water_l)} <small>л</small></strong></div>
          {resources.data && <p className="muted">Вода {number(resources.data.water_price_per_l, 4)} ₽/л · Энергия {number(resources.data.energy_price_per_kwh, 4)} ₽/кВт·ч</p>}
          {resources.loading && <Loading />}
        </Panel>
        <Panel title="Пополнить бак"><form className="filters" onSubmit={(event) => void refill(event)}><Field label="Объём, л"><input type="number" step="any" min="0.0001" value={amount} onChange={(event) => { setAmount(event.target.value); setSuccess(undefined) }} required placeholder="50" /></Field>
          <button className="button primary" disabled={action.pending}><Plus size={17} />Пополнить</button></form>
          <Notice message={action.error} />{success && <p className="success" role="status">{success}</p>}
        </Panel>
      </div>
      <Panel title="Журнал движений">
        <div className="ledger-toolbar">
          <div className="segments" role="group" aria-label="Ресурс">
            {[['', 'Все'], ['WATER_L', 'Вода'], ['ENERGY_KWH', 'Энергия']].map(([value, label]) => <button
              key={value} type="button" aria-pressed={kind === value} onClick={() => { setKind(value); setOffset(0) }}>{label}</button>)}
          </div>
          {period && <PeriodFilter period={period} onApply={(value) => { setSelection(value); setOffset(0) }} />}
        </div>
        <Notice message={journal.error} retry={journal.refresh} stale={!!journal.data} />
        {journal.loading && <Loading />}
        {journal.data && (journal.data.items.length ? <>
          <div className="table-scroll" tabIndex={0}><table><thead><tr><th>Время</th><th>Операция</th><th>Зона</th><th>Объём</th><th>Тариф, ₽</th></tr></thead><tbody>
            {journal.data.items.map((movement) => <tr key={movement.id}><td>{timestamp(movement.occurred_at)}</td><td><span className="ledger-operation">{movement.direction === 'REFILL' ? 'Пополнение воды' : movement.kind === 'WATER_L' ? 'Расход воды' : 'Потребление энергии'}</span></td>
              <td>{movement.zone_id === null ? 'Ферма' : <Link className="inline-link" href={`/zones/${movement.zone_id}`}>{zonePath(zoneIndex.get(movement.zone_id)) || `Зона ${movement.zone_id}`}</Link>}</td><td className={movement.direction === 'REFILL' ? 'ledger-in' : undefined}>{movement.direction === 'REFILL' ? '+' : movement.kind === 'WATER_L' ? '−' : ''}{number(movement.quantity, 4)} {movement.kind === 'WATER_L' ? 'л' : 'кВт·ч'}</td><td>{number(movement.unit_price, 4)}</td></tr>)}
          </tbody></table></div>
          <Pagination offset={offset} limit={limit} total={journal.data.total} onChange={setOffset} />
        </> : <Empty title="Движений за этот период нет" detail="Выберите другой диапазон или тип ресурса." />)}
      </Panel>
    </div>
  </>
}
