import { ChevronRight, CircleUserRound, LogOut, Palette } from 'lucide-react'
import { endSession } from '../api/session'
import { Link, PageTitle, Panel } from '../components/ui'

export function Profile({ username }: { username: string }) {
  return <>
    <PageTitle title="Профиль" />
    <div className="profile-layout stack">
      <Panel className="profile-identity">
        <CircleUserRound size={36} strokeWidth={1.6} aria-hidden="true" />
        <div><h2>{username}</h2><p className="muted">Оператор</p></div>
      </Panel>
      <Panel title="Настройки" className="profile-settings">
        <Link href="/appearance" className="profile-setting">
          <Palette size={19} aria-hidden="true" />
          <span><strong>Оформление</strong><small>Тема и палитра</small></span>
          <ChevronRight size={17} aria-hidden="true" />
        </Link>
      </Panel>
      <Panel title="Сеанс">
        <button type="button" className="button profile-logout" onClick={() => endSession('logout')}>
          <LogOut size={17} aria-hidden="true" />Выйти
        </button>
      </Panel>
    </div>
  </>
}
