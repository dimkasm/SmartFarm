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
  const [draft, setDraft] = useState<Period>()
  const fields = draft ?? { from: toInputTime(period.from), to: toInputTime(period.to) }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const from = Date.parse(fields.from + '+03:00')
    const to = Date.parse(fields.to + '+03:00')
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
      setError('Начало периода должно быть раньше окончания.')
      return
    }
    setError(undefined)
    setDraft(undefined)
    onApply({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })
  }

  return <form className="filters" onSubmit={onSubmit}>
    <Field label="С"><input aria-label="Начало периода" type="datetime-local" name="from" value={fields.from} onChange={(event) => setDraft({ ...fields, from: event.target.value })} required /></Field>
    <Field label="До"><input aria-label="Конец периода" type="datetime-local" name="to" value={fields.to} onChange={(event) => setDraft({ ...fields, to: event.target.value })} required /></Field>
    {children}<button className="button" type="submit">Применить</button>
    <Notice message={error} />
  </form>
}
