import { useLayoutEffect } from 'react'
import { usePreference } from './preferences'

export const palettes = [
  { id: 'olive', name: 'Олива', hue: 72, saturation: 37, tint: 22 },
  { id: 'lichen', name: 'Лишайник', hue: 87, saturation: 28, tint: 17 },
  { id: 'sage', name: 'Шалфей', hue: 116, saturation: 18, tint: 13 },
  { id: 'khaki', name: 'Хаки', hue: 58, saturation: 29, tint: 24 },
  { id: 'reed', name: 'Камыш', hue: 47, saturation: 42, tint: 26 },
  { id: 'sand', name: 'Песок', hue: 39, saturation: 35, tint: 28 },
  { id: 'clay', name: 'Глина', hue: 22, saturation: 35, tint: 24 },
  { id: 'bark', name: 'Кора', hue: 29, saturation: 25, tint: 17 },
  { id: 'graphite', name: 'Графит', hue: 165, saturation: 12, tint: 8 },
  { id: 'peat', name: 'Торф', hue: 53, saturation: 16, tint: 14 },
] as const

type Palette = typeof palettes[number]
export type ThemeMode = 'system' | 'light' | 'dark'
const isMode = (value: unknown): value is ThemeMode => value === 'system' || value === 'light' || value === 'dark'
const isPalette = (value: unknown): value is Palette['id'] => palettes.some((palette) => palette.id === value)
export const paletteStyle = ({ hue, saturation, tint }: Palette) => ({ '--h': hue, '--s': `${saturation}%`, '--t': `${tint}%` }) as React.CSSProperties

export function useTheme() {
  const [mode, setMode] = usePreference<ThemeMode>('smartfarm.theme', 'system', isMode)
  const [paletteId, setPalette] = usePreference<Palette['id']>('smartfarm.palette', 'olive', isPalette)
  const palette = palettes.find((item) => item.id === paletteId) ?? palettes[0]

  useLayoutEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    function apply() {
      root.dataset.theme = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode
      for (const [key, value] of Object.entries(paletteStyle(palette))) root.style.setProperty(key, String(value))
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [mode, palette])

  return { mode, setMode, paletteId, setPalette }
}
