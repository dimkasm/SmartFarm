import { AlertCircle, ArrowRight, Inbox, RotateCw } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps, MouseEvent, ReactNode, RefObject } from 'react'

import { navigate, scopedHref } from '../navigation'

export function Link({ href = '/', onClick, ...props }: ComponentProps<'a'>) {
  const target = scopedHref(href)
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event)
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0 || !href.startsWith('/')) return
    event.preventDefault()
    navigate(target)
  }
  return <a href={target} onClick={follow} {...props} />
}

export function PageTitle({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <header className="page-title"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children && <div className="page-actions">{children}</div>}</header>
}

export function Panel({ title, subtitle, action, children, className = '' }: {
  title?: string; subtitle?: string; action?: ReactNode; children: ReactNode; className?: string
}) {
  return <section className={`panel ${className}`}>{(title || action) && <header className="panel-head"><div>{title && <h2>{title}</h2>}{subtitle && <p>{subtitle}</p>}</div>{action}</header>}{children}</section>
}

export function Badge({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'good' | 'warn' | 'bad' }) {
  return <span className={`badge ${tone}`}>{children}</span>
}

export function Empty({ title, detail }: { title: string; detail?: string }) {
  return <div className="empty"><Inbox size={22} aria-hidden="true" /><strong>{title}</strong>{detail && <span>{detail}</span>}</div>
}

export function Notice({ message, retry, stale = false }: { message?: string; retry?: () => void; stale?: boolean }) {
  if (!message) return null
  return <div className="notice" role="alert"><AlertCircle size={17} aria-hidden="true" /><span>{stale ? 'Показаны данные последнего успешного обновления. ' : ''}{message}</span>{retry && <button className="button plain compact" onClick={retry}><RotateCw size={14} />Повторить</button>}</div>
}

export function Loading({ label = 'Загрузка данных…' }: { label?: string }) {
  return <div className="loading" role="status">{label}<div /><div /><div /></div>
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

export function Dialog({ title, close, children, className, initialFocus }: {
  title: string; close: () => void; children: ReactNode; className?: string; initialFocus?: RefObject<HTMLElement | null>
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    initialFocus?.current?.focus()
    return () => { if (dialog?.open) dialog.close() }
  }, [initialFocus])

  return <dialog ref={ref} className={className} aria-label={title} onCancel={(event) => { event.preventDefault(); close() }}>
    <div className="dialog-content"><h2>{title}</h2>{children}</div>
  </dialog>
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link className="text-link" href={href}>{children}<ArrowRight size={15} aria-hidden="true" /></Link>
}

export function Pagination({ offset, limit, total, onChange }: { offset: number; limit: number; total: number; onChange: (offset: number) => void }) {
  if (total <= limit) return null
  return <div className="pagination"><small>{total ? `${Math.min(offset + 1, total)}–${Math.min(offset + limit, total)} из ${total}` : '0 записей'}</small><div className="row">
    <button className="button compact" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>Назад</button>
    <button className="button compact" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>Дальше</button>
  </div></div>
}
