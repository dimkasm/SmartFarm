export interface Period { from: string; to: string }
export function recentPeriod(now: string, hours = 24): Period {
  const timestamp = Date.parse(now)
  return {
    from: new Date(timestamp - hours * 3_600_000).toISOString(),
    to: new Date(Math.floor(timestamp / 60_000) * 60_000 + 60_000).toISOString(),
  }
}
