import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { endpoint } from '../api/client'
import { useResource } from '../api/hooks'
import type { FarmBriefingData, Items, PlantingReport, ReportTotals, ZoneOverview, ZonesReport } from '../api/types'
import { PeriodFilter } from '../components/PeriodFilter'
import { recentPeriod } from '../period'
import type { Period } from '../period'
import { Badge, Empty, Field, Link, Loading, Notice, PageTitle, Panel } from '../components/ui'
import { zonePath } from '../farmModel'
import { number, timestamp } from '../format'
import { linkToFarm } from '../workspaceRoutes'

export function Reports({ farmId, simulatedAt, zones, showBriefing }: {
  farmId?: number; simulatedAt?: string; zones: ZoneOverview[]; showBriefing: boolean
}) {
  const [selection, setSelection] = useState<Period>()
  const [zoneId, setZoneId] = useState('')
  const [status, setStatus] = useState('')
  const period = selection ?? (simulatedAt ? recentPeriod(simulatedAt) : undefined)
  const params = period ? { ...period, zone_id: zoneId } : null
  const report = useResource<ZonesReport>(params ? endpoint('/reports/zones', params) : null)
  const harvests = useResource<Items<PlantingReport>>(params ? endpoint('/reports/plantings', params) : null)
  const plantingRows = harvests.data?.items.filter((row) => !status || row.status === status)
  const zoneIndex = new Map(zones.map((zone) => [zone.id, zone]))
  const totals = report.data?.totals
  const metrics = [
    { label: 'Расход воды', value: totals?.water_l, unit: 'л', digits: 2 },
    { label: 'Энергия', value: totals?.energy_kwh, unit: 'кВт·ч', digits: 4 },
    { label: 'Стоимость ресурсов', value: totals?.resource_cost, unit: '₽', digits: 2 },
    { label: 'Годный урожай', value: totals?.good_kg, unit: 'кг', digits: 2 },
  ]

  return <>
    <PageTitle title="Отчёты" />
    <div className="stack report-layout">
      <Panel className="report-period">
        {period ? <PeriodFilter period={period} onApply={setSelection}>
          <Field label="Зона"><select aria-label="Зона" value={zoneId} onChange={(event) => setZoneId(event.target.value)}><option value="">Все зоны</option>{zones.map((zone) => <option key={zone.id} value={zone.id}>{zonePath(zone)}</option>)}</select></Field>
        </PeriodFilter> : <small className="muted">Ожидаем модельное время.</small>}
      </Panel>
      <Notice message={report.error} retry={report.refresh} />
      {report.loading && <Loading />}
      {report.data && <>
        <Panel title="Итоги за период" className="report-summary" subtitle={`${timestamp(report.data.from)} — ${timestamp(report.data.to)}`}>
          <dl className="report-strip">{metrics.map((metric) => <div key={metric.label}><dt>{metric.label}</dt><dd>{number(metric.value, metric.digits)} <small>{metric.unit}</small></dd></div>)}</dl>
        </Panel>
        <Panel title="Показатели по зонам" className="report-table">
          {report.data.items.length ? <div className="table-scroll" tabIndex={0}><table aria-label="Показатели по зонам"><thead><tr><th>Зона</th><th className="report-house">Теплица</th><th>Вода, л</th><th>Энергия, кВт·ч</th><th>Стоимость, ₽</th><th>Урожай, кг</th><th>Брак, кг</th><th>Насос, мин</th><th>Вентилятор, мин</th><th>Вне нормы</th></tr></thead><tbody>
            {report.data.items.map((row) => <tr key={row.zone_id}><th scope="row"><Link className="inline-link" href={`/zones/${row.zone_id}`}>{row.zone_name}</Link></th><td className="report-house">{zoneIndex.get(row.zone_id)?.greenhouse_name ?? '—'}</td><TotalsCells row={row} /></tr>)}
          </tbody><tfoot><tr><th scope="row" colSpan={2}>Итого</th><TotalsCells row={report.data.totals} /></tr></tfoot></table></div> : <Empty title="Нет зон за выбранный период" />}
        </Panel>
      </>}
      {farmId && showBriefing && <ReportBriefing key={farmId} farmId={farmId} />}
      <Panel title="Урожай за весь цикл" subtitle="Полный урожай посадок, которые пересекают выбранный период" className="report-table"
        action={<Field label="Состояние посадки"><select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">Все посадки</option><option value="ACTIVE">Активные</option><option value="FINISHED">Завершённые</option></select></Field>}>
        <Notice message={harvests.error} retry={harvests.refresh} />
        {harvests.loading && <Loading />}
        {plantingRows && (plantingRows.length ? <div className="table-scroll" tabIndex={0}><table aria-label="Урожай за весь цикл"><thead><tr><th>Культура</th><th>Зона</th><th>Состояние</th><th>План, кг</th><th>Факт, кг</th><th>Брак, кг</th><th>Кг/м²</th><th>Выполнение</th></tr></thead><tbody>
          {plantingRows.map((row) => <tr key={row.planting_id}><th scope="row">{row.crop_name}</th><td><Link className="inline-link" href={`/zones/${row.zone_id}`}>{zonePath(zoneIndex.get(row.zone_id)) || `Зона ${row.zone_id}`}</Link></td><td>{row.status === 'ACTIVE' ? 'Активна' : 'Завершена'}</td><td>{number(row.expected_kg)}</td><td>{number(row.good_kg)}</td><td>{number(row.waste_kg)}</td><td>{number(row.yield_kg_m2, 4)}</td><td><span className="completion"><progress value={Math.min(row.completion_pct, 100)} max={100} aria-hidden="true" />{number(row.completion_pct, 2)}%</span></td></tr>)}
        </tbody></table></div> : <Empty title={status ? 'Нет посадок с таким состоянием' : 'Нет посадок за выбранный период'} />)}
      </Panel>
    </div>
  </>
}

function ReportBriefing({ farmId }: { farmId: number }) {
  const [requested, setRequested] = useState(false)
  const resource = useResource<FarmBriefingData>(requested ? `/farms/${farmId}/briefing` : null)
  const briefing = resource.data?.farm_id === farmId ? resource.data : undefined
  return <Panel title="Разбор текущего состояния" className="report-briefing"
    action={<button className="button" type="button" disabled={resource.loading}
      onClick={() => requested ? resource.refresh() : setRequested(true)}>
      <Sparkles size={16} aria-hidden="true" />{briefing ? 'Обновить разбор' : 'Сформировать разбор'}
    </button>}>
    {resource.loading && <Loading label="Формируем разбор…" />}
    <Notice message={resource.error} />
    {briefing && <>
      <div className="row">
        <Badge>{briefing.explanation_source === 'model' ? 'Разбор ИИ' : 'По правилам SmartFarm'}</Badge>
        <Link className="inline-link" href={linkToFarm('/briefing', farmId)}>Полная сводка</Link>
      </div>
      {briefing.items.length ? <ul>
        {briefing.items.slice(0, 3).map((item) => <li key={item.id}><strong>{item.title}</strong><p>{item.explanation}</p></li>)}
      </ul> : <p className="muted">{briefing.completeness === 'complete' ? 'По доступным данным предупреждений нет.' : 'Недостаточно данных для разбора.'}</p>}
    </>}
  </Panel>
}

function TotalsCells({ row }: { row: ReportTotals }) {
  return <>
    <td>{number(row.water_l, 4)}</td><td>{number(row.energy_kwh, 4)}</td><td>{number(row.resource_cost, 2)}</td>
    <td>{number(row.good_kg)}</td><td>{number(row.waste_kg)}</td><td>{number(row.pump_runtime_min)}</td>
    <td>{number(row.fan_runtime_min)}</td><td>{row.out_of_range_pct === null ? '—' : `${number(row.out_of_range_pct, 2)}%`}</td>
  </>
}
