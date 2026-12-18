import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { DateTimeField } from './DateTimeField'
import { Notice } from './ui'

import { formatPeriodInput, parsePeriodInput } from '../period'
import type { Period } from '../period'

export function PeriodFilter({ period, onApply, children }: { period: Period; onApply: (value: Period) => void; children?: ReactNode }) {
  const [error, setError] = useState<string>()
  const [draft, setDraft] = useState<Period>()
  const fields = draft ?? { from: formatPeriodInput(Date.parse(period.from)), to: formatPeriodInput(Date.parse(period.to)) }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const from = parsePeriodInput(fields.from)
    const to = parsePeriodInput(fields.to)
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      setError('Введите дату и время в формате ДД.ММ.ГГГГ, ЧЧ:ММ.')
      return
    }
    if (from >= to) {
      setError('Начало периода должно быть раньше окончания.')
      return
    }
    setError(undefined)
    setDraft(undefined)
    onApply({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })
  }

  return <form className="filters" onSubmit={onSubmit}>
    <DateTimeField label="С" name="Начало периода" value={fields.from} fallback={period.from}
      onChange={(from) => setDraft({ ...fields, from })} />
    <DateTimeField label="До" name="Конец периода" value={fields.to} fallback={period.to}
      onChange={(to) => setDraft({ ...fields, to })} />
    {children}<button className="button" type="submit">Применить</button>
    <Notice message={error} />
  </form>
}
