import { Check, ChevronsUpDown, CircleUserRound, Layers2, MapPinned, Menu, PanelLeftClose, PanelLeftOpen, Search, Sprout, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Features } from '../api/features'
import type { Farm } from '../api/types'
import { searchMatches } from '../farmModel'
import { currentLocation } from '../navigation'
import { linkToFarm, sections } from '../workspaceRoutes'
import { isBoolean, usePreference } from '../preferences'
import { Link } from './ui'

type ObjectLink = { id: number; zone: string; house: string; farm: Farm }

export function WorkspaceNav({ path, current, farms, scope, active, starred, recent, username, features }: {
  path: string; current: string; farms: Farm[]; scope: string; active?: number; starred: number[]; recent: number[]; username: string; features?: Features
}) {
  const [collapsed, setCollapsed] = usePreference('smartfarm.nav.collapsed', false, isBoolean)
  const [mobilePath, setMobilePath] = useState<string>()
  const mobileOpen = mobilePath === path
  const desktopLabel = collapsed ? 'Развернуть панель' : 'Свернуть панель'
  const mobileToggle = useRef<HTMLButtonElement>(null)
  const drawer = useRef<HTMLDivElement>(null)
  const farmTrigger = useRef<HTMLButtonElement>(null)
  const farmMenu = useRef<HTMLDivElement>(null)
  const farmSearch = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const currentFarm = farms.find((farm) => String(farm.id) === scope)
  const farmLabel = (scope === 'all' ? 'Все фермы' : currentFarm?.name) ?? 'Выбрать ферму'
  const matches = farms.filter((farm) => searchMatches(query, farm.name))
  const switchHref = (id: string) => id === scope ? currentLocation() : farmSwitchHref(path, id)

  useEffect(() => {
    const menu = farmMenu.current
    function onToggle() {
      if (!menu?.matches(':popover-open')) setQuery('')
      else if (!matchMedia('(pointer: coarse)').matches) farmSearch.current?.focus()
    }
    menu?.addEventListener('toggle', onToggle)
    return () => menu?.removeEventListener('toggle', onToggle)
  }, [])

  useEffect(() => {
    farmMenu.current?.hidePopover?.()
  }, [path, scope])

  useEffect(() => {
    if (!mobileOpen) return
    drawer.current?.querySelector<HTMLElement>('nav a')?.focus()
    function close(event: KeyboardEvent) {
      const menu = farmMenu.current
      if (event.key === 'Escape' && !(menu?.hidePopover && menu.matches(':popover-open'))) {
        setMobilePath(undefined)
        mobileToggle.current?.focus()
      }
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [mobileOpen])

  function chooseFarm() {
    farmMenu.current?.hidePopover?.()
    if (mobileOpen) mobileToggle.current?.focus()
    setMobilePath(undefined)
  }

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
        onClick={() => {
          farmMenu.current?.hidePopover?.()
          setMobilePath(mobileOpen ? undefined : path)
        }}>{mobileOpen ? <X size={21} /> : <Menu size={21} />}</button>
    </div>
    <div className="nav-drawer" id="smartfarm-nav" ref={drawer}>
      <div className="nav-links">
        <button ref={farmTrigger} className="farm-switcher-trigger" type="button" popoverTarget="workspace-farms" aria-label={`Выбрать ферму · ${farmLabel}`}>
          <span className="farm-switcher-icon" aria-hidden="true">{scope === 'all' ? <Layers2 size={17} /> : <MapPinned size={17} />}</span>
          <span className="farm-switcher-label"><small>Рабочая ферма</small><strong>{farmLabel}</strong></span>
          <ChevronsUpDown className="farm-switcher-chevron" size={15} aria-hidden="true" />
        </button>
        <div id="workspace-farms" className="farm-switcher-menu" popover="auto" role="group" aria-label="Рабочая ферма" ref={farmMenu}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            farmMenu.current?.hidePopover()
            farmTrigger.current?.focus()
          }}>
          <span className="catalog-search farm-switcher-search"><Search size={16} aria-hidden="true" />
            <input ref={farmSearch} type="search" aria-label="Найти ферму" placeholder="Найти ферму" value={query} onChange={(event) => setQuery(event.target.value)} />
          </span>
          <Link className="farm-switcher-all" href={switchHref('all')} aria-current={scope === 'all' ? 'true' : undefined} onClick={chooseFarm}>
            <span><Layers2 size={16} aria-hidden="true" />Все фермы</span>{scope === 'all' && <Check size={16} aria-hidden="true" />}
          </Link>
          <div className="nav-farm-list">
            {matches.map(({ id, name }) => {
              const selected = String(id) === scope
              return <Link key={id} href={switchHref(String(id))} aria-current={selected ? 'true' : undefined} onClick={chooseFarm}>
                <span>{name}</span>{selected && <Check size={16} aria-hidden="true" />}
              </Link>
            })}
            {!matches.length && <p className="farm-switcher-empty" role="status">{query.trim() ? 'Фермы не найдены' : 'Ферм пока нет'}</p>}
          </div>
        </div>
        <nav aria-label="Разделы SmartFarm">
          {sections.filter(({ feature }) => !feature || features?.[feature]).map(({ path: href, label, Icon }) => <Link key={href} href={href}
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
