type SessionEnd = 'expired' | 'rejected' | 'logout'
type SignedIn = {
  status: 'signed-in'
  token: string
  username: string
  expiresAt: number
  signal: AbortSignal
}
type Session = SignedIn | { status: 'signed-out'; reason?: SessionEnd }

let snapshot: Session = { status: 'signed-out' }
let controller: AbortController | undefined
let expiration: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export const getSession = () => snapshot

export function subscribeSession(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function startSession(token: string, seconds: number, username: string) {
  controller?.abort()
  clearTimeout(expiration)
  controller = new AbortController()
  const session: SignedIn = {
    status: 'signed-in', token, username, expiresAt: Date.now() + seconds * 1000, signal: controller.signal,
  }
  snapshot = session
  expiration = setTimeout(() => endSession('expired', session), seconds * 1000)
  notify()
}

export function endSession(reason: SessionEnd, expected?: SignedIn) {
  if (snapshot.status !== 'signed-in' || (expected && snapshot !== expected)) return
  snapshot = { status: 'signed-out', reason }
  clearTimeout(expiration)
  controller?.abort()
  controller = undefined
  notify()
}

export function expireSessionIfNeeded() {
  if (snapshot.status === 'signed-in' && snapshot.expiresAt <= Date.now()) {
    endSession('expired', snapshot)
  }
}
