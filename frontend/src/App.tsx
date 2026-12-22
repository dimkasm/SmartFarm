import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { dashboardPath, endpoint, isDemo } from './api/client'
import { featuresPath } from './api/features'
import type { Features } from './api/features'
import { expireSessionIfNeeded, getSession, startSession, subscribeSession } from './api/session'
import { useResource } from './api/hooks'
import type { Farm, Items, WorkspaceDashboard } from './api/types'
import { Alerts } from './pages/Alerts'
import { AssistantPage } from './pages/Assistant'
import { Dashboard } from './pages/Dashboard'
import { Login } from './pages/Login'
import { FarmPage } from './pages/Farm'
import { FarmsPage } from './pages/Farms'
import { Reports } from './pages/Reports'
import { ClimateArchive } from './pages/ClimateArchive'
import { ResourcesPage } from './pages/Resources'
import { ZonePage } from './pages/Zone'
import { Appearance } from './pages/Appearance'
import { Profile } from './pages/Profile'
import { Empty, Link, Loading, Notice, PageTitle, Panel } from './components/ui'
import { WorkspaceBar, WorkspaceNav } from './components/WorkspaceNav'
import { FarmBriefingPage } from './components/FarmBriefing'
import { linkToFarm, sections } from './workspaceRoutes'
import { changeSearch, currentLocation, navigate, subscribeLocation } from './navigation'
import { isIdList, usePreference } from './preferences'
import { useTheme } from './theme'

function returnPath(target: string) {
  const path = target.split('?')[0]
  return ['/profile', '/appearance'].includes(path) || sections.some((item) => item.path === path) || /^\/(?:zones|greenhouses|farms)\/\d+$/.test(path) ? target : '/'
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
  return <Workspace key={session.username} path={path === '/login' ? '/' : path} search={search} theme={theme} username={session.username} />
}

function Workspace({ path, search, theme, username }: { path: string; search: URLSearchParams; theme: ReturnType<typeof useTheme>; username: string }) {
  const farmResource = useResource<Items<Farm>>('/farms')
  const features = useResource<Features>(isDemo ? null : featuresPath)
  const refreshFeatures = features.refresh
  const farms = farmResource.data?.items ?? []
  const defaultFarm = farms[0]
  const zoneId = path.match(/^\/zones\/(\d+)$/)?.[1]
  const houseId = path.match(/^\/greenhouses\/(\d+)$/)?.[1]
  const farmId = path.match(/^\/farms\/(\d+)$/)?.[1]
  const farmDirectory = path === '/farms' || farmId !== undefined
  const objectFarm = farms.find((farm) => farm.greenhouses.some((house) => houseId
    ? house.id === Number(houseId) : zoneId && house.zones.some((zone) => zone.id === Number(zoneId))))
  const requested = search.get('farm')
  const scope = farmId ?? requested ?? (isDemo ? 'all' : defaultFarm ? String(defaultFarm.id) : '')
  const activeFarm = farms.find((farm) => String(farm.id) === scope)
  const settings = path === '/profile' || path === '/appearance' || path === '/farms'
  const redirectFarm = farmId && activeFarm && requested !== scope ? activeFarm.id
    : objectFarm && (scope === 'all' || (requested === null && activeFarm?.id !== objectFarm.id)) ? objectFarm.id : undefined
  const validScope = scope === 'all' || !!activeFarm
  const dashboard = useResource<WorkspaceDashboard>(
    settings || path === '/briefing' || path === '/assistant' || !validScope || redirectFarm !== undefined
      ? null : endpoint(dashboardPath, { farm: requested ?? undefined }), 2000,
  )
  const [starred, setStarred] = usePreference(`smartfarm.${isDemo ? 'demo' : 'api'}.starred`, [], isIdList)
  const [recent, setRecent] = usePreference(`smartfarm.${isDemo ? 'demo' : 'api'}.recent`, [], isIdList)

  useEffect(() => {
    if (redirectFarm !== undefined) changeSearch({ farm: String(redirectFarm) }, true)
  }, [redirectFarm])

  useEffect(() => {
    if (isDemo) return
    window.addEventListener('focus', refreshFeatures)
    return () => window.removeEventListener('focus', refreshFeatures)
  }, [refreshFeatures])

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
    <WorkspaceNav path={path} current={farmDirectory ? '/farms' : zoneId || houseId ? '/farm' : path} farms={farms} scope={scope}
      starred={starred} recent={recent} username={username} active={dashboard.data?.active_alert_count} features={features.data} />
    <div className="workspace">
      <WorkspaceBar farmName={activeFarm?.name ?? (scope === 'all' ? 'Все фермы' : undefined)} demo={isDemo} />
      <main id="main-content" tabIndex={-1} className="main">
        {(!settings || farmDirectory) && <Notice message={farmResource.error} retry={farmResource.refresh} stale={!!farms.length} />}
        {path === '/profile' ? <Profile username={username} features={features} />
          : path === '/appearance' ? <Appearance theme={theme} />
          : farmDirectory ? <FarmsPage key={farmId ?? 'directory'} farms={farms} farmId={farmId} scope={scope} loading={farmResource.loading}
            dashboard={dashboard.data} saved={(farm) => {
            farmResource.update(({ items }) => ({ items: [...items.filter((item) => item.id !== farm.id), farm].sort((a, b) => a.id - b.id) }))
            farmResource.refresh()
          }} />
          : farmResource.loading || redirectFarm !== undefined ? <Loading />
          : validScope ? <WorkspacePage key={requested ?? 'default'} dashboard={dashboard} path={path} search={search} zoneId={zoneId} houseId={houseId}
            farms={farms} activeFarm={activeFarm} defaultFarm={defaultFarm} scope={scope} features={features}
            refreshFarm={farmResource.refresh} starred={starred} toggleStar={toggleStar} recordZone={recordZone} />
          : farmResource.data ? <><PageTitle title="Ферма не найдена" /><Link className="button" href="/farms?farm=all">Выбрать ферму</Link></> : null}
      </main>
    </div>
  </div>
}

function WorkspacePage({ dashboard, path, search, zoneId, houseId, farms, activeFarm, defaultFarm, scope, features, refreshFarm, starred, toggleStar, recordZone }: {
  dashboard: ReturnType<typeof useResource<WorkspaceDashboard>>; path: string; search: URLSearchParams; zoneId?: string; houseId?: string; farms: Farm[]; activeFarm?: Farm;
  defaultFarm?: Farm; scope: string; features: ReturnType<typeof useResource<Features>>
  refreshFarm: () => void; starred: number[]; toggleStar: (id: number) => void; recordZone: (id: number) => void
}) {
  const data = dashboard.data
  const zones = data?.zones ?? []
  const sim = data?.simulation
  const allFarms = scope === 'all'
  const inScope = activeFarm ? [activeFarm] : farms
  const showBriefing = features.data?.ai_reports === true
  const showAssistant = features.data?.assistant_avatar === true
  const route = sections.find((section) => section.path === path)

  if (route?.feature && !features.data?.[route.feature]) {
    if (features.loading) return <Loading label="Загрузка настроек…" />
    if (features.error) return <Notice message={features.error} retry={features.refresh} />
    return <><PageTitle title={route.label} />
      <Panel title="Раздел выключен">
        <Link className="button" href="/profile">Открыть настройки</Link>
      </Panel></>
  }
  if (path === '/') return <Dashboard dashboard={dashboard} farms={inScope} allFarms={allFarms} showBriefing={showBriefing} showAssistant={showAssistant} />
  if (path === '/briefing') return <FarmBriefingPage farm={activeFarm} farms={farms} showAssistant={showAssistant} />
  if (path === '/assistant') return <AssistantPage key={activeFarm?.id ?? 'all'} farm={activeFarm} farms={farms} showBriefing={showBriefing} />
  if (path === '/farm' || houseId) return <FarmPage key={houseId ?? 'catalog'} farms={inScope} allFarms={allFarms} houseId={houseId ? Number(houseId) : undefined}
    dashboard={data} dashboardError={dashboard.error} loading={dashboard.loading && !inScope.some((farm) => farm.greenhouses.length)} search={search} refresh={() => { refreshFarm(); dashboard.refresh() }} />
  if (zoneId) {
    if (!allFarms) return <ZonePage key={zoneId} id={Number(zoneId)} simulatedAt={sim?.simulated_at} farm={activeFarm} starred={starred.includes(Number(zoneId))}
      toggleStar={toggleStar} recordZone={recordZone} details={search} refreshOverview={dashboard.refresh} showAssistant={showAssistant} />
    return <><PageTitle title="Зона не найдена" /><Link className="button" href="/farm">Открыть каталог</Link></>
  }
  if (path === '/alerts') return <Alerts key={search.get('event') ?? search.get('zone') ?? ''} zones={zones} farms={inScope} allFarms={allFarms} query={search} refreshOverview={dashboard.refresh} />
  if (path === '/resources' || path === '/reports') {
    const chooseFarm = <Panel title="Выберите ферму">
      <div className="row">{farms.map((farm) => <Link key={farm.id} href={linkToFarm(path, farm.id)} className="button">{farm.name}</Link>)}</div>
    </Panel>
    const notice = <Notice message={dashboard.error} retry={dashboard.refresh} stale={!!data} />
    if (path === '/resources') return allFarms ? <><PageTitle title="Ресурсы" />{chooseFarm}</>
      : <>{notice}<ResourcesPage farmId={activeFarm?.id} defaultFarmId={defaultFarm?.id} simulatedAt={sim?.simulated_at} zones={zones} refreshOverview={dashboard.refresh} /></>
    const archive = search.get('tab') === 'climate'
    return <>
      <PageTitle title="Отчёты" />
      <div className="tabs" role="group" aria-label="Источник отчёта">
        <button aria-pressed={!archive} onClick={() => changeSearch({ tab: '' })}>Симуляция</button>
        <button aria-pressed={archive} onClick={() => changeSearch({ tab: 'climate' })}>Климатический архив</button>
      </div>
      {archive ? <ClimateArchive /> : allFarms ? chooseFarm : <>{notice}
        <Reports farmId={activeFarm?.id} simulatedAt={sim?.simulated_at} zones={zones} showBriefing={showBriefing} /></>}
    </>
  }
  return <><PageTitle title="Страница не найдена" /><Empty title="Проверьте адрес" /><Link className="button" href={scope === 'all' ? '/?farm=all' : '/'}>Вернуться к обзору</Link></>
}
