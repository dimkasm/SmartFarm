import { ArrowUpRight, ChevronDown, Copy, MessageSquare, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { request } from '../api/client'
import { useResource } from '../api/hooks'
import type { BriefingFact, BriefingWarning, Farm, FarmBriefingData } from '../api/types'
import { number, timestamp } from '../format'
import { linkToFact, linkToFarm } from '../workspaceRoutes'
import { Badge, Link, Loading, Notice, PageTitle, Panel } from './ui'
import './farm-briefing.css'

const targetLabels = { zone: 'Открыть зону', alerts: 'Открыть событие', resources: 'Открыть ресурсы', dashboard: 'Открыть обзор' }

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
        <Link className="button" href={linkToFact(item.target)}>{targetLabels[item.target.kind]}<ArrowUpRight size={15} aria-hidden="true" /></Link>
      </div>
      {primary && <p className="briefing-fact-line"><FactValue fact={primary} /></p>}
      <details className="briefing-disclosure">
        <summary>Почему?<ChevronDown size={16} aria-hidden="true" /></summary>
        <p>{item.rule}</p>
        <ul className="briefing-facts">
          {item.facts.map((fact, index) => <li key={`${fact.kind}:${index}`}>
            <Link className="inline-link" href={linkToFact(fact.target)}>{fact.label}</Link>
            <div className="briefing-fact-line"><FactValue fact={fact} /></div>
          </li>)}
        </ul>
      </details>
    </article>
  </li>
}

async function fetchBriefing(path: string, init?: RequestInit) {
  // Let a discarded development render abort before calling the model.
  await Promise.resolve()
  return request<FarmBriefingData>(path, init)
}

function FarmBriefing({ farm }: { farm: Farm }) {
  const resource = useResource<FarmBriefingData>(`/farms/${farm.id}/briefing`, undefined, fetchBriefing)
  const { data, error, loading, reload } = resource
  const [priority, setPriority] = useState<'all' | BriefingWarning['priority']>('all')
  const briefing = data?.farm_id === farm.id ? data : undefined
  const visible = briefing?.items.filter((item) => priority === 'all' || item.priority === priority) ?? []
  const showTelegram = briefing !== undefined && briefing.telegram_bot_enabled !== false
  return <section className={showTelegram ? 'briefing-layout' : 'briefing-layout briefing-layout-wide'} aria-label="Результат сводки">
    <Panel title="Что проверить" className="farm-briefing-panel"
      action={briefing && <button className="button" type="button" onClick={reload}><RotateCw size={15} aria-hidden="true" />Обновить</button>}>
      {loading && <Loading label="Формируем сводку…" />}
      <Notice message={error ?? (data && !briefing ? 'Сервер вернул сводку другой фермы.' : undefined)} retry={reload} />
      {briefing && <>
        <div className="briefing-meta" role="status">
          <span>Сформировано <time dateTime={briefing.generated_at}>{timestamp(briefing.generated_at)}</time></span>
          {briefing.data_as_of && <span>{briefing.time_mode === 'simulation' ? 'Модельное время' : 'Данные на'} <time dateTime={briefing.data_as_of}>{timestamp(briefing.data_as_of)}</time></span>}
          {briefing.explanation_source === 'model' && <Badge>Разбор ИИ</Badge>}
          {briefing.time_mode === 'historical' && <Badge>Исторический режим</Badge>}
          {briefing.completeness === 'partial' && <Badge tone="warn">Данные неполные</Badge>}
          {briefing.completeness === 'none' && <Badge>Данных нет</Badge>}
        </div>
        {briefing.items.length > 0 && <div className="segments briefing-filters" role="group" aria-label="Приоритет в сводке">
          {([['all', 'Все'], ['high', 'Высокий'], ['medium', 'Средний']] as const).map(([key, label]) =>
            <button key={key} type="button" aria-pressed={priority === key} onClick={() => setPriority(key)}>
              {label} <small>{key === 'all' ? briefing.items.length : briefing.items.filter((item) => item.priority === key).length}</small>
            </button>)}
        </div>}
        {visible.length ? <ol className="briefing-items">
          {visible.map((item) => <WarningRow key={item.id} item={item} />)}
        </ol> : <p className="briefing-quiet">{briefing.items.length ? 'В этой сводке нет предупреждений выбранного приоритета.'
          : briefing.completeness === 'none' || briefing.time_mode === 'historical'
            ? 'Недостаточно данных для оценки текущего состояния.' : 'По доступным данным предупреждений нет.'}</p>}
        {briefing.unavailable.length > 0 && <details className="briefing-disclosure">
          <summary>Недоступные проверки ({briefing.unavailable.length})<ChevronDown size={16} aria-hidden="true" /></summary>
          <ul className="briefing-unavailable">{briefing.unavailable.map((note, index) => <li key={index}>{note}</li>)}</ul>
        </details>}
        {(briefing.water || briefing.zones.length > 0) && <div className="briefing-reference">
          {briefing.water && <p className="briefing-fact-line">
            <Link className="inline-link" href={linkToFact(briefing.water.target)}>{briefing.water.label}</Link>
            <strong>{number(Number(briefing.water.value), 4)} л</strong>
          </p>}
          {briefing.zones.length > 0 && <details className="briefing-disclosure">
            <summary>Последний полив по зонам<ChevronDown size={16} aria-hidden="true" /></summary>
            <dl className="briefing-facts">{briefing.zones.map(({ name, zone_id, last_irrigation }) => <div key={zone_id}>
              <dt>{name}</dt><dd>{last_irrigation
                ? <Link className="inline-link" href={linkToFact(last_irrigation.target)}>{timestamp(last_irrigation.at ?? null)}</Link>
                : 'Нет записи о поливе'}</dd>
            </div>)}</dl>
          </details>}
        </div>}
      </>}
    </Panel>
    {showTelegram && <TelegramCommands farmId={farm.id} username={briefing?.telegram_bot_username} />}
  </section>
}

function TelegramCommands({ farmId, username }: { farmId: number; username?: string | null }) {
  const [copied, setCopied] = useState<string>()
  async function copy(command: string) {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(command)
    } catch {
      setCopied('')
    }
  }
  return <Panel title="Telegram" className="briefing-telegram"
    action={username && <a className="icon-button" href={`https://t.me/${username}`} target="_blank" rel="noopener noreferrer"
      aria-label="Открыть бота в Telegram" title="Открыть бота в Telegram"><ArrowUpRight size={18} aria-hidden="true" /></a>}>
    <dl>
      {([[`/briefing ${farmId}`, 'Запросить сводку'], [`/subscribe ${farmId}`, 'Получать важные события']] as const).map(([command, label]) =>
        <div key={command}><dt>{label}</dt><dd>
          <code>{command}</code>
          <button className="icon-button" type="button" aria-label={`Скопировать ${command}`} onClick={() => void copy(command)}>
            <Copy size={16} aria-hidden="true" />
          </button>
        </dd></div>)}
    </dl>
    <small role="status">{copied === '' ? 'Выделите команду и скопируйте вручную.'
      : copied ? 'Команда скопирована.' : 'Отправьте команду в личном чате с ботом SmartFarm.'}</small>
  </Panel>
}

export function FarmBriefingPage({ farm, farms, showAssistant }: { farm?: Farm; farms: Farm[]; showAssistant: boolean }) {
  return <>
    <PageTitle title="Сводка по ферме" description={farm?.name}>
      {farm && showAssistant && <Link className="button" href={linkToFarm('/assistant', farm.id)}><MessageSquare size={17} aria-hidden="true" />Спросить дежурного</Link>}
    </PageTitle>
    {farm ? <FarmBriefing key={farm.id} farm={farm} /> : <Panel title="Выберите ферму для сводки">
      {farms.length ? <div className="row">{farms.map((item) =>
        <Link key={item.id} className="button" href={linkToFarm('/briefing', item.id)}>{item.name}</Link>)}</div>
        : <Link className="button" href="/farms">Открыть список ферм</Link>}
    </Panel>}
  </>
}
