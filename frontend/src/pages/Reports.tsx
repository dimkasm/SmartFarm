import { useState } from 'react'
import { endpoint } from '../api/client'
import { useResource } from '../api/hooks'
import type { Items, PlantingReport, ReportTotals, ZoneOverview, ZonesReport } from '../api/types'
import { PeriodFilter } from '../components/PeriodFilter'
import { recentPeriod } from '../period'
import type { Period } from '../period'
import { Empty, Field, Link, Loading, Notice, PageTitle, Panel } from '../components/ui'
import { number } from '../format'

export function Reports({ simulatedAt, zones }: { simulatedAt?: string; zones: ZoneOverview[] }) {
  const [selection, setSelection] = useState<Period>()
  const [zoneId, setZoneId] = useState('')
  const period = selection ?? (simulatedAt ? recentPeriod(simulatedAt) : undefined)
  const params = period ? { ...period, zone_id: zoneId } : null
  const report = useResource<ZonesReport>(params ? endpoint('/reports/zones', params) : null)
  const harvests = useResource<Items<PlantingReport>>(params ? endpoint('/reports/plantings', params) : null)
  const totals = report.data?.totals
  const metrics = [
    { label: 'Расход воды', value: totals?.water_l, unit: 'л', digits: 2 },
    { label: 'Энергия', value: totals?.energy_kwh, unit: 'кВт·ч', digits: 4 },
    { label: 'Стоимость ресурсов', value: totals?.resource_cost, unit: '₽', digits: 2 },
    { label: 'Годный урожай', value: totals?.good_kg, unit: 'кг', digits: 2 },
  ]

  return <>
    <PageTitle title="Отчёты" description="Потребление ресурсов, работа оборудования и результаты посадок." />
    <div className="stack">
      <Panel title="Период отчёта">
        {period ? <PeriodFilter period={period} onApply={setSelection}>
          <Field label="Зона"><select aria-label="Зона" value={zoneId} onChange={(event) => setZoneId(event.target.value)}><option value="">Все зоны</option>{zones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name}</option>)}</select></Field>
        </PeriodFilter> : <small className="muted">Ожидаем модельное время.</small>}
      </Panel>
      <Notice message={report.error} retry={report.refresh} />
      {report.loading && <Loading />}
      {report.data && <>
        <div className="kpi-grid report-metrics">{metrics.map((metric) => <article key={metric.label} className="metric"><span>{metric.label}</span><strong>{number(metric.value, metric.digits)} <small>{metric.unit}</small></strong></article>)}</div>
        <Panel title="Показатели по зонам">
          {report.data.items.length ? <div className="table-scroll"><table><thead><tr><th>Зона</th><th>Вода, л</th><th>Энергия, кВт·ч</th><th>Стоимость, ₽</th><th>Годная масса, кг</th><th>Брак, кг</th><th>Насос, мин</th><th>Вентилятор, мин</th><th>Вне нормы</th></tr></thead><tbody>
            {report.data.items.map((row) => <tr key={row.zone_id}><th scope="row"><Link href={`/zones/${row.zone_id}`}>{row.zone_name}</Link></th><TotalsCells row={row} /></tr>)}
          </tbody><tfoot><tr><th scope="row">Итого</th><TotalsCells row={report.data.totals} /></tr></tfoot></table></div> : <Empty title="Нет зон за выбранный период" />}
        </Panel>
      </>}
      <Panel title="Урожай за весь цикл" subtitle="Посадки, попавшие в выбранный период.">
        <Notice message={harvests.error} retry={harvests.refresh} />
        {harvests.loading && <Loading />}
        {harvests.data && (harvests.data.items.length ? <div className="table-scroll"><table><thead><tr><th>Культура</th><th>Зона</th><th>Состояние</th><th>План, кг</th><th>Факт, кг</th><th>Брак, кг</th><th>Кг/м²</th><th>Выполнение</th></tr></thead><tbody>
          {harvests.data.items.map((row) => <tr key={row.planting_id}><th scope="row">{row.crop_name}</th><td>{zones.find((zone) => zone.id === row.zone_id)?.name ?? row.zone_id}</td><td>{row.status === 'ACTIVE' ? 'Активна' : 'Завершена'}</td><td>{number(row.expected_kg)}</td><td>{number(row.good_kg)}</td><td>{number(row.waste_kg)}</td><td>{number(row.yield_kg_m2, 4)}</td><td>{number(row.completion_pct, 2)}%</td></tr>)}
        </tbody></table></div> : <Empty title="Нет посадок за выбранный период" />)}
      </Panel>
    </div>
  </>
}

function TotalsCells({ row }: { row: ReportTotals }) {
  return <>
    <td>{number(row.water_l, 4)}</td><td>{number(row.energy_kwh, 4)}</td><td>{number(row.resource_cost, 2)}</td>
    <td>{number(row.good_kg)}</td><td>{number(row.waste_kg)}</td><td>{number(row.pump_runtime_min)}</td>
    <td>{number(row.fan_runtime_min)}</td><td>{row.out_of_range_pct === null ? '—' : `${number(row.out_of_range_pct, 2)}%`}</td>
  </>
}
