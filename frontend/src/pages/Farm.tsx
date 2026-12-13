import { ArrowUpRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Crop, Farm, Items, Zone } from '../api/types'
import { Badge, Dialog, Empty, Field, Link, Loading, Notice, PageTitle, Panel } from '../components/ui'
import { number } from '../format'

type Edit = { kind: 'zone'; zone?: Zone } | { kind: 'crop'; crop?: Crop }
type Removal = { path: string; name: string }

export function FarmPage({ refreshOverview }: { refreshOverview: () => void }) {
  const farm = useResource<Farm>('/farm')
  const cropList = useResource<Items<Crop>>('/crops')
  const [tab, setTab] = useState<'zones' | 'crops'>('zones')
  const [search, setSearch] = useState('')
  const [occupancy, setOccupancy] = useState('')
  const [edit, setEdit] = useState<Edit>()
  const [removal, setRemoval] = useState<Removal>()

  const matches = (name: string) => name.toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru'))
  const crops = cropList.data?.items.filter((crop) => matches(crop.name)) ?? []
  function refresh() { farm.refresh(); cropList.refresh(); refreshOverview() }

  return <>
    <PageTitle title="Ферма">
      <button className="button primary" disabled={tab === 'zones' && !farm.data?.greenhouses.length} onClick={() => setEdit({ kind: tab === 'zones' ? 'zone' : 'crop' })}><Plus size={18} />{tab === 'zones' ? 'Добавить зону' : 'Добавить культуру'}</button>
    </PageTitle>
    <div className="filter-bar">
      <div className="segments" role="group" aria-label="Раздел фермы"><button aria-pressed={tab === 'zones'} onClick={() => { setTab('zones'); setSearch('') }}>Теплицы и зоны</button><button aria-pressed={tab === 'crops'} onClick={() => { setTab('crops'); setSearch('') }}>Культуры</button></div>
      <Field label={tab === 'zones' ? 'Поиск зоны' : 'Поиск культуры'}><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Название" /></Field>
      {tab === 'zones' && <Field label="Посадка"><select value={occupancy} onChange={(event) => setOccupancy(event.target.value)}><option value="">Все зоны</option><option value="active">С посадкой</option><option value="free">Свободные</option></select></Field>}
    </div>
    {tab === 'zones' ? <>
      <Notice message={farm.error} retry={farm.refresh} />
      {farm.loading && <Loading />}
      <div className="stack">{farm.data?.greenhouses.map((greenhouse) => {
        const zones = greenhouse.zones.filter((zone) => matches(zone.name) && (!occupancy || Boolean(zone.active_planting_id) === (occupancy === 'active')))
        return <Panel key={greenhouse.id} title={greenhouse.name} subtitle={`${greenhouse.zones.length} зон · ${number(greenhouse.zones.reduce((total, zone) => total + zone.area_m2, 0))} м²`}>
        {zones.length ? <div className="table-scroll" tabIndex={0}><table><thead><tr><th>Зона</th><th>Площадь</th><th>Посадка</th><th>Действия</th></tr></thead><tbody>
          {zones.map((zone) => <tr key={zone.id}><th scope="row"><Link className="inline-link" href={`/zones/${zone.id}`}>{zone.name}<ArrowUpRight size={14} /></Link></th><td>{number(zone.area_m2)} м²</td><td><Badge tone={zone.active_planting_id ? 'good' : 'default'}>{zone.active_planting_id ? 'Активна' : 'Свободна'}</Badge></td><td><div className="row">
            <button className="icon-button" aria-label={`Изменить ${zone.name}`} onClick={() => setEdit({ kind: 'zone', zone })}><Pencil size={16} /></button>
            <button className="icon-button danger-icon" aria-label={`Удалить ${zone.name}`} onClick={() => setRemoval({ path: `/zones/${zone.id}`, name: zone.name })}><Trash2 size={16} /></button>
          </div></td></tr>)}
        </tbody></table></div> : <Empty title={greenhouse.zones.length ? 'По фильтру зон нет' : 'В теплице пока нет зон'} />}
      </Panel>
      })}</div>
    </> : <>
      <Notice message={cropList.error} retry={cropList.refresh} />
      {cropList.loading && <Loading />}
      {cropList.data && <Panel title="Культуры" subtitle="Пороги переносятся в посадку при её создании.">
        {crops.length ? <div className="table-scroll" tabIndex={0}><table><thead><tr><th>Культура</th><th>Влажность, %</th><th>Температура, °C</th><th>Срок, дней</th><th>План, кг/м²</th><th>Действия</th></tr></thead><tbody>
          {crops.map((crop) => <tr key={crop.id}><th scope="row">{crop.name}</th><td>{[crop.moisture_min, crop.moisture_target, crop.moisture_max].map((x) => number(x)).join(' / ')}</td><td>{[crop.temp_min, crop.temp_target, crop.temp_max].map((x) => number(x)).join(' / ')}</td><td>{crop.growth_days}</td><td>{number(crop.yield_kg_m2)}</td><td><div className="row">
            <button className="icon-button" aria-label={`Изменить ${crop.name}`} onClick={() => setEdit({ kind: 'crop', crop })}><Pencil size={16} /></button>
            <button className="icon-button danger-icon" aria-label={`Удалить ${crop.name}`} onClick={() => setRemoval({ path: `/crops/${crop.id}`, name: crop.name })}><Trash2 size={16} /></button>
          </div></td></tr>)}
        </tbody></table></div> : <Empty title={search ? 'Культуры с таким названием не найдены' : 'Культуры ещё не добавлены'} />}
      </Panel>}
    </>}
    {edit && <EditDialog edit={edit} greenhouses={farm.data?.greenhouses ?? []} close={() => setEdit(undefined)} refresh={refresh} />}
    {removal && <DeleteDialog removal={removal} close={() => setRemoval(undefined)} refresh={refresh} />}
  </>
}

const cropFields = [
  { key: 'growth_days', label: 'Дней до готовности', min: 1, step: 1 },
  { key: 'yield_kg_m2', label: 'Урожайность, кг/м²', min: 0.0001, step: 'any' },
  { key: 'moisture_min', label: 'Влажность · минимум, %', min: 0, max: 100, step: 'any' },
  { key: 'moisture_target', label: 'Влажность · цель, %', min: 0, max: 100, step: 'any' },
  { key: 'moisture_max', label: 'Влажность · максимум, %', min: 0, max: 100, step: 'any' },
  { key: 'temp_min', label: 'Температура · минимум, °C', step: 'any' },
  { key: 'temp_target', label: 'Температура · цель, °C', step: 'any' },
  { key: 'temp_max', label: 'Температура · максимум, °C', step: 'any' },
] as const

function EditDialog({ edit, greenhouses, close, refresh }: {
  edit: Edit; greenhouses: Farm['greenhouses']; close: () => void; refresh: () => void
}) {
  const action = useAction()
  const [validation, setValidation] = useState<string>()
  const nameInput = useRef<HTMLInputElement>(null)
  const [duplicateName, setDuplicateName] = useState(false)
  const current = edit.kind === 'zone' ? edit.zone : edit.crop
  const path = edit.kind === 'zone' ? '/zones' : '/crops'

  useLayoutEffect(() => {
    if (duplicateName && action.error && document.activeElement === document.body) nameInput.current?.focus()
  }, [duplicateName, action.error])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
    setValidation(undefined)
    setDuplicateName(false)
    if (!name) { setValidation('Введите название.'); return }
    const fields = edit.kind === 'zone'
      ? { area_m2: Number(form.get('area_m2')), ...(!current && { greenhouse_id: Number(form.get('greenhouse_id')) }) }
      : Object.fromEntries(cropFields.map(({ key }) => [key, Number(form.get(key))]))
    if (edit.kind === 'crop' && !(
      fields.moisture_min < fields.moisture_target && fields.moisture_target < fields.moisture_max
      && fields.temp_min < fields.temp_target && fields.temp_target < fields.temp_max
    )) {
      setValidation('Минимум должен быть ниже цели, а цель — ниже максимума.')
      return
    }
    const success = await action.run(async () => {
      try {
        await mutate(current ? `${path}/${current.id}` : path, current ? 'PATCH' : 'POST', { name, ...fields })
      } catch (error) {
        if (edit.kind === 'zone' && !current && error instanceof ApiError && error.status === 409
          && error.code === 'DUPLICATE_NAME' && nameInput.current?.value.trim() === name) setDuplicateName(true)
        throw error
      }
    })
    if (success) { refresh(); close() }
  }

  return <Dialog title={current ? `Редактирование · ${current.name}` : edit.kind === 'zone' ? 'Новая зона' : 'Новая культура'} close={close}>
    <form className="stack" onSubmit={(event) => void submit(event)}>
      <Field label="Название"><input ref={nameInput} name="name" defaultValue={current?.name} required maxLength={100}
        aria-invalid={duplicateName || undefined} aria-describedby={duplicateName ? 'zone-name-error' : undefined}
        onChange={() => { if (duplicateName) { setDuplicateName(false); action.clear() } }} /></Field>
      {edit.kind === 'zone' ? <div className="form-grid">
        {!edit.zone && <Field label="Теплица"><select aria-label="Теплица" name="greenhouse_id" required>{greenhouses.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>}
        <Field label="Площадь, м²"><input name="area_m2" type="number" min="0.0001" step="any" defaultValue={edit.zone?.area_m2} required /></Field>
      </div> : <div className="form-grid">{cropFields.map(({ key, label, step, ...bounds }) =>
        <Field key={key} label={label}><input name={key} type="number" step={step} {...bounds} defaultValue={edit.crop?.[key]} required /></Field>)}</div>}
      {duplicateName ? <div id="zone-name-error"><Notice message={action.error} /></div> : <Notice message={validation ?? action.error} />}
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Отмена</button><button className="button primary" disabled={action.pending}>Сохранить</button></div>
    </form>
  </Dialog>
}

function DeleteDialog({ removal, close, refresh }: { removal: Removal; close: () => void; refresh: () => void }) {
  const action = useAction()
  async function remove() {
    if (await action.run(() => mutate(removal.path, 'DELETE'))) { refresh(); close() }
  }
  return <Dialog title={`Удалить «${removal.name}»?`} close={close}><p className="muted">Запись исчезнет из справочника.</p><Notice message={action.error} />
    <div className="dialog-actions"><button className="button" onClick={close}>Отмена</button><button className="button danger" disabled={action.pending} onClick={() => void remove()}>Удалить</button></div>
  </Dialog>
}
