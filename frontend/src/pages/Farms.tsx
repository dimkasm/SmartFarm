import { ArrowUpRight, MapPinned, Pencil, Plus, Search, Warehouse } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { mutate } from '../api/client'
import { useAction } from '../api/hooks'
import type { Farm, WorkspaceDashboard } from '../api/types'
import { GreenhousePreview } from '../components/GreenhousePlan'
import { FarmBriefing } from '../components/FarmBriefing'
import { Badge, Dialog, Empty, Field, Link, Loading, Notice, PageTitle, Panel } from '../components/ui'
import { houseIndex, searchMatches } from '../farmModel'
import { number } from '../format'
import { linkToFarm, sections } from '../workspaceRoutes'

export function FarmsPage({ farms, farmId, scope, loading, dashboard, saved }: {
  farms: Farm[]; farmId?: string; scope: string; loading: boolean
  dashboard?: WorkspaceDashboard; saved: (farm: Farm) => void
}) {
  const [editor, setEditor] = useState<{ farm?: Farm }>()
  const [query, setQuery] = useState('')
  const [hasHouses, setHasHouses] = useState('')
  const farm = farms.find((item) => String(item.id) === farmId)
  const visible = farms.filter((item) => searchMatches(query, item.name, ...item.greenhouses.map((house) => house.name))
    && (!hasHouses || (item.greenhouses.length > 0) === (hasHouses === 'yes')))

  if (loading) return <Loading label="Загрузка ферм…" />

  return <>
    {farmId ? (farm ? <FarmDetails farm={farm} dashboard={dashboard} edit={() => setEditor({ farm })} /> :
      <><PageTitle title="Ферма не найдена" /><Link className="button" href="/farms?farm=all">К списку ферм</Link></>) : <>
      <PageTitle title="Фермы">
        <button className="button primary" onClick={() => setEditor({})}><Plus size={18} />Добавить ферму</button>
      </PageTitle>
      <div className="farm-directory-tools">
        <Field label="Поиск по ферме или теплице"><span className="catalog-search"><Search size={17} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </span></Field>
        <Field label="Теплицы"><select value={hasHouses} onChange={(event) => setHasHouses(event.target.value)}>
          <option value="">Любое состояние</option><option value="yes">С теплицами</option><option value="no">Без теплиц</option>
        </select></Field>
        <output aria-live="polite">Показано {visible.length} из {farms.length}</output>
      </div>
      {visible.length ? <ul className="farm-directory">{visible.map((item) => {
        const href = linkToFarm(`/farms/${item.id}`, item.id)
        const houseNames = item.greenhouses.slice(0, 3).map((house) => house.name)
        const remaining = item.greenhouses.length - houseNames.length
        return <li key={item.id} className="farm-directory-card" data-current={scope === String(item.id)}>
          <div className="farm-card-title">
            <span className="workspace-icon"><MapPinned size={20} aria-hidden="true" /></span>
            <div><h2><Link href={href}>{item.name}</Link></h2>{scope === String(item.id) && <small>Выбрана</small>}</div>
          </div>
          <FarmStats farm={item} />
          <p className="farm-card-houses">{houseNames.length ? houseNames.join(' · ') : 'Теплиц пока нет'}{remaining > 0 && ` · ещё ${remaining}`}</p>
          <div className="farm-list-actions">
            <Link href={href} className="button compact" aria-label={`Открыть ${item.name}`}>Открыть <ArrowUpRight size={15} aria-hidden="true" /></Link>
            <button type="button" className="button plain compact" aria-label={`Переименовать ${item.name}`} onClick={() => setEditor({ farm: item })}>
              <Pencil size={15} aria-hidden="true" />Переименовать
            </button>
          </div>
        </li>
      })}</ul> : <Panel><Empty title={farms.length ? 'Фермы не найдены' : 'Ферм пока нет'} />
        {!!farms.length && <button className="button compact" onClick={() => { setQuery(''); setHasHouses('') }}>Сбросить фильтры</button>}
      </Panel>}
    </>}
    {editor && <FarmEditor farm={editor.farm} close={() => setEditor(undefined)} saved={(updated) => {
      saved(updated)
      setEditor(undefined)
    }} />}
  </>
}

function FarmStats({ farm }: { farm: Farm }) {
  const allZones = farm.greenhouses.flatMap((house) => house.zones)
  const planted = allZones.filter((zone) => zone.active_planting_id !== null).length
  const zoneArea = allZones.reduce((sum, zone) => sum + Number(zone.area_m2), 0)
  return <dl className="farm-stats">
    <div><dt>Теплицы</dt><dd>{number(farm.greenhouses.length)}</dd></div>
    <div><dt>Зоны с посадками</dt><dd>{number(planted)} <span>из {number(allZones.length)}</span></dd></div>
    <div><dt>Площадь зон</dt><dd>{number(zoneArea, 4)} <span>м²</span></dd></div>
  </dl>
}

function FarmDetails({ farm, dashboard, edit }: { farm: Farm; dashboard?: WorkspaceDashboard; edit: () => void }) {
  const houses = houseIndex([farm], dashboard?.zones ?? [])
  const actions = sections.filter(({ path }) => path !== '/farms' && path !== '/farm')
  return <>
    <nav className="breadcrumbs" aria-label="Расположение"><Link href="/farms">Фермы</Link><span aria-hidden="true">/</span><span>{farm.name}</span></nav>
    <PageTitle title={farm.name}>
      <Link href={linkToFarm('/farm', farm.id)} className="button primary"><Warehouse size={17} aria-hidden="true" />Каталог теплиц</Link>
      <button className="button" type="button" onClick={edit}><Pencil size={16} aria-hidden="true" />Переименовать</button>
    </PageTitle>
    <FarmBriefing key={farm.id} farm={farm} />
    <Panel className="farm-detail-summary">
      <FarmStats farm={farm} />
      <nav className="farm-detail-links" aria-label="Разделы фермы">
        {actions.map(({ path, Icon, label }) => <Link className="button compact" href={linkToFarm(path, farm.id)} key={path}>
          <Icon size={16} aria-hidden="true" />{label}
          {path === '/alerts' && !!dashboard?.active_alert_count && <Badge tone="warn">{dashboard.active_alert_count}</Badge>}
        </Link>)}
      </nav>
    </Panel>
    <section className="farm-detail-houses" aria-labelledby="farm-houses-title">
      <h2 id="farm-houses-title">Теплицы фермы</h2>
      {houses.length ? <div className="house-map" data-featured={houses.length <= 4}>
        {houses.map(({ house, zones }) => {
          const crops = [...new Set(zones.flatMap(({ live }) => live?.planting?.crop_name ?? []))]
          const planted = zones.filter(({ zone }) => zone.active_planting_id !== null).length
          return <Link key={house.id} href={linkToFarm(`/greenhouses/${house.id}`, farm.id)} className="house-tile">
            <GreenhousePreview zones={zones} />
            <div className="house-tile-body">
              <strong>{house.name}<ArrowUpRight size={17} aria-hidden="true" /></strong>
              <small>{planted} из {zones.length} зон с посадками{house.area_m2 != null && ` · ${number(house.area_m2, 4)} м²`}</small>
              {crops.length > 0 && <small>{crops.join(', ')}</small>}
            </div>
          </Link>
        })}
      </div> : <Panel><Empty title="Теплиц пока нет" detail="В каталоге теплиц можно добавить теплицу и разбить её на зоны." /></Panel>}
    </section>
  </>
}

function FarmEditor({ farm, close, saved }: { farm?: Farm; close: () => void; saved: (farm: Farm) => void }) {
  const action = useAction()
  const [name, setName] = useState(farm?.name ?? '')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) return
    await action.run(async () => {
      const result = await mutate<Farm>(farm ? `/farms/${farm.id}` : '/farms', farm ? 'PATCH' : 'POST', { name: name.trim() })
      saved(result)
    })
  }

  return <Dialog title={farm ? 'Переименовать ферму' : 'Новая ферма'} close={() => { if (!action.pending) close() }}>
    <form className="stack" onSubmit={(event) => void submit(event)}>
      <Field label="Название фермы"><input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required /></Field>
      <Notice message={action.error} />
      <div className="row dialog-actions">
        <button type="button" className="button" onClick={close} disabled={action.pending}>Отмена</button>
        <button className="button primary" disabled={!name.trim() || action.pending}>{farm ? 'Сохранить' : 'Создать ферму'}</button>
      </div>
    </form>
  </Dialog>
}
