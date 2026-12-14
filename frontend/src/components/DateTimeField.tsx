import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { moscowDateTime, parsePeriodInput } from '../period'
import { Dialog, Field } from './ui'

const DAY = 86_400_000
const firstDay = Date.parse('0001-01-01')
const lastDay = Date.parse('9999-12-31')
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayOffsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

export function DateTimeField({ label, name, value, fallback, onChange }: {
  label: string; name: string; value: string; fallback: string; onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const parsed = parsePeriodInput(value)
  const initial = moscowDateTime(Number.isFinite(parsed) ? parsed : Date.parse(fallback))

  function close() {
    setOpen(false)
    requestAnimationFrame(() => trigger.current?.focus())
  }

  return <div className="field date-time-field">
    <span>{label}</span>
    <div className="date-time-control">
      <input aria-label={name} value={value} onChange={(event) => onChange(event.target.value)} placeholder="ДД.ММ.ГГГГ, ЧЧ:ММ" required />
      <button ref={trigger} className="date-time-trigger" type="button" aria-label={`Календарь · ${name.toLowerCase()}`}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><CalendarDays size={17} aria-hidden="true" /></button>
    </div>
    {open && <Calendar initial={initial} title={name} close={close} apply={(selected) => {
      onChange(selected)
      close()
    }} />}
  </div>
}

function Calendar({ initial, title, close, apply }: {
  initial: string; title: string; close: () => void; apply: (selected: string) => void
}) {
  const [selected, setSelected] = useState(() => Date.parse(initial.slice(0, 10)))
  const [cursor, setCursor] = useState(selected)
  const [time, setTime] = useState(initial.slice(11))
  const dayButton = useRef<HTMLButtonElement>(null)
  const focusDay = useRef(false)
  const monthStart = new Date(cursor)
  monthStart.setUTCDate(1)
  const startOfWeek = (monthStart.getUTCDay() + 6) % 7
  const start = monthStart.getTime() - startOfWeek * DAY
  const timeValid = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
  const monthTitle = monthFormat.format(monthStart)

  useEffect(() => {
    if (!focusDay.current) return
    const frame = requestAnimationFrame(() => {
      focusDay.current = false
      dayButton.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [cursor])

  function moveMonth(amount: number) {
    const target = new Date(monthStart)
    target.setUTCMonth(target.getUTCMonth() + amount)
    setCursor(Math.max(firstDay, Math.min(lastDay, target.getTime())))
  }

  function moveDay(event: KeyboardEvent<HTMLButtonElement>, day: number) {
    const offset = dayOffsets[event.key]
    if (offset === undefined) return
    event.preventDefault()
    const next = day + offset * DAY
    if (next < firstDay || next > lastDay) return
    focusDay.current = true
    setCursor(next)
  }

  function confirm() {
    if (!timeValid) return
    const date = new Date(selected).toISOString().slice(0, 10).split('-').reverse().join('.')
    apply(`${date}, ${time}`)
  }

  return <Dialog title={title} close={close} className="period-calendar" initialFocus={dayButton}>
    <div className="calendar-month">
      <button type="button" className="icon-button" aria-label="Предыдущий месяц" disabled={monthStart.getTime() === firstDay}
        onClick={() => moveMonth(-1)}><ChevronLeft size={17} aria-hidden="true" /></button>
      <strong aria-live="polite">{monthTitle}</strong>
      <button type="button" className="icon-button" aria-label="Следующий месяц" disabled={monthStart.getUTCFullYear() === 9999 && monthStart.getUTCMonth() === 11}
        onClick={() => moveMonth(1)}><ChevronRight size={17} aria-hidden="true" /></button>
    </div>
    <div className="calendar-grid" role="group" aria-label={`Дни · ${monthTitle}`}>
      {weekdays.map((day) => <small key={day} aria-hidden="true">{day}</small>)}
      {Array.from({ length: 42 }, (_, index) => {
        const day = start + index * DAY
        const date = new Date(day)
        const current = day === cursor
        return <button key={day} type="button" ref={current ? dayButton : undefined} tabIndex={current ? 0 : -1}
          aria-label={dayFormat.format(date)} aria-pressed={day === selected} disabled={day < firstDay || day > lastDay}
          data-other-month={date.getUTCMonth() !== monthStart.getUTCMonth()}
          onKeyDown={(event) => moveDay(event, day)} onClick={() => { focusDay.current = day !== cursor; setCursor(day); setSelected(day) }}>
          {date.getUTCDate()}
        </button>
      })}
    </div>
    <div className="calendar-footer">
      <Field label="Время"><input value={time} onChange={(event) => setTime(event.target.value)} maxLength={5} placeholder="ЧЧ:ММ"
        aria-invalid={!timeValid} onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); confirm() }
        }} /></Field>
      <div className="row calendar-actions">
        <button type="button" className="button plain" onClick={close}>Отмена</button>
        <button type="button" className="button primary" disabled={!timeValid} onClick={confirm}>Выбрать</button>
      </div>
    </div>
  </Dialog>
}
