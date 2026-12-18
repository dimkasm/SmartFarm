import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { mutate } from '../api/client'
import { useAction } from '../api/hooks'
import type { Greenhouse, GreenhouseLayout, Zone } from '../api/types'
import { number } from '../format'
import { Dialog, Field, Notice } from './ui'

type DraftZone = { key: number; id?: number; hasHistory?: boolean; planted?: boolean; name: string; area: string }
const areaScale = 10_000
const maxArea = 9_999_999_999.9999
const maxZones = 100

function toDraft(zone: Zone): DraftZone {
  return { key: zone.id, id: zone.id, hasHistory: zone.has_history, planted: zone.active_planting_id !== null, name: zone.name, area: String(zone.area_m2) }
}

export function GreenhouseEditor({ house, close, onSaved }: {
  house?: Greenhouse; close: () => void; onSaved: (house: Greenhouse) => void
}) {
  const action = useAction()
  const [name, setName] = useState(house?.name ?? '')
  const [area, setArea] = useState(() => {
    const total = house?.area_m2 ?? house?.zones.reduce((sum, zone) => sum + Number(zone.area_m2), 0)
    return total ? String(Math.round(total * areaScale) / areaScale) : ''
  })
  const [zones, setZones] = useState<DraftZone[]>(() => house?.zones.map(toDraft) ?? [])
  const [zoneCount, setZoneCount] = useState(String(house?.zones.length || 4))
  const [nextKey, setNextKey] = useState(-1)
  const [selected, setSelected] = useState<number>()
  const [error, setError] = useState<string>()
  const areaUnits = Math.round(Number(area) * areaScale)
  const plannedUnits = zones.reduce((sum, zone) => sum + Math.round(Number(zone.area) * areaScale), 0)
  const remaining = (areaUnits - plannedUnits) / areaScale
  const selectedKey = selected ?? zones[0]?.key

  function replace(next: DraftZone[]) {
    setZones(next)
    setError(undefined)
    action.clear()
  }

  function draftName(numberFrom: number, reserved: Set<string>) {
    let count = numberFrom
    while (reserved.has(`Зона ${count}`)) count++
    const result = `Зона ${count}`
    reserved.add(result)
    return result
  }

  function addZone() {
    const name = draftName(zones.length + 1, new Set(zones.map((zone) => zone.name.trim())))
    replace([...zones, { key: nextKey, name, area: remaining > 0 ? String(remaining) : '' }])
    setSelected(nextKey)
    setZoneCount(String(zones.length + 1))
    setNextKey(nextKey - 1)
  }

  function splitEvenly() {
    const count = Number(zoneCount)
    const savedCount = zones.filter(({ id }) => id !== undefined).length
    if (!Number.isInteger(count) || count < 1 || count > maxZones || count < savedCount || !Number.isSafeInteger(areaUnits) || areaUnits < count) {
      setError(count < savedCount ? 'Сначала уберите лишние зоны без истории из списка.' : 'Укажите площадь и число зон от 1 до 100.')
      return
    }
    const kept = zones.filter((zone) => zone.id !== undefined).concat(zones.filter((zone) => zone.id === undefined)).slice(0, count)
    const names = new Set(kept.map((zone) => zone.name.trim()))
    const units = Math.floor(areaUnits / count)
    const extra = areaUnits % count
    replace(Array.from({ length: count }, (_, index) => ({
      ...(kept[index] ?? { key: nextKey - index + kept.length, name: draftName(index + 1, names) }),
      area: String((units + Number(index < extra)) / areaScale),
    })))
    setNextKey(nextKey - (count - kept.length))
  }

  function editZone(key: number, fields: Partial<DraftZone>) {
    replace(zones.map((zone) => zone.key === key ? { ...zone, ...fields } : zone))
    setSelected(key)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const rows = zones.map((zone) => ({ id: zone.id, name: zone.name.trim(), area_m2: Number(zone.area) }))
    if (!name.trim() || rows.some((zone) => !zone.name)) {
      setError('Введите название теплицы и каждой зоны.')
      return
    }
    if (new Set(rows.map((zone) => zone.name)).size !== rows.length) {
      setError('Названия зон в теплице должны различаться.')
      return
    }
    if (remaining < 0) {
      setError('Уменьшите зоны или увеличьте площадь теплицы.')
      return
    }
    setError(undefined)
    const layout: GreenhouseLayout = { name: name.trim(), area_m2: Number(area), zones: rows,
      ...(house && { layout_version: house.layout_version ?? 0 }) }
    await action.run(async () => {
      const updated = await mutate<Greenhouse>(house ? `/greenhouses/${house.id}` : '/greenhouses', house ? 'PUT' : 'POST', layout)
      onSaved(updated)
    })
  }

  return <Dialog className="greenhouse-editor" title={house ? `План · ${house.name}` : 'Новая теплица'} close={close}>
    <form onSubmit={(event) => void submit(event)} className="stack">
      <div className="form-grid">
        <Field label="Название теплицы"><input value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} /></Field>
        <Field label="Площадь теплицы, м²"><input type="number" value={area} onChange={(event) => { setArea(event.target.value); setError(undefined) }}
          min={0.0001} max={maxArea} step={0.0001} required /></Field>
      </div>
      <div className="layout-editor-body">
        <section className="layout-inputs" aria-label="Состав зон">
          <div className="layout-controls">
            <Field label="Количество зон"><input type="number" step={1} value={zoneCount}
              onChange={(event) => setZoneCount(event.target.value)} /></Field>
            <button type="button" className="button" onClick={splitEvenly}>Разбить поровну</button>
          </div>
          <div className="layout-zone-list">
            {zones.map((zone, index) => <fieldset key={zone.key} className="layout-zone" data-selected={selectedKey === zone.key}>
              <legend>{`Зона ${index + 1}`}</legend>
              <Field label="Название зоны"><input id={`layout-zone-${zone.key}`} value={zone.name} maxLength={100} required onFocus={() => setSelected(zone.key)}
                onChange={(event) => editZone(zone.key, { name: event.target.value })} /></Field>
              <Field label="Площадь зоны, м²"><input type="number" min={0.0001} max={maxArea} step={0.0001} required value={zone.area}
                onFocus={() => setSelected(zone.key)} onChange={(event) => editZone(zone.key, { area: event.target.value })} /></Field>
              <button type="button" className="icon-button danger-icon" aria-label={`Убрать зону ${index + 1}`} disabled={zone.hasHistory}
                title={zone.hasHistory ? 'Зона содержит историю' : 'Убрать из плана'} onClick={() => {
                  replace(zones.filter(({ key }) => key !== zone.key)); setZoneCount(String(Math.max(zones.length - 1, 1))); setSelected(undefined)
                }}><Trash2 size={16} /></button>
            </fieldset>)}
          </div>
          <button type="button" disabled={zones.length >= maxZones} className="button" onClick={addZone}><Plus size={16} />Добавить зону в план</button>
        </section>
        <section className="layout-preview" aria-label="Предпросмотр плана">
          <div className="layout-preview-head"><h3>Вид сверху</h3><span>{name.trim() || 'Теплица'}</span></div>
          <div className="layout-footprint">
            {zones.map((zone, index) => <button key={zone.key} type="button" className="layout-preview-bed" aria-pressed={selectedKey === zone.key}
              data-planted={!!zone.planted}
              onClick={() => document.getElementById(`layout-zone-${zone.key}`)?.focus()}>
              <span>{zone.name.trim() || `Зона ${index + 1}`}</span>
              <span className="bed-rows" aria-hidden="true"><i /><i /><i /></span>
              <small>{number(Number(zone.area), 4)} м²</small>
            </button>)}
            {!zones.length && <span className="muted">Добавьте зоны или разбейте площадь поровну.</span>}
          </div>
          <div className="layout-preview-foot">
            <span>Под зоны <strong>{number(plannedUnits / areaScale, 4)} м²</strong></span>
            <span data-overflow={remaining < 0}>{remaining < 0 ? 'Сверх площади' : 'Резерв'} <strong>{number(Math.abs(remaining), 4)} м²</strong></span>
          </div>
        </section>
      </div>
      {house && <small>При изменении площади действующие посадки сохраняют расчёт урожая на дату посадки.</small>}
      <Notice message={error ?? action.error} />
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Отмена</button>
        <button className="button primary" disabled={action.pending}>{action.pending ? 'Сохраняем…' : 'Сохранить план'}</button>
      </div>
    </form>
  </Dialog>
}
