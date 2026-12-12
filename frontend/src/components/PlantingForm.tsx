import type { FormEvent } from 'react'
import { mutate } from '../api/client'
import { useAction, useResource } from '../api/hooks'
import type { Crop, Items } from '../api/types'
import { Field, Notice } from './ui'

export function PlantingForm({ zoneId, refresh }: { zoneId: number; refresh: () => void }) {
  const crops = useResource<Items<Crop>>('/crops')
  const action = useAction()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (await action.run(() => mutate('/plantings', 'POST', {
      zone_id: zoneId, crop_id: Number(data.get('crop_id')), quantity: Number(data.get('quantity')),
    }))) refresh()
  }
  return <form className="stack" onSubmit={(event) => void submit(event)}>
    <div className="form-grid"><Field label="Культура"><select aria-label="Культура" name="crop_id" defaultValue="" required>
      <option value="" disabled>{crops.loading ? 'Загрузка…' : 'Выберите культуру'}</option>
      {crops.data?.items.map((crop) => <option key={crop.id} value={crop.id}>{crop.name}</option>)}
    </select></Field><Field label="Количество растений"><input name="quantity" type="number" min="1" step="1" defaultValue="20" required /></Field></div>
    <Notice message={crops.error} retry={crops.refresh} /><Notice message={action.error} />
    <div><button className="button primary" disabled={action.pending || !crops.data?.items.length}>Создать посадку</button></div>
  </form>
}
