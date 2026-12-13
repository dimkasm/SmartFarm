import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Field, Notice } from './ui'

import type { Period } from '../period'

function toInputTime(iso: string) {
  // The model starts in 2026 and all working periods use Moscow time (UTC+3).
  return new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16)
}

export function PeriodFilter({ period, onApply, children }: { period: Period; onApply: (value: Period) => void; children?: ReactNode }) {
  const [error, setError] = useState<string>()
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const from = Date.parse(String(data.get('from')) + '+03:00')
    const to = Date.parse(String(data.get('to')) + '+03:00')
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
      setError('Начало периода должно быть раньше окончания.')
      return
    }
    setError(undefined)
    onApply({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })
  }

  return <form className="filters" onSubmit={onSubmit}>
    <Field label="С"><input aria-label="Начало периода" type="datetime-local" name="from" defaultValue={toInputTime(period.from)} required /></Field>
    <Field label="До"><input aria-label="Конец периода" type="datetime-local" name="to" defaultValue={toInputTime(period.to)} required /></Field>
    {children}<button className="button" type="submit">Применить</button>
    <Notice message={error} />
  </form>
}
