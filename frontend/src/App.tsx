import { Bell, ChartNoAxesCombined, ChevronRight, Droplets, LayoutGrid, LogOut, Sprout, Warehouse } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { dashboardPath } from './api/client'
import { endSession, expireSessionIfNeeded, getSession, startSession, subscribeSession } from './api/session'
import { useResource } from './api/hooks'
import type { DashboardData, ZoneOverview } from './api/types'
import { Alerts } from './pages/Alerts'
import { Dashboard } from './pages/Dashboard'
import { Login } from './pages/Login'
import { FarmPage } from './pages/Farm'
import { Reports } from './pages/Reports'
import { ResourcesPage } from './pages/Resources'
import { ZonePage } from './pages/Zone'
import { Empty, Link, Notice, PageTitle } from './components/ui'
import { number } from './format'
import { navigate } from './navigation'

const navigation = [
  { path: '/', label: 'Обзор', Icon: LayoutGrid },
  { path: '/farm', label: 'Ферма', Icon: Warehouse },
  { path: '/resources', label: 'Ресурсы', Icon: Droplets },
  { path: '/alerts', label: 'События', Icon: Bell },
  { path: '/reports', label: 'Отчёты', Icon: ChartNoAxesCombined },
]
function subscribe(callback: () => void) {
  window.addEventListener('popstate', callback)
  return () => window.removeEventListener('popstate', callback)
}
function getPath() { return location.pathname.replace(/\/$/, '') || '/' }

function returnPath(path: string) {
  return navigation.some((item) => item.path === path) || /^\/zones\/\d+$/.test(path) ? path : '/'
}

export function App() {
  const path = useSyncExternalStore(subscribe, getPath)
  const session = useSyncExternalStore(subscribeSession, getSession)
  const destination = useRef(returnPath(path))

  useEffect(() => {
    window.addEventListener('focus', expireSessionIfNeeded)
    document.addEventListener('visibilitychange', expireSessionIfNeeded)
    return () => {
      window.removeEventListener('focus', expireSessionIfNeeded)
      document.removeEventListener('visibilitychange', expireSessionIfNeeded)
    }
  }, [])

  useEffect(() => {
    if (session.status === 'signed-out' && path !== '/login') {
      destination.current = returnPath(path)
      navigate('/login', true)
    }
  }, [path, session])

  if (session.status === 'signed-out') {
    const reason = session.reason === 'expired' || session.reason === 'rejected'
      ? 'Сеанс завершён. Войдите снова.' : undefined
    return <Login reason={reason} onSuccess={(token, expiresIn) => {
      navigate(destination.current, true)
      startSession(token, expiresIn)
    }} />
  }

  return <Workspace path={path === '/login' ? '/' : path} />
}

function Workspace({ path }: { path: string }) {
  const dashboard = useResource<DashboardData>(dashboardPath, 2000)
  const zoneId = path.match(/^\/zones\/(\d+)$/)?.[1]
  const currentNav = zoneId ? '/farm' : path
  const sim = dashboard.data?.simulation
  const active = dashboard.data?.active_alert_count

  useEffect(() => {
    window.scrollTo(0, 0)
    document.querySelector<HTMLElement>('#main-content')?.focus({ preventScroll: true })
  }, [path])

  let page
  if (path === '/') page = <Dashboard dashboard={dashboard} />
  else if (path === '/farm') page = <FarmPage refreshOverview={dashboard.refresh} />
  else if (zoneId) page = <ZonePage key={zoneId} id={Number(zoneId)} simulatedAt={sim?.simulated_at} refreshOverview={dashboard.refresh} />
  else if (path === '/resources') page = <ResourcesPage simulatedAt={sim?.simulated_at} zones={dashboard.data?.zones ?? []} refreshOverview={dashboard.refresh} />
  else if (path === '/alerts') page = <Alerts zones={dashboard.data?.zones ?? []} refreshOverview={dashboard.refresh} />
  else if (path === '/reports') page = <Reports simulatedAt={sim?.simulated_at} zones={dashboard.data?.zones ?? []} />
  else page = <><PageTitle title="Страница не найдена" /><Empty title="Проверьте адрес" /><Link className="button" href="/">Вернуться к обзору</Link></>

  return <div className="app">
    <a className="skip" href="#main-content">Перейти к содержимому</a>
    <aside className="side">
      <Link href="/" className="wordmark" aria-label="SmartFarm"><span><Sprout size={24} strokeWidth={2} /></span><strong>SmartFarm</strong></Link>
      <nav aria-label="Разделы SmartFarm">
        {navigation.map(({ path: href, label, Icon }) => <Link key={href} href={href} aria-label={href === '/alerts' && active ? `События, активных: ${active}` : label} aria-current={currentNav === href ? 'page' : undefined}>
          <Icon size={19} aria-hidden="true" /><span>{label}</span>{href === '/alerts' && !!active && <small>{active}</small>}
        </Link>)}
      </nav>
      <ZoneShortcuts zones={dashboard.data?.zones ?? []} current={path} stale={!!dashboard.error} />
      <button className="sign-out" onClick={() => endSession('logout')} aria-label="Выйти"><LogOut size={17} aria-hidden="true" /><span>Выйти</span></button>
    </aside>
    <div className="workspace">
      <main id="main-content" tabIndex={-1} className="main">
        {path !== '/' && !sim && <Notice message={dashboard.error} retry={dashboard.refresh} />}
        {page}
      </main>
    </div>
  </div>
}

function ZoneShortcuts({ zones, current, stale }: { zones: ZoneOverview[]; current: string; stale: boolean }) {
  if (!zones.length) return null
  const houses = new Map<number, ZoneOverview[]>()
  for (const zone of zones) {
    const group = houses.get(zone.greenhouse_id) ?? []
    group.push(zone)
    houses.set(zone.greenhouse_id, group)
  }
  return <section className="side-zones" aria-label="Быстрый доступ к зонам">
    <Link href="/farm" className="side-zones-title">Теплицы <ChevronRight size={14} aria-hidden="true" /></Link>
    {stale && <small className="side-stale">Последние полученные данные</small>}
    {Array.from(houses.values(), (group) => <div className="side-house" key={group[0].greenhouse_id}>
      <small>{group[0].greenhouse_name}</small>
      <div className="side-zone-grid">{group.map((zone) => {
        const path = `/zones/${zone.id}`
        const sensor = zone.sensors.find(({ kind }) => kind === 'TEMP')
        const temperature = sensor && !sensor.is_stale && sensor.value !== null ? `${number(sensor.value, 1)}°` : '—'
        return <Link key={zone.id} href={path} aria-current={current === path ? 'page' : undefined}>
          <span>{zone.name}</span><b>{temperature}</b>
        </Link>
      })}</div>
    </div>)}
  </section>
}
