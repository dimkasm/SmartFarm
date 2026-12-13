import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Crop, Items } from '../api/types'
import { searchMatches } from '../farmModel'
import { number } from '../format'
import { Dialog, Empty, Field, Loading, Notice, PageTitle, Panel } from './ui'

const other = 'Прочие'
const cropFields = [
  { key: 'moisture_min', label: 'Влажность · минимум, %', min: 0, max: 100 },
  { key: 'moisture_target', label: 'Влажность · цель, %', min: 0, max: 100 },
  { key: 'moisture_max', label: 'Влажность · максимум, %', min: 0, max: 100 },
  { key: 'temp_min', label: 'Температура · минимум, °C' },
  { key: 'temp_target', label: 'Температура · цель, °C' },
  { key: 'temp_max', label: 'Температура · максимум, °C' },
] as const

export function CropCatalog({ crops, query, type, setQuery, setType, refresh, remove }: {
  crops: ReturnType<typeof useResource<Items<Crop>>>; query: string; type: string
  setQuery: (value: string) => void; setType: (value: string) => void; refresh: () => void; remove: (crop: Crop) => void
}) {
  const [edit, setEdit] = useState<{ crop?: Crop }>()
  const records = crops.data?.items ?? []
  const types = [...new Set(records.map((crop) => crop.crop_type ?? other))].sort((a, b) => a.localeCompare(b, 'ru'))
  const filtered = records.filter((crop) => (!type || type === (crop.crop_type ?? other))
    && searchMatches(query, crop.name, crop.crop_type ?? other))
  return <>
    <PageTitle title="Культуры и сорта">
      <button className="button primary" onClick={() => setEdit({})}><Plus size={18} />Добавить сорт</button>
    </PageTitle>
    <Notice message={crops.error} retry={crops.refresh} stale={!!crops.data} />
    {crops.loading && <Loading />}
    {crops.data && <Panel title="Справочник сортов" subtitle="Срок, урожайность и пороги используются при создании посадки.">
      <div className="filter-bar">
        <Field label="Поиск сорта"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Название сорта или тип культуры" /></Field>
        <Field label="Тип культуры"><select aria-label="Тип культуры" value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">Все типы</option>{types.map((kind) => <option key={kind}>{kind}</option>)}
        </select></Field>
      </div>
      {filtered.length ? <div className="table-scroll" tabIndex={0}><table><thead><tr>
        <th>Сорт</th><th>Тип культуры</th><th>Влажность, %</th><th>Температура, °C</th><th>Срок, дней</th><th>План, кг/м²</th><th>Действия</th>
      </tr></thead><tbody>
        {filtered.map((crop) => <tr key={crop.id}>
          <th scope="row">{crop.name}</th><td>{crop.crop_type ?? other}</td>
          <td>{[crop.moisture_min, crop.moisture_target, crop.moisture_max].map((x) => number(x)).join(' / ')}</td>
          <td>{[crop.temp_min, crop.temp_target, crop.temp_max].map((x) => number(x)).join(' / ')}</td>
          <td>{crop.growth_days}</td><td>{number(crop.yield_kg_m2)}</td><td><div className="row">
            <button className="icon-button" aria-label={`Изменить ${crop.name}`} onClick={() => setEdit({ crop })}><Pencil size={16} /></button>
            <button className="icon-button danger-icon" aria-label={`Удалить ${crop.name}`} onClick={() => remove(crop)}><Trash2 size={16} /></button>
          </div></td>
        </tr>)}
      </tbody></table></div> : <Empty title={query || type ? 'По фильтрам сортов нет' : 'Сорта ещё не добавлены'} />}
    </Panel>}
    {edit && <CropEditor crop={edit.crop} types={types} selectedType={type} close={() => setEdit(undefined)} refresh={refresh} />}
  </>
}

function CropEditor({ crop, types, selectedType, close, refresh }: {
  crop?: Crop; types: string[]; selectedType: string; close: () => void; refresh: () => void
}) {
  const action = useAction()
  const [validation, setValidation] = useState<string>()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
    const crop_type = String(form.get('crop_type')).trim()
    const bounds = Object.fromEntries(cropFields.map(({ key }) => [key, Number(form.get(key))]))
    setValidation(undefined)
    if (!name || !crop_type) { setValidation('Введите название сорта и тип культуры.'); return }
    if (!(bounds.moisture_min < bounds.moisture_target && bounds.moisture_target < bounds.moisture_max
      && bounds.temp_min < bounds.temp_target && bounds.temp_target < bounds.temp_max)) {
      setValidation('Минимум должен быть ниже цели, а цель — ниже максимума.')
      return
    }
    const saved = await action.run(() => mutate(crop ? `/crops/${crop.id}` : '/crops', crop ? 'PATCH' : 'POST', {
      name, crop_type, ...bounds, growth_days: Number(form.get('growth_days')), yield_kg_m2: Number(form.get('yield_kg_m2')),
    }))
    if (saved) { refresh(); close() }
  }
  return <Dialog title={crop ? `Редактирование · ${crop.name}` : 'Новый сорт'} close={close}>
    <form className="stack" onSubmit={(event) => void submit(event)}>
      <div className="form-grid">
        <Field label="Название сорта"><input name="name" defaultValue={crop?.name} required maxLength={100} /></Field>
        <Field label="Тип культуры"><input name="crop_type" autoComplete="off" list="available-crop-types" defaultValue={crop?.crop_type ?? (selectedType || other)} required maxLength={100} /></Field>
        <datalist id="available-crop-types">{types.map((type) => <option key={type} value={type} />)}</datalist>
        <Field label="Дней до готовности"><input name="growth_days" required type="number" min={1} step={1} defaultValue={crop?.growth_days} /></Field>
        <Field label="Урожайность, кг/м²"><input name="yield_kg_m2" required type="number" min={0.0001} step={0.0001} defaultValue={crop?.yield_kg_m2} /></Field>
      </div>
      <fieldset className="crop-thresholds">
        <legend>Пороги в симуляции</legend>
        <div className="form-grid">{cropFields.map(({ key, label, ...bounds }) =>
          <Field key={key} label={label}><input name={key} type="number" step={0.0001} {...bounds} defaultValue={crop?.[key]} required /></Field>)}</div>
      </fieldset>
      {crop && <small>Новые параметры применяются при следующей посадке этого сорта.</small>}
      <Notice message={validation ?? action.error} />
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Отмена</button>
        <button className="button primary" disabled={action.pending}>Сохранить</button></div>
    </form>
  </Dialog>
}
