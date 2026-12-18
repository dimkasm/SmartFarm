export function currentLocation() {
  return location.pathname + location.search
}

export function subscribeLocation(callback: () => void) {
  window.addEventListener('popstate', callback)
  return () => window.removeEventListener('popstate', callback)
}

export function scopedHref(path: string) {
  if (!path.startsWith('/') || path.startsWith('//') || path === '/login') return path
  const farm = new URLSearchParams(location.search).get('farm')
  if (!farm) return path
  const target = new URL(path, location.origin)
  if (!target.searchParams.has('farm')) target.searchParams.set('farm', farm)
  return target.pathname + target.search + target.hash
}

export function navigate(path: string, replace = false) {
  if (currentLocation() + location.hash === path) return
  if (replace) history.replaceState(null, '', path)
  else history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function changeSearch(updates: Record<string, string>, replace = false, path = location.pathname) {
  const params = new URLSearchParams(location.search)
  for (const [key, value] of Object.entries(updates)) {
    if (value) params.set(key, value)
    else params.delete(key)
  }
  navigate(path + (params.size ? `?${params}` : ''), replace)
}

export function catalogReturn(search: URLSearchParams) {
  const from = search.get('from')
  return from?.startsWith('/farm?') ? from : '/farm'
}

export function linkFromCatalog(path: string, search: URLSearchParams) {
  return search.size ? `${path}?from=${encodeURIComponent(`/farm?${search}`)}` : path
}
