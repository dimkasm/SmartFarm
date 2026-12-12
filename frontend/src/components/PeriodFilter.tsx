import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Field, Notice } from './ui'

import type { Period } from '../period'

export function PeriodFilter({ period, onApply, children }: { period: Period; onApply: (value: Period) => void; children?: ReactNode }) {
  const [error, setError] = useState<string>()
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const from = Date.parse(String(data.get('from')) + 'Z')
    const to = Date.parse(String(data.get('to')) + 'Z')
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
      setError('Начало периода должно быть раньше окончания.')
      return
    }
    setError(undefined)
    onApply({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })
  }

  return <form className="filters" onSubmit={onSubmit}>
    <Field label="С (UTC)"><input aria-label="Начало периода UTC" type="datetime-local" name="from" defaultValue={period.from.slice(0, 16)} required /></Field>
    <Field label="До (UTC)"><input aria-label="Конец периода UTC" type="datetime-local" name="to" defaultValue={period.to.slice(0, 16)} required /></Field>
    {children}<button className="button" type="submit">Применить</button>
    <Notice message={error} />
  </form>
}
