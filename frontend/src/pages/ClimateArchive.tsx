import { useState } from 'react'
import { CalendarRange, ExternalLink } from 'lucide-react'
import { endpoint, isDemo } from '../api/client'
import { useResource } from '../api/hooks'
import { Empty, Field, Loading, Notice, Panel } from '../components/ui'
import { number } from '../format'
import './climateArchive.css'

const labels = {
  air_temperature_0_c: 'Температура · датчик 0',
  air_temperature_1_c: 'Температура · датчик 1',
  relative_air_humidity_pct: 'Влажность воздуха',
  vapor_pressure_deficit_kpa: 'Дефицит давления пара (VPD)',
  window_0_position_pct: 'Открытие окна 0',
  window_1_position_pct: 'Открытие окна 1',
  window_2_position_pct: 'Открытие окна 2',
  circulation_fan_signal: 'Сигнал вентилятора',
  ventilation_setpoint_c: 'Уставка вентиляции',
  absolute_air_humidity_g_m3: 'Абсолютная влажность',
  air_water_deficit_g_m3: 'Дефицит влаги в воздухе',
  wet_bulb_temperature_0_c: 'Влажный термометр 0',
  wet_bulb_temperature_1_c: 'Влажный термометр 1',
}
type Signal = keyof typeof labels
const signals = Object.keys(labels) as Signal[]
interface Stats { min: number | null; avg: number | null; max: number | null; observations: number }
interface Metric extends Stats { missing: number; coverage_pct: number | null; unit: string }
interface Point extends Stats { bucket_start: string }
interface Report {
  first_reading: string | null; last_reading: string | null; source_doi: string; license: string
  from: string; to: string; bucket: string; rows_count: number
  metrics: Record<Signal, Metric>; series: Record<Signal, Point[]>
}

const initial = { from: '2025-05-01T00:00', to: '2025-06-01T00:00', bucket: 'day' }
const whole = { from: '2024-03-06T17:51', to: '2026-03-03T17:49', bucket: 'day' }
const unit = (value: string) => ({ signal: 'сигнал', kPa: 'кПа', 'g/m³': 'г/м³' }[value] ?? value)
const stamp = (s: string) => s.slice(0, 10).split('-').reverse().join('.') + ' ' + s.slice(11, 16)
// Use a fixed calendar for interval arithmetic only. Never convert the source clock to browser time.
const minutes = (s: string) => Date.parse(s + 'Z') / 60000

export function ClimateArchive() {
  const [draft, setDraft] = useState(initial)
  const [period, setPeriod] = useState(initial)
  const [signal, setSignal] = useState<Signal>('air_temperature_0_c')
  const step = draft.bucket === 'hour' ? 60 : 1440
  const bins = Math.ceil(minutes(draft.to) / step) - Math.floor(minutes(draft.from) / step)
  const problem = draft.to < draft.from ? 'Конец периода раньше начала.'
    : bins > 1000 ? (step === 60 ? 'Для этого периода выберите группировку по дням.' : 'Сократите период до 1 000 дней.') : ''
  const report = useResource<Report>(isDemo ? null : endpoint('/reports/climate-archive', { source: 'cartagena_comp0', ...period }))
  const data = report.data
  const available = data?.first_reading && data.last_reading
    ? stamp(data.first_reading) + ' — ' + stamp(data.last_reading) : '06.03.2024 17:51 — 03.03.2026 17:48'
  if (isDemo) return <Panel><Empty title="Архив доступен при подключении к серверу SmartFarm" /></Panel>
  return <div className="stack archive">
    <Panel title="Картахена, Испания · секция 0" subtitle={available + ' · Время источника, часовой пояс неизвестен'}
      action={<button className="button compact" onClick={() => { setDraft(whole); setPeriod(whole) }}><CalendarRange size={15} />Весь архив</button>}>
      <form className="archive-filter" onSubmit={(event) => {
        event.preventDefault()
        if (!problem) setPeriod(draft)
      }}>
        <Field label="С (включительно)"><input type="datetime-local" required value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} /></Field>
        <Field label="До (исключая)"><input type="datetime-local" required value={draft.to} onChange={e => setDraft({ ...draft, to: e.target.value })} /></Field>
        <Field label="Группировка"><select value={draft.bucket} onChange={e => setDraft({ ...draft, bucket: e.target.value })}>
          <option value="hour">По часам</option><option value="day">По дням</option>
        </select></Field>
        <button className="button primary" disabled={!!problem}>Применить</button>
      </form>
      {problem && <p role="alert">{problem}</p>}
    </Panel>
    <Notice message={report.error} retry={report.reload} />
    {report.loading && <Loading label="Считаем показатели архива…" />}
    {data && (data.rows_count === 0
      ? <Panel><Empty title={data.first_reading ? 'За выбранный период записей нет' : 'Архив ещё не загружен'}
          detail={data.first_reading ? 'Измените даты или выберите весь архив.' : 'Проверьте импорт данных Картахены на сервере.'} /></Panel>
      : <>
        <div className="archive-caption"><strong>{stamp(data.from)} — {stamp(data.to)}</strong>
          <span>{number(data.rows_count, 0)} минутных записей</span></div>
        <div className="archive-summary">{signals.slice(0, 4).map(key => {
          const metric = data.metrics[key]
          return <button key={key} aria-pressed={signal === key} onClick={() => setSignal(key)}>
            <span>{labels[key]}</span>
            <strong>{number(metric.avg, 3)} <small>{unit(metric.unit)} · среднее</small></strong>
            <small>Мин. {number(metric.min, 3)} · Макс. {number(metric.max, 3)}</small>
            <small>Покрытие {number(metric.coverage_pct, 2)} %</small>
          </button>
        })}</div>
        <Panel title="Динамика за период" subtitle={data.bucket === 'hour' ? 'Средние по часам' : 'Средние по дням'}
          action={<Field label="Показатель"><select value={signal} onChange={e => setSignal(e.target.value as Signal)}>
            {signals.map(key => <option key={key} value={key}>{labels[key]}, {unit(data.metrics[key].unit)}</option>)}
          </select></Field>}>
          <Chart key={signal + data.from + data.to + data.bucket} data={data} signal={signal} />
          <small>Разрывы означают отсутствие измерений. {signal === 'circulation_fan_signal' && 'Исходный сигнал вентилятора включает значение 0,5.'}</small>
        </Panel>
        <Panel title="Качество измерений" subtitle="Покрытие показывает долю записей со значением за выбранный период." className="report-table">
          <div className="table-scroll" tabIndex={0}><table aria-label="Качество измерений">
            <thead><tr>{['Показатель', 'Мин.', 'Среднее', 'Макс.', 'Измерения', 'Пропуски', 'Покрытие'].map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{signals.map(key => {
              const m = data.metrics[key]
              return <tr key={key}><th scope="row">{labels[key]}, {unit(m.unit)}</th>
                <td>{number(m.min, 3)}</td><td>{number(m.avg, 3)}</td><td>{number(m.max, 3)}</td>
                <td>{number(m.observations)}</td><td>{number(m.missing)}</td><td>{number(m.coverage_pct, 2)} %</td></tr>
            })}</tbody>
          </table></div>
        </Panel>
      </>)}
    <small>Источник · jaimecl208 и José M. Cecilia · <a href={'https://doi.org/' + (data?.source_doi ?? '10.5281/zenodo.21037154')} target="_blank" rel="noreferrer">Multi-Site Greenhouse Climate Dataset (Spain) <ExternalLink size={12} /></a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">{data?.license ?? 'CC BY 4.0'}</a></small>
  </div>
}

function Chart({ data, signal }: { data: Report; signal: Signal }) {
  const [selected, setSelected] = useState<number>()
  const points = data.series[signal]
  const step = data.bucket === 'hour' ? 60 : 1440
  const start = Math.floor(minutes(data.from) / step)
  const count = Math.ceil(minutes(data.to) / step) - start
  const bins = new Map(points.map(p => [minutes(p.bucket_start) / step - start, p]))
  const values = points.flatMap(p => p.avg === null ? [] : [p.avg])
  if (!values.length) return <Empty title="Нет измерений этого сигнала за период" />
  const min = Math.min(...values)
  const max = Math.max(...values)
  const padding = (max - min) * .1 || .5
  const low = min - padding
  const high = max + padding
  const x = (index: number) => 1000 * (index + .5) / count
  const y = (value: number) => 200 * (high - value) / (high - low)
  const time = (index: number) => stamp(new Date((start + index) * step * 60000).toISOString())
  const index = selected ?? (minutes(points.findLast(p => p.avg !== null)!.bucket_start) / step - start)
  const point = bins.get(index)
  const line = Array.from(bins, ([i, p]) => {
    if (p.avg === null) return ''
    const command = bins.get(i - 1)?.avg == null ? 'M' : 'L'
    return command + x(i) + ' ' + y(p.avg)
  }).join(' ')
  return <div className="archive-chart">
    <div className="archive-axis">{[high, (high + low) / 2, low].map(n => <span key={n}>{number(n, 3)}</span>)}</div>
    <div className="archive-plot">
      <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 0 H1000 M0 100 H1000 M0 200 H1000" stroke="var(--line)" />
        <path d={line} fill="none" stroke="var(--green)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        {Array.from(bins, ([i, p]) => p.avg !== null && (count < 100 || (bins.get(i-1)?.avg == null && bins.get(i+1)?.avg == null))
          ? <path key={i} d={`M${x(i)} ${y(p.avg)} h0.01`} stroke="var(--green)" strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke" /> : null)}
        <path d={`M${x(index)} 0 V200`} stroke="var(--muted)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      </svg>
      {point?.avg != null && <i style={{ left: x(index) / 10 + '%', top: y(point.avg) / 2 + '%' }} />}
      <input type="range" min={0} max={count - 1} value={index} aria-label="Интервал графика"
        aria-valuetext={time(index) + ' · ' + number(point?.avg, 3)}
        onChange={event => setSelected(Number(event.target.value))}
        onPointerMove={event => {
          const box = event.currentTarget.getBoundingClientRect()
          setSelected(Math.max(0, Math.min(count - 1, Math.floor((event.clientX - box.left) * count / box.width))))
        }} />
    </div>
    <div className="archive-scale"><span>{time(0)}</span>{count > 1 && <span>{time(count - 1)}</span>}</div>
    <div className="archive-caption"><b>{time(index)}</b>{point?.avg == null ? 'Нет измерений' : <>
      <strong>{number(point.avg, 3)} {unit(data.metrics[signal].unit)}</strong>
      <span>Мин. {number(point.min, 3)} · Макс. {number(point.max, 3)} · Измерений {number(point.observations)}</span>
    </>}</div>
  </div>
}
