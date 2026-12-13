import { Check, CircleUserRound, Layers2, MapPinned, Menu, PanelLeftClose, PanelLeftOpen, Search, Sprout, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Farm } from '../api/types'
import { linkToFarm, sections } from '../workspaceRoutes'
import { isBoolean, usePreference } from '../preferences'
import { Link } from './ui'

type ObjectLink = { id: number; zone: string; house: string; farm: Farm }

export function WorkspaceNav({ path, current, farms, scope, active, starred, recent, username }: {
  path: string; current: string; farms: Farm[]; scope: string; active?: number; starred: number[]; recent: number[]; username: string
}) {
  const [collapsed, setCollapsed] = usePreference('smartfarm.nav.collapsed', false, isBoolean)
  const [mobilePath, setMobilePath] = useState<string>()
  const mobileOpen = mobilePath === path
  const desktopLabel = collapsed ? 'Развернуть панель' : 'Свернуть панель'
  const mobileToggle = useRef<HTMLButtonElement>(null)
  const drawer = useRef<HTMLDivElement>(null)
  const farmOptions = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!mobileOpen) return
    drawer.current?.querySelector<HTMLElement>('nav a')?.focus()
    function close(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMobilePath(undefined)
        mobileToggle.current?.focus()
      }
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [mobileOpen])

  const index = new Map<number, ObjectLink>()
  for (const farm of farms) for (const house of farm.greenhouses) for (const zone of house.zones) {
    index.set(zone.id, { id: zone.id, zone: zone.name, house: house.name, farm })
  }

  function shortcuts(ids: number[], title: string) {
    const items = ids.flatMap((id) => index.get(id) ?? []).slice(0, 3)
    if (!items.length) return null
    return <section className="nav-shortcuts" aria-label={title}>
      <h2>{title}</h2>
      {items.map(({ id, zone, house, farm }) => <Link key={id} href={linkToFarm(`/zones/${id}`, farm.id)} aria-current={path === `/zones/${id}` ? 'page' : undefined}>
        <span>{zone}</span><small>{farm.name} / {house}</small>
      </Link>)}
    </section>
  }

  return <aside className="work-nav" data-collapsed={collapsed} data-open={mobileOpen}>
    <div className="nav-brand">
      <Link href="/" className="wordmark" aria-label="SmartFarm"><span><Sprout size={24} strokeWidth={2} /></span><strong>SmartFarm</strong></Link>
      <button ref={mobileToggle} className="nav-toggle nav-mobile-toggle" type="button" aria-controls="smartfarm-nav" aria-expanded={mobileOpen} aria-label={mobileOpen ? 'Закрыть меню' : 'Открыть меню'}
        onClick={() => setMobilePath(mobileOpen ? undefined : path)}>{mobileOpen ? <X size={21} /> : <Menu size={21} />}</button>
    </div>
    <div className="nav-drawer" id="smartfarm-nav" ref={drawer}>
      <div className="nav-links">
        <button className="nav-command nav-farm-expand" type="button" aria-label="Выбрать ферму" title="Выбрать ферму"
          onClick={() => {
            setCollapsed(false)
            requestAnimationFrame(() => {
              const options = farmOptions.current
              const first = options?.querySelector<HTMLElement>('[aria-current]') ?? options?.querySelector('a')
              first?.focus()
            })
          }}><MapPinned size={20} aria-hidden="true" /></button>
        <div className="nav-farm-options" role="group" aria-label="Рабочая ферма" ref={farmOptions}>
          <h2>Рабочая ферма</h2>
          <div className="nav-farm-list">
            {[{ id: 'all', name: 'Все фермы' }, ...farms.map((farm) => ({ id: String(farm.id), name: farm.name }))].map(({ id, name }) => {
              const selected = id === scope
              const Icon = id === 'all' ? Layers2 : MapPinned
              return <Link key={id} href={farmSwitchHref(path, id)} aria-current={selected ? 'true' : undefined} title={name}
                onClick={() => {
                  if (mobileOpen) mobileToggle.current?.focus()
                  setMobilePath(undefined)
                }}>
                <Icon size={16} aria-hidden="true" /><span>{name}</span>{selected && <Check size={15} aria-hidden="true" />}
              </Link>
            })}
          </div>
        </div>
        <nav aria-label="Разделы SmartFarm">
          {sections.map(({ path: href, label, Icon }) => <Link key={href} href={href}
            onClick={() => setMobilePath(undefined)} title={label} aria-label={href === '/alerts' && active ? `События, активных: ${active}` : label} aria-current={current === href ? 'page' : undefined}>
            <Icon size={19} aria-hidden="true" /><span>{label}</span>{href === '/alerts' && !!active && <small>{active}</small>}
          </Link>)}
        </nav>
        <div className="nav-saved">
          {shortcuts(starred, 'Избранное')}
          {shortcuts(recent.filter((id) => !starred.includes(id)), 'Недавние зоны')}
        </div>
      </div>
      <div className="nav-utilities">
        <button className="nav-command nav-desktop-toggle" type="button" aria-controls="smartfarm-nav" aria-expanded={!collapsed}
          aria-label={desktopLabel} title={desktopLabel} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}<span>{desktopLabel}</span>
        </button>
        <Link href="/profile" className="nav-command nav-profile" aria-label="Профиль и настройки" title="Профиль и настройки"
          aria-current={current === '/profile' ? 'page' : current === '/appearance' ? 'location' : undefined}
          onClick={() => setMobilePath(undefined)}>
          <CircleUserRound size={20} aria-hidden="true" />
          <span className="nav-profile-text"><strong>{username}</strong><small>Профиль и настройки</small></span>
        </Link>
      </div>
    </div>
  </aside>
}

function farmSwitchHref(path: string, farm: string) {
  if (/^\/(?:zones|greenhouses)\//.test(path)) return `/farm?farm=${farm}`
  if (path.startsWith('/farms/')) return farm === 'all' ? '/farms?farm=all' : linkToFarm(`/farms/${farm}`, Number(farm))
  const search = new URLSearchParams(location.search)
  for (const key of ['house', 'page', 'event', 'zone', 'from', 'tab', 'crop', 'cropType']) search.delete(key)
  search.set('farm', farm)
  return `${path}?${search}`
}

export function WorkspaceBar({ farmName, demo }: { farmName?: string; demo: boolean }) {
  return <header className="workspace-bar">
    <div className="row workspace-context">
      {farmName && <span className="farm-context"><MapPinned size={17} aria-hidden="true" /><span>{farmName}</span></span>}
      {demo && <span className="demo-label">Данные демо</span>}
    </div>
    <Link href="/farm?find=1" className="button plain workspace-search" aria-label="Найти теплицу или зону"><Search size={17} /><span>Найти теплицу или зону</span></Link>
  </header>
}
