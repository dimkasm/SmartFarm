import { Bell, ChartNoAxesCombined, Droplets, LayoutGrid, Palette, Warehouse } from 'lucide-react'

export const sections = [
  { path: '/', label: 'Обзор', Icon: LayoutGrid },
  { path: '/farm', label: 'Теплицы', Icon: Warehouse },
  { path: '/resources', label: 'Ресурсы', Icon: Droplets },
  { path: '/alerts', label: 'События', Icon: Bell },
  { path: '/reports', label: 'Отчёты', Icon: ChartNoAxesCombined },
  { path: '/appearance', label: 'Оформление', Icon: Palette },
]

export function linkToFarm(path: string, farmId: number, demo: boolean) {
  return demo ? `${path}${path.includes('?') ? '&' : '?'}farm=${farmId}` : path
}
