import { Bell, ChartNoAxesCombined, Droplets, LayoutGrid, MapPinned, Warehouse } from 'lucide-react'

export const sections = [
  { path: '/', label: 'Обзор', Icon: LayoutGrid },
  { path: '/farms', label: 'Фермы', Icon: MapPinned },
  { path: '/farm', label: 'Теплицы', Icon: Warehouse },
  { path: '/resources', label: 'Ресурсы', Icon: Droplets },
  { path: '/alerts', label: 'События', Icon: Bell },
  { path: '/reports', label: 'Отчёты', Icon: ChartNoAxesCombined },
]

export function linkToFarm(path: string, farmId: number) {
  const target = new URL(path, location.origin)
  target.searchParams.set('farm', String(farmId))
  return target.pathname + target.search
}
