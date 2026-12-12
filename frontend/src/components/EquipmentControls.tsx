import { Droplets, Fan } from 'lucide-react'
import { mutate } from '../api/client'
import { useAction } from '../api/hooks'
import type { Equipment, EquipmentMode } from '../api/types'
import { Badge, Notice } from './ui'
import { number } from '../format'

export function EquipmentControls({ equipment, refresh }: { equipment: Equipment; refresh: () => void }) {
  const action = useAction()
  const { id, kind, is_on, mode, power_kw, flow_l_min } = equipment
  const name = kind === 'PUMP' ? 'Насос' : 'Вентилятор'
  const Icon = kind === 'PUMP' ? Droplets : Fan

  async function setMode(value: EquipmentMode) {
    if (await action.run(() => mutate(`/equipment/${id}/mode`, 'PATCH', { mode: value }))) refresh()
  }
  async function command(on: boolean) {
    if (await action.run(() => mutate(`/equipment/${id}/command`, 'POST', { command: on ? 'ON' : 'OFF' }))) refresh()
  }

  return <div className="equipment">
    <div className="row between"><div className="row"><Icon size={18} /><div><strong>{name}</strong><small>{number(power_kw)} кВт{flow_l_min > 0 && ` · ${number(flow_l_min)} л/мин`}</small></div></div><Badge tone={is_on ? 'good' : 'default'}>{is_on ? 'Включён' : 'Выключен'}</Badge></div>
    <div className="row equipment-buttons">
      <select aria-label={`Режим · ${name}`} value={mode} disabled={action.pending} onChange={(event) => void setMode(event.target.value as EquipmentMode)}><option value="AUTO">Автоматически</option><option value="MANUAL">Вручную</option></select>
      <button className="button compact" disabled={mode !== 'MANUAL' || action.pending || is_on} onClick={() => void command(true)}>Вкл.</button>
      <button className="button compact" disabled={mode !== 'MANUAL' || action.pending || !is_on} onClick={() => void command(false)}>Выкл.</button>
    </div>
    <Notice message={action.error} />
  </div>
}
