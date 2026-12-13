import { useState } from 'react'
import type { FormEvent } from 'react'
import { mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Harvest, Items, Planting } from '../api/types'
import { Badge, Dialog, Empty, Field, Loading, Notice, Panel } from './ui'
import { date, number, timestamp } from '../format'

export function HarvestPanel({ planting, refresh }: { planting: Planting; refresh: () => void }) {
  const path = `/plantings/${planting.id}`
  const harvests = useResource<Items<Harvest>>(`${path}/harvests`)
  const action = useAction()
  const [dialog, setDialog] = useState<'harvest' | 'quantity' | 'finish'>()
  const [withWaste, setWithWaste] = useState(false)
  const rows = harvests.data?.items.filter((item) => !withWaste || item.waste_kg > 0) ?? []
  const good = harvests.data?.items.reduce((sum, item) => sum + item.good_kg, 0)
  const isActive = planting.status === 'ACTIVE'

  function open(type: typeof dialog) { action.clear(); setDialog(type) }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const success = await action.run(() => {
      if (dialog === 'finish') return mutate(`${path}/finish`, 'POST', {})
      if (dialog === 'quantity') return mutate(path, 'PATCH', { quantity: Number(form.get('quantity')) })
      return mutate(`${path}/harvests`, 'POST', { total_kg: Number(form.get('total_kg')), waste_kg: Number(form.get('waste_kg')) })
    })
    if (success) { setDialog(undefined); harvests.refresh(); refresh() }
  }

  return <Panel title={planting.crop_name} action={<Badge tone={isActive ? 'good' : 'default'}>{isActive ? 'Активная посадка' : 'Завершена'}</Badge>}>
    <div className="plant-summary">
      <div><small>Растений</small><strong>{planting.quantity}</strong></div><div><small>Годная масса / план</small><strong>{number(good)} / {number(planting.expected_kg)} кг</strong></div>
      <div><small>{planting.finished_at ? 'Дата завершения' : 'Ожидаемая готовность'}</small><strong>{date(planting.finished_at ?? planting.expected_at)}</strong></div>
    </div>
    {isActive && <div className="row"><button className="button primary" onClick={() => open('harvest')}>Добавить сбор</button><button className="button" onClick={() => open('quantity')}>Изменить количество</button><button className="button plain danger-icon" onClick={() => open('finish')}>Завершить посадку</button></div>}
    <Notice message={harvests.error} retry={harvests.refresh} stale={!!harvests.data} />
    {harvests.loading && <Loading />}
    {!!harvests.data?.items.length && <label className="check-filter"><input type="checkbox" checked={withWaste} onChange={(event) => setWithWaste(event.target.checked)} />Только сборы с браком</label>}
    {harvests.data && (rows.length ? <div className="table-scroll harvest-table" tabIndex={0}><table><thead><tr><th>Дата сбора</th><th>Всего, кг</th><th>Годная масса, кг</th><th>Брак, кг</th></tr></thead><tbody>
      {rows.map((item) => <tr key={item.id}><td>{timestamp(item.harvested_at)}</td><td>{number(item.total_kg)}</td><td>{number(item.good_kg)}</td><td>{number(item.waste_kg)}</td></tr>)}
    </tbody></table></div> : <Empty title={withWaste ? 'Сборов с браком нет' : 'Сборов пока нет'} />)}
    {dialog && <Dialog title={dialog === 'finish' ? 'Завершить посадку?' : dialog === 'quantity' ? 'Количество растений' : 'Записать сбор'} close={() => setDialog(undefined)}>
      <form className="stack" onSubmit={(event) => void save(event)}>
        {dialog === 'finish' && <p className="muted">Зона освободится. Показания и записи урожая останутся в истории.</p>}
        {dialog === 'quantity' && <Field label="Количество растений"><input name="quantity" type="number" step="1" min="1" required defaultValue={planting.quantity} /></Field>}
        {dialog === 'harvest' && <div className="form-grid"><Field label="Общая масса, кг"><input name="total_kg" type="number" step="any" min="0.0001" required /></Field><Field label="Брак, кг"><input name="waste_kg" type="number" step="any" min="0" defaultValue="0" required /></Field></div>}
        <Notice message={action.error} />
        <div className="dialog-actions"><button className="button" type="button" onClick={() => setDialog(undefined)}>Отмена</button><button className={`button ${dialog === 'finish' ? 'danger' : 'primary'}`} disabled={action.pending}>{dialog === 'finish' ? 'Завершить' : 'Сохранить'}</button></div>
      </form>
    </Dialog>}
  </Panel>
}
