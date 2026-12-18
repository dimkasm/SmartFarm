import { ArrowUpRight, ChevronRight, CircleUserRound, ClipboardList, LogOut, Palette, Send, Sprout } from 'lucide-react'
import { useEffect, useState } from 'react'
import { mutate } from '../api/client'
import { featuresPath } from '../api/features'
import type { Features } from '../api/features'
import { useAction, useResource } from '../api/hooks'
import { endSession } from '../api/session'
import { Badge, Link, Loading, Notice, PageTitle, Panel } from '../components/ui'

const telegramPath = '/profile/telegram'

const featureOptions = [
  { key: 'assistant_avatar', icon: Sprout, label: 'ИИ-аватар', description: 'Открывает раздел «Дежурный» и чат с аватаром в карточках зон.' },
  { key: 'ai_reports', icon: ClipboardList, label: 'ИИ-отчёты', description: 'Открывает раздел «Сводка» и разбор текущего состояния в отчётах.' },
  { key: 'telegram_bot', icon: Send, label: 'Telegram-бот', description: 'Выдаёт сводки и присылает критические события по подпискам. При выключении подписки ставятся на паузу.' },
] as const

type TelegramAccount = { chat_id: string; telegram_username: string | null }
type TelegramProfile = {
  bot_username: string | null
  account: TelegramAccount | null
  pending: { request_id: string; expires_at: string; account: TelegramAccount | null } | null
}

function accountLabel({ chat_id, telegram_username }: TelegramAccount) {
  return telegram_username ? `@${telegram_username}` : `Личный чат •••${chat_id.slice(-4)}`
}

function TelegramSettings() {
  const [link, setLink] = useState<{ url: string; expires_at: string }>()
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const resource = useResource<TelegramProfile>(telegramPath, link ? 2000 : undefined)
  const action = useAction()
  const { data } = resource
  const pendingAccount = data?.pending?.account

  useEffect(() => {
    if (!link) return
    const expires = setTimeout(() => setLink(undefined), Math.max(0, Date.parse(link.expires_at) - Date.now()))
    return () => clearTimeout(expires)
  }, [link])

  function createLink() {
    void action.run(async () => {
      const created = await mutate<{ url: string; expires_at: string }>(`${telegramPath}/link`, 'POST')
      resource.update((current) => ({ ...current, pending: null }))
      setLink(created)
      if (link) resource.refresh()
    })
  }

  function connect(requestId: string) {
    void action.run(async () => {
      const account = await mutate<TelegramAccount>(`${telegramPath}/confirm`, 'POST', { request_id: requestId })
      resource.update((current) => ({ ...current, account, pending: null }))
      setLink(undefined)
      resource.refresh()
    })
  }

  function disconnect() {
    void action.run(async () => {
      await mutate(telegramPath, 'DELETE')
      resource.update((current) => ({ ...current, account: null, pending: null }))
      setConfirmDisconnect(false)
      resource.refresh()
    })
  }

  return <Panel title="Telegram" className="profile-telegram"
    action={data?.account && <Badge tone="good">Подключён</Badge>}>
    {resource.loading && <Loading label="Проверяем подключение…" />}
    <Notice message={action.error ?? resource.error} retry={resource.error ? resource.refresh : undefined} />
    {data && (data.account ? <>
      <p className="profile-telegram-account"><Send size={18} aria-hidden="true" />{accountLabel(data.account)}</p>
      <div className="row">
        {data.bot_username && <a className="button" href={`https://t.me/${data.bot_username}`} target="_blank" rel="noopener noreferrer">
          Открыть бота <ArrowUpRight size={16} aria-hidden="true" />
        </a>}
        {!confirmDisconnect && <button className="button plain profile-logout" type="button" onClick={() => setConfirmDisconnect(true)}>
          Отключить
        </button>}
      </div>
      {confirmDisconnect && <div className="stack profile-telegram-confirm">
        <p>Подписки на уведомления в этом чате будут отключены.</p>
        <div className="row">
          <button className="button profile-logout" type="button" disabled={action.pending} onClick={disconnect}>Отключить Telegram</button>
          <button className="button plain" type="button" disabled={action.pending} onClick={() => setConfirmDisconnect(false)}>Отмена</button>
        </div>
      </div>}
    </> : !data.bot_username ? <p className="muted">Бот SmartFarm пока не настроен.</p> : <>
      <p className="muted">Получайте сводки и уведомления о критических событиях в личном чате.</p>
      {pendingAccount && data.pending ? <>
        <p className="profile-telegram-account"><Send size={18} aria-hidden="true" />{accountLabel(pendingAccount)}</p>
        <div className="row">
          <button className="button primary" type="button" disabled={action.pending}
            onClick={() => data.pending && connect(data.pending.request_id)}>Подтвердить подключение</button>
          <button className="button plain" type="button" disabled={action.pending} onClick={createLink}>Новая ссылка</button>
        </div>
      </> : <>
        <div className="row">
          {link && <a className="button primary" href={link.url} target="_blank" rel="noopener noreferrer">
            Открыть Telegram <ArrowUpRight size={16} aria-hidden="true" />
          </a>}
          <button className={link ? 'button plain' : 'button primary'} type="button"
            disabled={action.pending} onClick={createLink}>{link || data.pending ? 'Новая ссылка' : 'Подключить Telegram'}</button>
          {!link && data.pending && <button className="button" type="button" onClick={resource.refresh}>Проверить подключение</button>}
        </div>
        {link && <p className="muted" role="status">Нажмите «Начать» в Telegram и вернитесь сюда для подтверждения. Ссылка действует 10 минут.</p>}
      </>}
    </>)}
  </Panel>
}

export function Profile({ username, features }: { username: string; features: ReturnType<typeof useResource<Features>> }) {
  const [changes, setChanges] = useState<Partial<Features>>({})
  const [saved, setSaved] = useState(false)
  const action = useAction()
  const hasChanges = Object.keys(changes).length > 0

  function toggleFeature(feature: keyof Features, enabled: boolean) {
    action.clear()
    setSaved(false)
    setChanges((previous) => {
      const next = { ...previous }
      if (features.data?.[feature] === enabled) delete next[feature]
      else next[feature] = enabled
      return next
    })
  }

  function saveFeatures() {
    if (!hasChanges) return
    void action.run(async () => {
      const result = await mutate<Features>(featuresPath, 'PATCH', { changes })
      features.update(() => result)
      features.refresh()
      setChanges({})
      setSaved(true)
    })
  }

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
        {features.loading && <Loading label="Загрузка настроек…" />}
        <Notice message={action.error ?? features.error} retry={features.error ? features.refresh : undefined} />
        {features.data && <form className="profile-features" onSubmit={(event) => {
          event.preventDefault()
          saveFeatures()
        }}>
          {featureOptions.map(({ key, icon: Icon, label, description }) =>
            <label key={key} className="profile-feature">
              <span className="profile-feature-icon"><Icon size={18} aria-hidden="true" /></span>
              <span className="profile-feature-copy">
                <strong id={`feature-${key}`}>{label}</strong>
                <small id={`feature-${key}-description`}>{description}</small>
              </span>
              <input className="profile-switch" type="checkbox" role="switch" aria-labelledby={`feature-${key}`}
                aria-describedby={`feature-${key}-description`} checked={changes[key] ?? features.data?.[key] ?? false}
                disabled={action.pending} onChange={(event) => toggleFeature(key, event.currentTarget.checked)} />
            </label>)}
          <div className="profile-save row">
            <button type="submit" className="button primary" disabled={!hasChanges || action.pending}>
              {action.pending ? 'Сохраняем…' : 'Сохранить'}
            </button>
            <small className="muted" role="status">{saved ? 'Настройки сохранены' : hasChanges ? 'Есть несохранённые изменения' : ''}</small>
          </div>
        </form>}
      </Panel>
      {features.data?.telegram_bot && <TelegramSettings />}
      <Panel title="Сеанс">
        <button type="button" className="button profile-logout" onClick={() => endSession('logout')}>
          <LogOut size={17} aria-hidden="true" />Выйти
        </button>
      </Panel>
    </div>
  </>
}
