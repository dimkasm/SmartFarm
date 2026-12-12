import { Activity, Bell, ChartNoAxesCombined, Droplets, LayoutGrid, LogOut, Sprout, Warehouse } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { dashboardPath, isDemo } from './api/client'
import { endSession, expireSessionIfNeeded, getSession, startSession, subscribeSession } from './api/session'
import { useResource } from './api/hooks'
import type { DashboardData } from './api/types'
import { Alerts } from './pages/Alerts'
import { Dashboard } from './pages/Dashboard'
import { Login } from './pages/Login'
import { FarmPage } from './pages/Farm'
import { Reports } from './pages/Reports'
import { ResourcesPage } from './pages/Resources'
import { ZonePage } from './pages/Zone'
import { Badge, Empty, Link, Notice, PageTitle } from './components/ui'
import { date, time } from './format'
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
    </aside>
    <div className="workspace">
      <div className="topbar"><span className="top-title"><Warehouse size={16} />Учебная ферма</span><div className="row top-status">
        {isDemo && <Badge>Деморежим</Badge>}
        {sim && dashboard.error && <Badge tone="warn">Модельное время устарело</Badge>}
        {sim && <span className="model-clock"><Activity size={15} />{date(sim.simulated_at)} <b>{time(sim.simulated_at)} UTC</b></span>}
        <button className="button plain compact sign-out" onClick={() => endSession('logout')}><LogOut size={16} aria-hidden="true" />Выйти</button>
      </div></div>
      <main id="main-content" tabIndex={-1} className="main">
        {path !== '/' && !sim && <Notice message={dashboard.error} retry={dashboard.refresh} />}
        {page}
      </main>
    </div>
  </div>
}
