import { ArrowLeft, Check, Monitor, Moon, Sun } from 'lucide-react'
import { Link, PageTitle, Panel } from '../components/ui'
import { palettes, paletteStyle } from '../theme'
import type { useTheme } from '../theme'

export function Appearance({ theme }: { theme: ReturnType<typeof useTheme> }) {
  const modes = [{ id: 'system', name: 'Системная', Icon: Monitor }, { id: 'light', name: 'Светлая', Icon: Sun }, { id: 'dark', name: 'Тёмная', Icon: Moon }] as const
  return <>
    <Link href="/profile" className="back"><ArrowLeft size={16} />Профиль</Link>
    <PageTitle title="Оформление" description="Выбранная тема и палитра сохраняются в браузере." />
    <div className="stack">
      <Panel title="Тема">
        <div className="segments appearance-modes" role="group" aria-label="Тема">
          {modes.map(({ id, name, Icon }) => <button key={id} type="button" aria-pressed={theme.mode === id} onClick={() => theme.setMode(id)}><Icon size={16} />{name}</button>)}
        </div>
      </Panel>
      <Panel title="Палитры">
        <div className="palette-grid" role="group" aria-label="Палитра">
          {palettes.map((palette) => <button key={palette.id} className="palette-card" type="button" aria-pressed={palette.id === theme.paletteId} onClick={() => theme.setPalette(palette.id)}>
            <div className="palette-preview" style={paletteStyle(palette)} aria-hidden="true"><div className="palette-preview-nav"><i /><i /><i /></div><div className="palette-preview-content"><i /><span><i /><i /><i /></span></div></div>
            <span>{palette.name}{palette.id === theme.paletteId && <Check size={17} />}</span>
          </button>)}
        </div>
      </Panel>
    </div>
  </>
}
