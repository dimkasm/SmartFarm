import { ArrowDownRight, ArrowUpRight, ChevronRight, LayoutGrid, ListFilter, Pencil, Plus, Search, Sprout, Trash2, Warehouse } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Crop, Farm, Items, WorkspaceDashboard, Zone } from '../api/types'
import { Badge, Dialog, Empty, Field, Link, Loading, Notice, PageTitle, Pagination, Panel, TextLink } from '../components/ui'
import { GreenhousePlan } from '../components/GreenhousePlan'
import { linkToFarm } from '../workspaceRoutes'
import { houseIndex, plantingTiming, searchMatches } from '../farmModel'
import type { HouseEntry } from '../farmModel'
import { date, number } from '../format'
import { catalogReturn, changeSearch, linkFromCatalog, navigate, scopedHref } from '../navigation'

type Edit = { kind: 'zone'; zone?: Zone; greenhouseId?: number } | { kind: 'crop'; crop?: Crop }
type Removal = { path: string; name: string }
type Result = { entry: HouseEntry; item?: HouseEntry['zones'][number] }
const perPage = 12

export function FarmPage({ farms, allFarms, demo, houseId, dashboard, dashboardError, loading, search, refresh }: {
  farms: Farm[]; allFarms: boolean; demo: boolean; houseId?: number; dashboard?: WorkspaceDashboard; dashboardError?: string;
  loading: boolean; search: URLSearchParams; refresh: () => void
}) {
  const cropList = useResource<Items<Crop>>(allFarms ? null : '/crops')
  const [edit, setEdit] = useState<Edit>()
  const [removal, setRemoval] = useState<Removal>()
  const searchInput = useRef<HTMLInputElement>(null)
  const tab = search.get('tab') === 'crops' && !houseId && !allFarms ? 'crops' : 'catalog'
  const query = search.get('q') ?? ''
  const houseFilter = search.get('house') ?? ''
  const cropFilter = search.get('crop') ?? ''
  const state = search.get('state') ?? ''
  const mode = search.get('type') ?? ''
  const find = search.get('find') === '1'
  const returnSearch = houseId ? new URLSearchParams(catalogReturn(search).split('?')[1]) : new URLSearchParams(search)
  if (demo && !returnSearch.has('farm')) returnSearch.set('farm', allFarms ? 'all' : String(farms[0]?.id ?? 'all'))

  useEffect(() => {
    if (find) {
      searchInput.current?.focus()
      changeSearch({ find: '' }, true)
    }
  }, [find])

  const index = houseIndex(farms, dashboard?.zones ?? [])
  const selected = index.find(({ house }) => house.id === houseId)
  const siblings = selected ? index.filter((entry) => entry.farm.id === selected.farm.id) : []
  const layer = search.get('layer')
  const activeLayer = layer === 'climate' || layer === 'equipment' ? layer : 'plants'
  const selectedBed = Number(search.get('bed')) || undefined
  const houseHref = (id: number) => linkFromCatalog(`/greenhouses/${id}`, returnSearch)
  const zoneHref = (id: number) => linkFromCatalog(`/zones/${id}`, returnSearch)
  const crops = cropList.data?.items.filter((crop) => searchMatches(query, crop.name)) ?? []
  const cropOptions = new Map<number, string>()
  if (cropList.data) for (const crop of cropList.data.items) cropOptions.set(crop.id, crop.name)
  for (const zone of dashboard?.zones ?? []) if (zone.planting) cropOptions.set(zone.planting.crop_id, zone.planting.crop_name)

  function setFilter(updates: Record<string, string>) {
    changeSearch({ ...updates, page: '' }, true)
  }
  function refreshAll() { cropList.refresh(); refresh() }
  const filters = [
    { label: 'Все результаты', value: '' }, { label: 'Теплицы', value: 'houses' }, { label: 'Зоны', value: 'zones' },
  ]
  function buildResults(entry: HouseEntry): Result[] {
    const { house, farm, zones } = entry
    if (houseFilter && String(house.id) !== houseFilter) return []
    const houseMatch = searchMatches(query, farm.name, house.name)
    const matchingZones = zones.filter(({ zone, live }) => searchMatches(query, farm.name, house.name, zone.name, live?.planting?.crop_name ?? '')
      && (!cropFilter || String(live?.planting?.crop_id) === cropFilter)
      && (state !== 'alerts' || !!live?.active_alert_count)
      && (state !== 'free' || zone.active_planting_id === null)
      && (state !== 'planted' || zone.active_planting_id !== null))
    const result: Result[] = []
    if (mode !== 'zones' && (houseMatch || (mode === 'houses' && matchingZones.length > 0))
      && (!(state || cropFilter) || matchingZones.length > 0)) result.push({ entry })
    if (mode !== 'houses') result.push(...matchingZones.map((item) => ({ entry, item })))
    return result
  }

  const results = houseId ? selected?.zones.map((item) => ({ entry: selected, item })) ?? [] : index.flatMap(buildResults)
  const wantedPage = Number(search.get('page')) || 1
  const page = Math.max(1, Math.min(Math.floor(wantedPage), Math.ceil(results.length / perPage)))
  const offset = (page - 1) * perPage
  const visible = results.slice(offset, offset + perPage)

  function renderRows(items: Result[]) {
    return <div className="table-scroll" tabIndex={0}><table role="table" className="catalog-table" aria-label="Теплицы и зоны">
      <thead role="rowgroup"><tr role="row"><th role="columnheader">Объект</th><th role="columnheader">Посадка</th><th role="columnheader">Срок выращивания</th><th role="columnheader">Состояние</th><th role="columnheader"><span className="sr-only">Действия</span></th></tr></thead>
      <tbody role="rowgroup">{items.map(({ entry: { farm, house, zones }, item }) => {
        if (!item) {
          const status = zones.filter(({ live }) => live?.active_alert_count).length
          return <tr role="row" className="house-row" key={`house-${house.id}`}><th role="rowheader" scope="row">
            <Link href={linkToFarm(linkFromCatalog(`/greenhouses/${house.id}`, returnSearch), farm.id, demo)} className="catalog-link"><Warehouse size={18} /><strong>{house.name}</strong><ArrowUpRight size={13} /></Link>
            <small>{farm.name} · Теплица</small>
          </th><td role="cell">{zones.filter(({ zone }) => zone.active_planting_id !== null).length} из {zones.length} зон занято</td>
          <td role="cell">{number(zones.reduce((total, { zone }) => total + zone.area_m2, 0))} м² зон</td>
          <td role="cell">{status ? <Badge tone="warn">Зон с событиями: {status}</Badge> : <span className="muted">{dashboard && !dashboardError ? 'Событий нет' : 'Нет данных'}</span>}</td><td role="cell" /></tr>
        }
        const { zone, live } = item
        const planting = live?.planting
        const sim = dashboard?.simulation ?? (dashboard && 'farm_simulations' in dashboard ? dashboard.farm_simulations[farm.id] : undefined)
        const timing = planting ? plantingTiming(planting, sim?.simulated_at) : undefined
        return <tr role="row" key={`zone-${zone.id}`}><th role="rowheader" scope="row">
          <Link href={linkToFarm(linkFromCatalog(`/zones/${zone.id}`, returnSearch), farm.id, demo)} className="catalog-link"><ArrowDownRight size={16} /><strong>{zone.name}</strong></Link>
          <small>{houseId ? 'Зона' : `Зона · ${farm.name} / ${house.name}`} · {number(zone.area_m2)} м²</small>
        </th><td role="cell">{planting ? <><strong>{planting.crop_name}</strong><small>{planting.quantity} раст. · План {number(planting.expected_kg)} кг</small></> : zone.active_planting_id !== null ? 'Нет данных о культуре' : <span className="muted">Свободна</span>}</td>
        <td role="cell">{planting ? <div className="crop-timing">
          {timing && <><span>{timing.elapsed} дн. с посадки · {timing.remaining}</span><progress max={100} value={timing.progress} aria-label="Время до планового сбора" /></>}
          <small>План сбора {date(planting.expected_at)}</small>
        </div> : '—'}</td>
        <td role="cell">{live?.active_alert_count ? <Badge tone="warn">Событий: {live.active_alert_count}</Badge>
          : live && !dashboardError ? <span className="muted">Событий нет</span> : <span className="muted">Нет данных</span>}</td>
        <td role="cell">{!allFarms && <div className="row table-actions">
          <button className="icon-button" title="Изменить зону" aria-label={`Изменить ${zone.name}`} onClick={() => setEdit({ kind: 'zone', zone })}><Pencil size={15} /></button>
          <button className="icon-button danger-icon" title="Удалить зону" aria-label={`Удалить ${zone.name}`} onClick={() => setRemoval({ path: `/zones/${zone.id}`, name: zone.name })}><Trash2 size={15} /></button>
        </div>}</td></tr>
      })}
      </tbody>
    </table></div>
  }

  const createZone = <button className="button primary" disabled={!index.length} onClick={() => setEdit({ kind: 'zone', greenhouseId: houseId ?? (Number(houseFilter) || undefined) })}><Plus size={18} />Добавить зону</button>
  const reset = <button className="button compact" onClick={() => setFilter({ q: '', type: '', house: '', crop: '', state: '' })}>Сбросить фильтры</button>

  return <>
    {houseId && <nav className="breadcrumbs" aria-label="Расположение"><Link href={catalogReturn(search)}>Теплицы и зоны</Link><ChevronRight size={15} />{selected && <><Link href={linkToFarm('/farm', selected.farm.id, demo)}>{selected.farm.name}</Link><ChevronRight size={15} /></>}<span>{selected?.house.name ?? 'Теплица'}</span></nav>}
    <PageTitle title={houseId ? selected?.house.name ?? 'Теплица' : 'Теплицы и зоны'}>
      {tab === 'catalog' && !allFarms && (!houseId || selected) && createZone}
      {tab === 'crops' && <button className="button primary" onClick={() => setEdit({ kind: 'crop' })}><Plus size={18} />Добавить культуру</button>}
    </PageTitle>
    {dashboardError && tab === 'catalog' && <Notice message={dashboardError} stale={!!dashboard} retry={refresh} />}
    {!houseId && !allFarms && <div className="catalog-tabs segments" role="group" aria-label="Раздел фермы">
      <button aria-pressed={tab === 'catalog'} onClick={() => setFilter({ tab: '', q: '' })}><LayoutGrid size={16} />Теплицы и зоны</button>
      <button aria-pressed={tab === 'crops'} onClick={() => setFilter({ tab: 'crops', q: '' })}><Sprout size={16} />Культуры</button>
    </div>}
    {tab === 'crops' ? <>
      <Notice message={cropList.error} retry={cropList.refresh} />
      {cropList.loading && <Loading />}
      <Panel title="Культуры" subtitle="Пороги переносятся в посадку при её создании.">
        <div className="filter-bar"><Field label="Поиск культуры"><input type="search" value={query} onChange={(event) => setFilter({ q: event.target.value })} placeholder="Название культуры" /></Field></div>
        {crops.length ? <div className="table-scroll" tabIndex={0}><table><thead><tr><th>Культура</th><th>Влажность, %</th><th>Температура, °C</th><th>Срок, дней</th><th>План, кг/м²</th><th>Действия</th></tr></thead><tbody>
          {crops.map((crop) => <tr key={crop.id}><th scope="row">{crop.name}</th><td>{[crop.moisture_min, crop.moisture_target, crop.moisture_max].map((x) => number(x)).join(' / ')}</td><td>{[crop.temp_min, crop.temp_target, crop.temp_max].map((x) => number(x)).join(' / ')}</td><td>{crop.growth_days}</td><td>{number(crop.yield_kg_m2)}</td><td><div className="row">
            <button className="icon-button" aria-label={`Изменить ${crop.name}`} onClick={() => setEdit({ kind: 'crop', crop })}><Pencil size={16} /></button>
            <button className="icon-button danger-icon" aria-label={`Удалить ${crop.name}`} onClick={() => setRemoval({ path: `/crops/${crop.id}`, name: crop.name })}><Trash2 size={16} /></button>
          </div></td></tr>)}
        </tbody></table></div> : cropList.data && <Empty title={query ? 'Культуры с таким названием не найдены' : 'Культуры ещё не добавлены'} />}
      </Panel>
    </> : houseId ? <>
      {selected && <>
        <div className="house-toolband">
          {siblings.length > 1 && <nav className="greenhouse-switcher" aria-label="Теплицы фермы">
            {siblings.length <= 4 ? siblings.map(({ house }) =>
              <Link key={house.id} href={houseHref(house.id)} aria-current={house.id === houseId ? 'page' : undefined}>
                <Warehouse size={18} />{house.name}
              </Link>) : <Field label="Перейти к теплице"><select aria-label="Перейти к теплице" value={houseId}
                onChange={(event) => navigate(scopedHref(houseHref(Number(event.target.value))))}>
                {siblings.map(({ house }) => <option key={house.id} value={house.id}>{house.name}</option>)}
              </select></Field>}
          </nav>}
          <div className="house-snapshot">
            <div><small>Площадь зон</small><strong>{number(selected.zones.reduce((total, { zone }) => total + zone.area_m2, 0))} м²</strong></div>
            <div><small>Занято зон</small><strong>{selected.zones.filter(({ zone }) => zone.active_planting_id !== null).length} <small>из {selected.zones.length}</small></strong></div>
            <div><small>Активные события в зонах</small><strong>{dashboard && !dashboardError ? selected.zones.reduce((total, { live }) => total + (live?.active_alert_count ?? 0), 0) : '—'}</strong></div>
          </div>
        </div>
        <GreenhousePlan entry={selected} layer={activeLayer} selectedId={selectedBed} simulatedAt={dashboard?.simulation?.simulated_at}
          dataStale={!!dashboardError} zoneHref={zoneHref} onLayer={(next) => changeSearch({ layer: next === 'plants' ? '' : next }, true)}
          onSelect={(id) => changeSearch({ bed: String(id) }, true)} refresh={refreshAll} />
        <Panel title="Зоны теплицы">{results.length ? renderRows(visible) : <Empty title="Зон пока нет" detail="Добавьте зону, чтобы вести посадки и контролировать климат." />}
          <Pagination offset={offset} limit={perPage} total={results.length} onChange={(next) => changeSearch({ page: String(next / perPage + 1) }, true)} />
        </Panel>
      </>}
      {!selected && (loading ? <Loading /> : <Panel><Empty title="Теплица не найдена" /><TextLink href="/farm">Теплицы и зоны</TextLink></Panel>)}
    </> : <Panel className="catalog-panel">
      <div className="catalog-filters">
        <Field label="Поиск теплицы или зоны"><span className="catalog-search"><Search size={18} /><input ref={searchInput} type="search" value={query} onChange={(event) => setFilter({ q: event.target.value })} placeholder="Например, Теплица 02 или Зона A" /></span></Field>
        <Field label="Теплица"><select aria-label="Теплица" value={houseFilter} onChange={(event) => setFilter({ house: event.target.value })}>
          <option value="">Все теплицы</option>{index.map(({ farm, house }) => <option key={house.id} value={house.id}>{allFarms ? `${farm.name} / ${house.name}` : house.name}</option>)}
        </select></Field>
        <Field label="Культура"><select aria-label="Культура" value={cropFilter} onChange={(event) => setFilter({ crop: event.target.value })}>
          <option value="">Все культуры</option>{[...cropOptions].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></Field>
        <Field label="Состояние"><select aria-label="Состояние" value={state} onChange={(event) => setFilter({ state: event.target.value })}>
          <option value="">Любое</option><option value="alerts">С открытыми событиями</option><option value="free">Свободные</option><option value="planted">С посадкой</option>
        </select></Field>
      </div>
      <div className="catalog-options">
        <div className="segments" role="group" aria-label="Тип объекта">
          {filters.map(({ value, label }) => <button key={value} aria-pressed={mode === value} onClick={() => setFilter({ type: value })}>{label}</button>)}
        </div>
        <div className="row"><ListFilter size={16} /><output aria-live="polite">Совпадений: {results.length}</output></div>
      </div>
      {loading ? <Loading /> : results.length ? renderRows(visible) : <div className="catalog-empty"><Empty title="Ничего не найдено" />{reset}</div>}
      <Pagination offset={offset} limit={perPage} total={results.length} onChange={(next) => changeSearch({ page: String(next / perPage + 1) }, true)} />
    </Panel>}
    {edit && <EditDialog edit={edit} greenhouses={farms.flatMap((farm) => farm.greenhouses)} close={() => setEdit(undefined)} refresh={refreshAll} />}
    {removal && <DeleteDialog removal={removal} close={() => setRemoval(undefined)} refresh={refreshAll} />}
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
  const current = edit.kind === 'zone' ? edit.zone : edit.crop
  const path = edit.kind === 'zone' ? '/zones' : '/crops'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
    setValidation(undefined)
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
    const success = await action.run(() => mutate(current ? `${path}/${current.id}` : path, current ? 'PATCH' : 'POST', { name, ...fields }))
    if (success) { refresh(); close() }
  }

  return <Dialog title={current ? `Редактирование · ${current.name}` : edit.kind === 'zone' ? 'Новая зона' : 'Новая культура'} close={close}>
    <form className="stack" onSubmit={(event) => void submit(event)}>
      <Field label="Название"><input name="name" defaultValue={current?.name} required maxLength={100} /></Field>
      {edit.kind === 'zone' ? <div className="form-grid">
        {!edit.zone && <Field label="Теплица"><select aria-label="Теплица" name="greenhouse_id" defaultValue={edit.greenhouseId} required>{greenhouses.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>}
        <Field label="Площадь, м²"><input name="area_m2" type="number" min="0.0001" step="any" defaultValue={edit.zone?.area_m2} required /></Field>
      </div> : <div className="form-grid">{cropFields.map(({ key, label, step, ...bounds }) =>
        <Field key={key} label={label}><input name={key} type="number" step={step} {...bounds} defaultValue={edit.crop?.[key]} required /></Field>)}</div>}
      <Notice message={validation ?? action.error} />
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
