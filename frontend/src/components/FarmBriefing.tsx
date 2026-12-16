import { ArrowUpRight, ChevronDown, ClipboardList, RotateCw } from 'lucide-react'
import { useId, useState } from 'react'
import { useResource } from '../api/hooks'
import type { BriefingFact, BriefingTarget, BriefingWarning, Farm, FarmBriefingData } from '../api/types'
import { number, timestamp } from '../format'
import { linkToFarm } from '../workspaceRoutes'
import { Badge, Link, Loading, Notice, Panel } from './ui'
import './farm-briefing.css'

function targetLink(target: BriefingTarget) {
  const { farm_id } = target
  if (target.kind === 'resources') return linkToFarm('/resources', farm_id)
  if (target.kind === 'alerts') return linkToFarm(`/alerts?event=${target.event_id}&zone=${target.zone_id ?? 'farm'}`, farm_id)
  const zone = `/zones/${target.zone_id}`
  if (target.reading_id) return linkToFarm(`${zone}?reading=${target.reading_id}`, farm_id)
  if (target.run_id) return linkToFarm(`${zone}?irrigation=${target.run_id}`, farm_id)
  return linkToFarm(zone, farm_id)
}

const targetLabels = { zone: 'Открыть зону', alerts: 'Открыть событие', resources: 'Открыть ресурсы' }

function FactValue({ fact }: { fact: BriefingFact }) {
  return <>
    {fact.value != null && <span>{number(Number(fact.value), 4)} {fact.unit}</span>}
    {fact.threshold != null && <span>Порог {number(Number(fact.threshold), 4)} {fact.unit}</span>}
    {fact.status && <span>{fact.status}</span>}
    {fact.at && <time dateTime={fact.at}>{timestamp(fact.at)}</time>}
  </>
}

function WarningRow({ item }: { item: BriefingWarning }) {
  const primary = item.facts.find((fact) => fact.kind === 'moisture' || fact.kind === 'water')
    ?? item.facts.find((fact) => fact.at) ?? item.facts[0]
  return <li className="briefing-item">
    <article>
      <div className="briefing-item-top">
        <div>
          <Badge tone={item.priority === 'high' ? 'bad' : 'warn'}>{item.priority === 'high' ? 'Высокий приоритет' : 'Средний приоритет'}</Badge>
          <h3>{item.title}</h3>
          <p>{item.explanation}</p>
        </div>
        <Link className="button" href={targetLink(item.target)}>{targetLabels[item.target.kind]}<ArrowUpRight size={15} aria-hidden="true" /></Link>
      </div>
      {primary && <p className="briefing-fact-line"><FactValue fact={primary} /></p>}
      <details className="briefing-disclosure">
        <summary>Почему?<ChevronDown size={16} aria-hidden="true" /></summary>
        <p>{item.rule}</p>
        <ul className="briefing-facts">
          {item.facts.map((fact, index) => <li key={`${fact.kind}:${index}`}>
            <Link className="inline-link" href={targetLink(fact.target)}>{fact.label}</Link>
            <div className="briefing-fact-line"><FactValue fact={fact} /></div>
          </li>)}
        </ul>
      </details>
    </article>
  </li>
}

function BriefingResults({ farm, resource }: { farm: Farm; resource: ReturnType<typeof useResource<FarmBriefingData>> }) {
  const { data, error, loading, reload } = resource
  const briefing = data?.farm_id === farm.id ? data : undefined
  return <Panel title={farm.name} className="farm-briefing-panel"
    action={briefing && <button className="button" type="button" onClick={reload}><RotateCw size={15} aria-hidden="true" />Обновить</button>}>
    {loading && <Loading label="Формируем сводку…" />}
    <Notice message={error ?? (data && !briefing ? 'Сервер вернул сводку другой фермы.' : undefined)} retry={reload} />
    {briefing && <>
      <div className="briefing-meta" role="status">
        <span>Сформировано <time dateTime={briefing.generated_at}>{timestamp(briefing.generated_at)}</time></span>
        {briefing.data_as_of && <span>{briefing.time_mode === 'simulation' ? 'Модельное время' : 'Данные на'} <time dateTime={briefing.data_as_of}>{timestamp(briefing.data_as_of)}</time></span>}
        {briefing.time_mode === 'historical' && <Badge>Исторический режим</Badge>}
        {briefing.completeness === 'partial' && <Badge tone="warn">Данные неполные</Badge>}
        {briefing.completeness === 'none' && <Badge>Данных нет</Badge>}
      </div>
      {briefing.items.length ? <ol className="briefing-items">
        {briefing.items.map((item) => <WarningRow key={item.id} item={item} />)}
      </ol> : <p className="briefing-quiet">{briefing.completeness === 'none' || briefing.time_mode === 'historical'
        ? 'Недостаточно данных для оценки текущего состояния.' : 'По доступным данным предупреждений нет.'}</p>}
      {briefing.unavailable.length > 0 && <details className="briefing-disclosure">
        <summary>Недоступные проверки ({briefing.unavailable.length})<ChevronDown size={16} aria-hidden="true" /></summary>
        <ul className="briefing-unavailable">{briefing.unavailable.map((note, index) => <li key={index}>{note}</li>)}</ul>
      </details>}
      {(briefing.water || briefing.zones.length > 0) && <div className="briefing-reference">
        {briefing.water && <p className="briefing-fact-line">
          <Link className="inline-link" href={targetLink(briefing.water.target)}>{briefing.water.label}</Link>
          <strong>{number(Number(briefing.water.value), 4)} л</strong>
        </p>}
        {briefing.zones.length > 0 && <details className="briefing-disclosure">
          <summary>Последний полив по зонам<ChevronDown size={16} aria-hidden="true" /></summary>
          <dl className="briefing-facts">{briefing.zones.map(({ name, zone_id, last_irrigation }) => <div key={zone_id}>
            <dt>{name}</dt><dd>{last_irrigation
              ? <Link className="inline-link" href={targetLink(last_irrigation.target)}>{timestamp(last_irrigation.at ?? null)}</Link>
              : 'Нет записи о поливе'}</dd>
          </div>)}</dl>
        </details>}
      </div>}
    </>}
  </Panel>
}

export function FarmBriefing({ farm, farms = [] }: { farm?: Farm; farms?: Farm[] }) {
  const [open, setOpen] = useState(false)
  const contentId = useId()
  const resource = useResource<FarmBriefingData>(open && farm ? `/farms/${farm.id}/briefing` : null)
  return <section className="farm-briefing" aria-label="Сводка по ферме">
    <button className="button" type="button" onClick={() => {
      if (!open) resource.reload()
      setOpen(!open)
    }} aria-expanded={open} aria-controls={contentId}>
      <ClipboardList size={17} aria-hidden="true" />Сводка по ферме<ChevronDown size={16} aria-hidden="true" />
    </button>
    <div id={contentId} hidden={!open}>
      {open && (farm
        ? <BriefingResults farm={farm} resource={resource} />
        : <Panel title="Выберите ферму для сводки">
          {farms.length ? <div className="row">{farms.map((item) =>
            <Link key={item.id} className="button" href={linkToFarm('/', item.id)}>{item.name}</Link>)}</div>
            : <Link className="button" href="/farms">Открыть список ферм</Link>}
        </Panel>)}
    </div>
  </section>
}
