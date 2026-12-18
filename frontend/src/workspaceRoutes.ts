import { Bell, ChartNoAxesCombined, ClipboardList, Droplets, LayoutGrid, MapPinned, MessageSquare, Warehouse } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { Features } from './api/features'
import type { BriefingTarget } from './api/types'

export const sections: { path: string; label: string; Icon: LucideIcon; feature?: keyof Features }[] = [
  { path: '/', label: 'Обзор', Icon: LayoutGrid },
  { path: '/farms', label: 'Фермы', Icon: MapPinned },
  { path: '/farm', label: 'Теплицы', Icon: Warehouse },
  { path: '/resources', label: 'Ресурсы', Icon: Droplets },
  { path: '/alerts', label: 'События', Icon: Bell },
  { path: '/briefing', label: 'Сводка', Icon: ClipboardList, feature: 'ai_reports' },
  { path: '/assistant', label: 'Дежурный', Icon: MessageSquare, feature: 'assistant_avatar' },
  { path: '/reports', label: 'Отчёты', Icon: ChartNoAxesCombined },
]

export function linkToFarm(path: string, farmId: number) {
  const target = new URL(path, location.origin)
  target.searchParams.set('farm', String(farmId))
  return target.pathname + target.search
}

export function linkToFact(target: BriefingTarget) {
  const { farm_id } = target
  if (target.kind === 'dashboard') return linkToFarm('/', farm_id)
  if (target.kind === 'resources') return linkToFarm('/resources', farm_id)
  if (target.kind === 'alerts') return linkToFarm(`/alerts?event=${target.event_id}&zone=${target.zone_id ?? 'farm'}`, farm_id)
  const zone = `/zones/${target.zone_id}`
  if (target.reading_id) return linkToFarm(`${zone}?reading=${target.reading_id}`, farm_id)
  if (target.run_id) return linkToFarm(`${zone}?irrigation=${target.run_id}`, farm_id)
  return linkToFarm(zone, farm_id)
}
