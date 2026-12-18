import { useCallback, useState } from 'react'

export function usePreference<T>(key: string, fallback: T, isValid: (value: unknown) => value is T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const previous: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
      return isValid(previous) ? previous : fallback
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error
      return fallback
    }
  })

  const save = useCallback((next: T) => {
    setValue(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
    }
  }, [key])

  return [value, save] as const
}

export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
export const isIdList = (value: unknown): value is number[] => Array.isArray(value) && value.every(Number.isSafeInteger)
