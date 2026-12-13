import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { dashboardPath, isDemo } from './api/client'
import { expireSessionIfNeeded, getSession, startSession, subscribeSession } from './api/session'
import { useResource } from './api/hooks'
import type { Farm, Items, WorkspaceDashboard } from './api/types'
import { Alerts } from './pages/Alerts'
import { Dashboard } from './pages/Dashboard'
import { Login } from './pages/Login'
import { FarmPage } from './pages/Farm'
import { Reports } from './pages/Reports'
import { ResourcesPage } from './pages/Resources'
import { ZonePage } from './pages/Zone'
import { Appearance } from './pages/Appearance'
import { Profile } from './pages/Profile'
import { Empty, Link, Notice, PageTitle, Panel } from './components/ui'
import { WorkspaceBar, WorkspaceNav } from './components/WorkspaceNav'
import { linkToFarm, sections } from './workspaceRoutes'
import { changeSearch, currentLocation, navigate, subscribeLocation } from './navigation'
import { isIdList, usePreference } from './preferences'
import { useTheme } from './theme'

function returnPath(target: string) {
  const path = target.split('?')[0]
  return path === '/profile' || path === '/appearance' || sections.some((item) => item.path === path) || /^\/(?:zones|greenhouses)\/\d+$/.test(path) ? target : '/'
}

export function App() {
  const url = useSyncExternalStore(subscribeLocation, currentLocation)
  const path = url.split('?')[0].replace(/\/$/, '') || '/'
  const session = useSyncExternalStore(subscribeSession, getSession)
  const destination = useRef(returnPath(url))
  const theme = useTheme()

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
      destination.current = returnPath(url)
      navigate('/login', true)
    }
  }, [path, url, session])

  if (session.status === 'signed-out') {
    const reason = session.reason === 'expired' || session.reason === 'rejected'
      ? 'Сеанс завершён. Войдите снова.' : undefined
    return <Login reason={reason} mode={theme.mode} onThemeChange={theme.setMode} onSuccess={(token, expiresIn, username) => {
      navigate(destination.current, true)
      startSession(token, expiresIn, username)
    }} />
  }

  const search = new URLSearchParams(url.split('?')[1])
  return <Workspace key={isDemo ? search.get('farm') ?? 'all' : 'api'} path={path === '/login' ? '/' : path} search={search} theme={theme} username={session.username} />
}

function Workspace({ path, search, theme, username }: { path: string; search: URLSearchParams; theme: ReturnType<typeof useTheme>; username: string }) {
  const liveFarm = useResource<Farm>(isDemo ? null : '/farm')
  const demoFarms = useResource<Items<Farm>>(isDemo ? '/farms' : null)
  const farms = isDemo ? demoFarms.data?.items ?? [] : liveFarm.data ? [liveFarm.data] : []
  const farmResource = isDemo ? demoFarms : liveFarm
  const zoneId = path.match(/^\/zones\/(\d+)$/)?.[1]
  const houseId = path.match(/^\/greenhouses\/(\d+)$/)?.[1]
  const objectFarm = farms.find((farm) => farm.greenhouses.some((house) => houseId
    ? house.id === Number(houseId) : zoneId && house.zones.some((zone) => zone.id === Number(zoneId))))
  const requested = search.get('farm') ?? 'all'
  const scope = isDemo ? requested : ''
  const activeFarm = isDemo ? farms.find((farm) => String(farm.id) === scope) : farms[0]
  const settings = path === '/profile' || path === '/appearance'
  const dashboard = useResource<WorkspaceDashboard>(settings ? null : dashboardPath, 2000)
  const [starred, setStarred] = usePreference(`smartfarm.${isDemo ? 'demo' : 'api'}.starred`, [], isIdList)
  const [recent, setRecent] = usePreference(`smartfarm.${isDemo ? 'demo' : 'api'}.recent`, [], isIdList)
  const redirectFarm = isDemo && farms.length && objectFarm && scope === 'all' ? objectFarm.id : undefined

  useEffect(() => {
    if (redirectFarm !== undefined) changeSearch({ farm: String(redirectFarm) }, true)
  }, [redirectFarm])

  useEffect(() => {
    window.scrollTo(0, 0)
    document.querySelector<HTMLElement>('#main-content')?.focus({ preventScroll: true })
  }, [path])

  const recordZone = useCallback((id: number) => {
    if (recent[0] !== id) setRecent([id, ...recent.filter((item) => item !== id)].slice(0, 12))
  }, [recent, setRecent])

  function toggleStar(id: number) {
    setStarred(starred.includes(id) ? starred.filter((item) => item !== id) : [id, ...starred])
  }

  return <div className="app work-app">
    <a className="skip" href="#main-content">Перейти к содержимому</a>
    <WorkspaceNav path={path} current={zoneId || houseId ? '/farm' : path} farms={farms} demo={isDemo}
      starred={starred} recent={recent} username={username} active={dashboard.data?.active_alert_count} />
    <div className="workspace">
      <WorkspaceBar farms={farms} scope={scope} demo={isDemo} />
      <main id="main-content" tabIndex={-1} className="main">
        {!settings && <Notice message={farmResource.error} retry={farmResource.refresh} stale={!!farms.length} />}
        {path === '/profile' ? <Profile username={username} /> : <WorkspacePage dashboard={dashboard} path={path} search={search} theme={theme} zoneId={zoneId} houseId={houseId}
          farms={farms} activeFarm={activeFarm} scope={scope} loadingFarm={farmResource.loading || redirectFarm !== undefined}
          refreshFarm={farmResource.refresh} starred={starred} toggleStar={toggleStar} recordZone={recordZone} />}
      </main>
    </div>
  </div>
}

function WorkspacePage({ dashboard, path, search, theme, zoneId, houseId, farms, activeFarm, scope, loadingFarm, refreshFarm, starred, toggleStar, recordZone }: {
  dashboard: ReturnType<typeof useResource<WorkspaceDashboard>>; path: string; search: URLSearchParams; theme: ReturnType<typeof useTheme>; zoneId?: string; houseId?: string; farms: Farm[]; activeFarm?: Farm;
  scope: string; loadingFarm: boolean; refreshFarm: () => void; starred: number[]; toggleStar: (id: number) => void; recordZone: (id: number) => void
}) {
  const data = dashboard.data
  const zones = data?.zones ?? []
  const sim = data?.simulation
  const allFarms = isDemo && !activeFarm
  const inScope = activeFarm ? [activeFarm] : farms

  if (path === '/appearance') return <Appearance theme={theme} />
  if (path === '/') return <Dashboard dashboard={dashboard} farms={inScope} demo={isDemo} allFarms={allFarms} />
  if (path === '/farm' || houseId) return <FarmPage key={houseId ?? 'catalog'} farms={inScope} allFarms={allFarms} demo={isDemo} houseId={houseId ? Number(houseId) : undefined}
    dashboard={data} dashboardError={dashboard.error} loading={loadingFarm} search={search} refresh={() => { refreshFarm(); dashboard.refresh() }} />
  if (zoneId && !(allFarms && loadingFarm)) {
    if (!allFarms) return <ZonePage key={zoneId} id={Number(zoneId)} simulatedAt={sim?.simulated_at} farm={activeFarm} starred={starred.includes(Number(zoneId))}
      toggleStar={toggleStar} recordZone={recordZone} selectedEvent={Number(search.get('event')) || undefined} refreshOverview={dashboard.refresh} />
    return <><PageTitle title="Зона не найдена" /><Link className="button" href="/farm">Открыть каталог</Link></>
  }
  if (zoneId) return null
  if (path === '/alerts') return <Alerts key={search.get('event') ?? search.get('zone') ?? ''} zones={zones} farms={inScope} demo={isDemo} query={search} refreshOverview={dashboard.refresh} />
  if (path === '/resources' || path === '/reports') {
    if (allFarms) return <>
      <PageTitle title={path === '/resources' ? 'Ресурсы' : 'Отчёты'} />
      <Panel title="Выберите ферму">
        <div className="row">{farms.map((farm) => <Link key={farm.id} href={linkToFarm(path, farm.id, true)} className="button">{farm.name}</Link>)}</div>
      </Panel>
    </>
    return <><Notice message={dashboard.error} retry={dashboard.refresh} stale={!!data} />
      {path === '/resources' ? <ResourcesPage farmId={activeFarm?.id} simulatedAt={sim?.simulated_at} zones={zones} refreshOverview={dashboard.refresh} />
      : <Reports simulatedAt={sim?.simulated_at} zones={zones} />}</>
  }
  return <><PageTitle title="Страница не найдена" /><Empty title="Проверьте адрес" /><Link className="button" href={scope === 'all' ? '/?farm=all' : '/'}>Вернуться к обзору</Link></>
}
