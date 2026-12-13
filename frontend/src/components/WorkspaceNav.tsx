import { ChevronDown, CircleUserRound, Menu, PanelLeftClose, PanelLeftOpen, Search, Sprout, Warehouse, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Farm } from '../api/types'
import { changeSearch } from '../navigation'
import { linkToFarm, sections } from '../workspaceRoutes'
import { isBoolean, usePreference } from '../preferences'
import { Link } from './ui'

type ObjectLink = { id: number; zone: string; house: string; farm: Farm }

export function WorkspaceNav({ path, current, farms, demo, active, starred, recent, username }: {
  path: string; current: string; farms: Farm[]; demo: boolean; active?: number; starred: number[]; recent: number[]; username: string
}) {
  const [collapsed, setCollapsed] = usePreference('smartfarm.nav.collapsed', false, isBoolean)
  const [mobilePath, setMobilePath] = useState<string>()
  const mobileOpen = mobilePath === path
  const desktopLabel = collapsed ? 'Развернуть панель' : 'Свернуть панель'
  const mobileToggle = useRef<HTMLButtonElement>(null)
  const drawer = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!mobileOpen) return
    drawer.current?.querySelector<HTMLElement>('a')?.focus()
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
      {items.map(({ id, zone, house, farm }) => <Link key={id} href={linkToFarm(`/zones/${id}`, farm.id, demo)} aria-current={path === `/zones/${id}` ? 'page' : undefined}>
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

export function FarmSelector({ farms, scope, demo }: { farms: Farm[]; scope: string; demo: boolean }) {
  if (!demo) return farms[0] ? <Link className="farm-context" href="/farm"><Warehouse size={18} />{farms[0].name}</Link> : null
  return <label className="farm-context farm-context-select">
    <Warehouse size={18} /><span className="sr-only">Рабочая ферма</span>
    <select value={scope} onChange={(event) => {
      const current = location.pathname
      const isObject = /^\/(?:zones|greenhouses)\//.test(current)
      changeSearch({ farm: event.target.value, house: '', page: '', event: '', zone: '', from: '', tab: '' }, false, isObject ? '/farm' : current)
    }}>
      <option value="all">Все фермы</option>
      {farms.map((farm) => <option key={farm.id} value={farm.id}>{farm.name}</option>)}
    </select>
    <ChevronDown size={13} className="farm-chevron" />
  </label>
}

export function WorkspaceBar({ farms, scope, demo }: { farms: Farm[]; scope: string; demo: boolean }) {
  return <header className="workspace-bar">
    <div className="row"><FarmSelector farms={farms} scope={scope} demo={demo} />{demo && <span className="demo-label">Данные демо</span>}</div>
    <Link href="/farm?find=1" className="button plain workspace-search"><Search size={17} />Найти теплицу или зону</Link>
  </header>
}
