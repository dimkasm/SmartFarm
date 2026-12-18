import { ArrowRight, ArrowUpRight, Check, ClipboardList, Clock3, Droplets, MessageSquare, SendHorizontal, Sprout, Square } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, endpoint, request } from '../api/client'
import { errorMessage, useResource } from '../api/hooks'
import type { Alert, AssistantAnswer, AssistantDraft, AssistantProposal, AssistantReceipt, BriefingFact, BriefingTarget, Farm, Page, ZoneOverview } from '../api/types'
import { Badge, Field, Link, Notice, PageTitle, Panel } from '../components/ui'
import { alertNames, number, time, timestamp } from '../format'
import { linkToFact, linkToFarm } from '../workspaceRoutes'
import './assistant.css'

const suggested = ['Что проверить в первую очередь?', 'Сколько воды в баке?', 'Какие события требуют внимания?', 'Что с климатом в зонах?']
const zonePrompts = ['Проверь показания и полив этой зоны', 'Есть ли причины для тревоги?', 'Что проверить в первую очередь?']
type Activity = 'ask' | 'prepare' | 'execute'
type Exchange = { question: string; answer: AssistantAnswer }

export function AssistantPage({ farm, farms, showBriefing }: { farm?: Farm; farms: Farm[]; showBriefing: boolean }) {
  if (!farm) return <>
    <PageTitle title="Дежурный по ферме" />
    <Panel title="Выберите рабочую ферму">
      <div className="row">{farms.map((item) => <Link className="button" key={item.id} href={linkToFarm('/assistant', item.id)}>{item.name}<ArrowRight size={16} aria-hidden="true" /></Link>)}</div>
      {!farms.length && <Link className="button" href="/farms">Открыть каталог ферм</Link>}
    </Panel>
  </>
  return <>
    <PageTitle title="Дежурный по ферме" description={farm.name}>
      {showBriefing && <Link className="button" href={linkToFarm('/briefing', farm.id)}><ClipboardList size={17} aria-hidden="true" />Сводка по ферме</Link>}
    </PageTitle>
    <FarmAssistant key={farm.id} farm={farm} />
  </>
}

export function ZoneAssistant({ farm, zone, refresh }: { farm: Farm; zone: ZoneOverview; refresh: () => void }) {
  const [open, setOpen] = useState(false)
  const content = useId()
  return <section className="zone-assistant" aria-label="Дежурный по зоне">
    <div className="zone-assistant-head">
      <div>
        <h2>Дежурный по зоне</h2>
        {!open && <p>Проверьте климат, полив и события этой зоны в диалоге.</p>}
      </div>
      <button className="button" type="button" aria-expanded={open} aria-controls={content} onClick={() => setOpen(!open)}>
        <MessageSquare size={17} aria-hidden="true" />{open ? 'Свернуть' : 'Разобрать зону'}
      </button>
    </div>
    <div id={content} hidden={!open}>
      {open && <FarmAssistant key={zone.id} farm={farm} zone={zone} onComplete={refresh} />}
    </div>
  </section>
}

function FarmAssistant({ farm, zone, onComplete }: { farm: Farm; zone?: ZoneOverview; onComplete?: () => void }) {
  const [avatarHidden, setAvatarHidden] = useState(false)
  const showAvatar = !avatarHidden
  const [history, setHistory] = useState<Exchange[]>([])
  const [question, setQuestion] = useState('')
  const [activity, setActivity] = useState<Activity>()
  const [error, setError] = useState<string>()
  const [proposal, setProposal] = useState<AssistantProposal>()
  const [receipt, setReceipt] = useState<AssistantReceipt>()
  const [alertId, setAlertId] = useState('')
  const [amount, setAmount] = useState('')
  const current = useRef<AbortController | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const confirmation = useRef<HTMLDivElement>(null)
  const questionId = useId()
  const path = `/farms/${farm.id}/assistant`
  const alerts = useResource<Page<Alert>>(zone ? null : endpoint('/alerts', { farm: farm.id, active_only: 'true', limit: 100 }))
  const runningPump = zone?.equipment.some((item) => item.kind === 'PUMP' && item.mode === 'MANUAL' && item.is_on)
  const openAlerts = alerts.data?.items.filter(({ status }) => status === 'OPEN') ?? []
  const selectedAlert = openAlerts.some(({ id }) => String(id) === alertId) ? alertId : ''
  useEffect(() => () => current.current?.abort(), [])
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [history, activity])
  useEffect(() => {
    if (proposal && window.matchMedia('(max-width: 960px)').matches) {
      confirmation.current?.focus({ preventScroll: true })
      confirmation.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [proposal])

  function run<T>(next: Activity, suffix: string, body: object, install: (data: T) => void) {
    if (current.current) return
    const active = new AbortController()
    current.current = active
    setActivity(next)
    setError(undefined)
    void request<T>(path + suffix, { method: 'POST', body: JSON.stringify(body), signal: active.signal })
      .then((response) => { if (!active.signal.aborted) install(response) })
      .catch((failure) => {
        if (active.signal.aborted) return
        if (next === 'execute' && failure instanceof ApiError
          && ['INVALID_PROPOSAL', 'PROPOSAL_STALE'].includes(failure.code)) setProposal(undefined)
        setError(errorMessage(failure))
      })
      .finally(() => {
        if (current.current === active) current.current = null
        if (!active.signal.aborted) setActivity(undefined)
      })
  }

  function validateFarm(target: { farm_id: number }) {
    if (target.farm_id !== farm.id) throw new Error('Сервер вернул данные другой фермы.')
  }

  function validateTarget(target: BriefingTarget) {
    validateFarm(target)
    if (zone && (!('zone_id' in target) || target.zone_id !== zone.id)) throw new Error('Сервер вернул данные другой зоны.')
  }

  function ask(value: string) {
    const text = value.trim()
    if (!text || current.current) return
    setQuestion(text)
    setProposal(undefined)
    const context = history.slice(-3).flatMap(({ question, answer }) => [
      { role: 'user', content: question }, { role: 'assistant', content: answer.message.slice(0, 500) },
    ])
    run<AssistantAnswer>('ask', '', { question: text, history: context, zone_id: zone?.id }, (answer) => {
      validateFarm(answer)
      answer.evidence.forEach(({ target }) => validateTarget(target))
      if (answer.proposal) validateTarget(answer.proposal.target)
      setHistory((previous) => [...previous.slice(-9), { question: text, answer }])
      setProposal(answer.proposal ?? undefined)
      setQuestion('')
    })
  }

  function prepare(draft: AssistantDraft) {
    setProposal(undefined)
    run<AssistantProposal>('prepare', '/prepare', draft, (data) => {
      validateTarget(data.target)
      setProposal(data)
    })
  }

  function execute() {
    if (!proposal) return
    run<AssistantReceipt>('execute', '/execute', { token: proposal.token }, (result) => {
      validateTarget(result.target)
      setProposal(undefined)
      setReceipt(result)
      alerts.refresh()
      onComplete?.()
    })
  }

  function refill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (Number(amount) > 0) prepare({ kind: 'prepare_refill', quantity_l: Number(amount) })
  }

  const source = history.at(-1)?.answer.source
  return <>
    <Notice message={error} />
    <div className="assistant-layout">
      <Panel title={zone ? 'Диагностика зоны' : 'Диалог по ферме'} className="assistant-conversation"
        action={<div className="row assistant-thread-controls">
          <button className="button plain" type="button" aria-pressed={showAvatar}
            onClick={() => setAvatarHidden(!avatarHidden)}>
            <Sprout size={16} aria-hidden="true" />ИИ-аватар
          </button>
          {source && <>
            <Badge>{source === 'model' ? 'Ответ ИИ' : 'Ответ по данным'}</Badge>
            <button type="button" className="button plain" disabled={!!activity} onClick={() => {
              setHistory([]); setQuestion(''); setProposal(undefined); setReceipt(undefined); setError(undefined)
            }}>Новый диалог</button>
          </>}
        </div>}>
        {!history.length && <div className="assistant-prompts" role="group" aria-label="Примеры вопросов">
          {(zone ? zonePrompts : suggested).map((prompt) => <button key={prompt} className="button" disabled={!!activity} onClick={() => ask(prompt)}>{prompt}</button>)}
        </div>}
        <div className="assistant-log" role="log" aria-label="Диалог с дежурным" ref={log}>
          {history.map(({ question: asked, answer }, index) => <article key={index} className="assistant-exchange">
            <p className="assistant-question">{asked}</p>
            <div className="assistant-reply">
              {showAvatar && <AssistantAvatar />}
              <p className="assistant-answer">{answer.message}</p>
            </div>
            {answer.evidence.length > 0 && <ul className="assistant-evidence" aria-label="Источники">
              {answer.evidence.map((fact, i) => <li key={i}><Evidence fact={fact} /></li>)}
            </ul>}
          </article>)}
          {activity === 'ask' && <article className="assistant-exchange">
            <p className="assistant-question">{question}</p>
            <div className="assistant-reply">
              {showAvatar && <AssistantAvatar thinking />}
              <p role="status" className="assistant-loading">Дежурный проверяет данные…</p>
            </div>
          </article>}
        </div>
        <form className="assistant-compose" onSubmit={(event) => { event.preventDefault(); ask(question) }}>
          <label className="sr-only" htmlFor={questionId}>Вопрос дежурному</label>
          <textarea id={questionId} rows={2} placeholder={zone ? 'Спросите про эту зону' : 'Задайте вопрос или попросите подготовить действие'}
            value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={500} required disabled={!!activity}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                ask(question)
              }
            }} />
          <button type="submit" className="button primary" disabled={!!activity || !question.trim()}><SendHorizontal size={17} aria-hidden="true" />Отправить</button>
        </form>
      </Panel>
      <aside className="assistant-side" aria-label="Действия дежурного">
        {proposal && <div ref={confirmation} tabIndex={-1} aria-label="Подтверждение действия"><Panel title="Требуется подтверждение" className="assistant-proposal">
          <div aria-live="polite">
            <strong>{proposal.title}</strong>
            <p>{proposal.detail}</p>
            <small>{farm.name} · до <time dateTime={proposal.expires_at}>{time(proposal.expires_at)}</time></small>
          </div>
          <div className="row">
            <button type="button" className="button primary" disabled={!!activity} onClick={execute}>
              <Check size={17} aria-hidden="true" />{activity === 'execute' ? 'Выполняется…' : 'Подтвердить'}
            </button>
            <button type="button" className="button plain" disabled={!!activity} onClick={() => setProposal(undefined)}>Отмена</button>
          </div>
        </Panel></div>}
        {receipt && <Panel className="assistant-receipt">
          <p role="status">{receipt.message}</p>
          <Link className="inline-link" href={linkToFact(receipt.target)}>Открыть результат<ArrowUpRight size={15} aria-hidden="true" /></Link>
        </Panel>}
        {zone ? <Panel title="Действия в зоне" className="assistant-actions">
          {runningPump ? <button className="button" type="button" disabled={!!activity}
            onClick={() => prepare({ kind: 'prepare_stop_irrigation', zone_id: zone.id })}>
            <Square size={16} aria-hidden="true" />Остановить ручной полив
          </button> : <p className="muted">Ручной полив сейчас выключен.</p>}
          <Link className="text-link" href={linkToFarm('/assistant', farm.id)}>Дежурный по всей ферме</Link>
        </Panel> : <Panel title="Подготовить действие" className="assistant-actions">
          <button type="button" className="button" disabled={!!activity} onClick={() => prepare({ kind: 'prepare_step' })}>
            <Clock3 size={17} aria-hidden="true" />Шаг симуляции
          </button>
          <form onSubmit={refill}>
            <Field label="Пополнение бака, л"><input type="number" min="0.0001" step="0.0001" required
              value={amount} onChange={(event) => setAmount(event.target.value)} disabled={!!activity} /></Field>
            <button type="submit" className="button" disabled={!!activity || !amount}><Droplets size={16} aria-hidden="true" />Подготовить пополнение</button>
          </form>
          <form onSubmit={(event) => {
            event.preventDefault()
            if (selectedAlert) prepare({ kind: 'prepare_acknowledgement', alert_id: Number(selectedAlert) })
          }}>
            <Field label="Открытое событие"><select value={selectedAlert} onChange={(event) => setAlertId(event.target.value)}
              disabled={!!activity || !openAlerts.length} required>
              <option value="">{alerts.loading ? 'Загрузка…' : openAlerts.length ? 'Выберите событие' : 'Открытых событий нет'}</option>
              {openAlerts.map((item) => <option value={item.id} key={item.id}>{alertNames[item.code]} · №{item.id}</option>)}
            </select></Field>
            <Notice message={alerts.error} retry={alerts.refresh} />
            <button type="submit" className="button" disabled={!selectedAlert || !!activity}>Подготовить подтверждение</button>
          </form>
          {activity === 'prepare' && <small role="status">Дежурный готовит действие…</small>}
        </Panel>}
      </aside>
    </div>
  </>
}

function AssistantAvatar({ thinking = false }: { thinking?: boolean }) {
  return <span className={thinking ? 'assistant-avatar thinking' : 'assistant-avatar'} aria-hidden="true">
    <Sprout size={19} strokeWidth={1.75} />
  </span>
}

function Evidence({ fact }: { fact: BriefingFact }) {
  return <>
    <Link className="inline-link" href={linkToFact(fact.target)}>{fact.label}<ArrowUpRight size={14} aria-hidden="true" /></Link>
    <div className="assistant-reading">
      {fact.value != null && <strong>{number(Number(fact.value), 4)} {fact.unit}</strong>}
      {fact.threshold != null && <span>Порог {number(Number(fact.threshold), 4)} {fact.unit}</span>}
      {fact.status && <span>{fact.status}</span>}
      {fact.at && <time dateTime={fact.at}>{timestamp(fact.at)}</time>}
    </div>
  </>
}
