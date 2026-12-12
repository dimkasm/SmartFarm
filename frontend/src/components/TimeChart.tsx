import { useEffect, useRef } from 'react'
import type { Reading } from '../api/types'
import { number, time } from '../format'

export function TimeChart({ readings, low, high, target, unit, tone }: {
  readings: Reading[]; low: number; high: number; target?: number; unit: string; tone: 'wet' | 'warm'
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const first = readings[0]
  const last = readings[readings.length - 1]

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return

    const begin = Date.parse(first.measured_at)
    const duration = Date.parse(last.measured_at) - begin
    const accent = tone === 'wet' ? '#3d7755' : '#9a602b'
    const fill = tone === 'wet' ? '#e2efe4' : '#f5eadb'

    function draw(width: number, height: number) {
      if (!canvas || !context || width <= 0 || height <= 0) return
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      const inset = 25
      const plotBottom = height - 8
      const valueY = (value: number) => 8 + (high - value) / (high - low) * (plotBottom - 8)
      const timeX = (value: string) => duration === 0 ? (width + inset) / 2 : inset + (Date.parse(value) - begin) / duration * (width - inset - 7)

      context.font = '10px Onest Variable, sans-serif'
      context.textBaseline = 'middle'
      for (let index = 0; index < 3; index++) {
        const value = low + (high - low) * index / 2
        const y = valueY(value)
        context.fillStyle = '#637367'
        context.fillText(number(value, 0), 0, y)
        context.strokeStyle = '#e0e8df'
        context.beginPath()
        context.moveTo(inset, y)
        context.lineTo(width, y)
        context.stroke()
      }

      if (readings.length > 1) {
        context.beginPath()
        context.moveTo(timeX(first.measured_at), plotBottom)
        for (const point of readings) context.lineTo(timeX(point.measured_at), valueY(point.value))
        context.lineTo(timeX(last.measured_at), plotBottom)
        context.closePath()
        context.fillStyle = fill
        context.fill()

        context.beginPath()
        readings.forEach((point, index) => {
          const method = index ? 'lineTo' : 'moveTo'
          context[method](timeX(point.measured_at), valueY(point.value))
        })
        context.strokeStyle = accent
        context.lineWidth = 2
        context.stroke()
      }

      if (target !== undefined && target >= low && target <= high) {
        const y = valueY(target)
        context.setLineDash([4, 4])
        context.strokeStyle = '#7b8b7e'
        context.lineWidth = 1
        context.beginPath()
        context.moveTo(inset, y)
        context.lineTo(width, y)
        context.stroke()
        context.setLineDash([])
      }

      context.beginPath()
      context.arc(timeX(last.measured_at), valueY(last.value), 3.2, 0, 2 * Math.PI)
      context.fillStyle = accent
      context.fill()
    }

    const observer = new ResizeObserver(([entry]) => draw(entry.contentRect.width, entry.contentRect.height))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [first, last, readings, low, high, target, tone])

  const observed = readings.map((reading) => reading.value)
  return <>
    <canvas className="chart" ref={ref} role="img"
      aria-label={`История от ${time(first.measured_at)} до ${time(last.measured_at)} UTC. Диапазон от ${number(Math.min(...observed))} до ${number(Math.max(...observed))}${unit}.`} />
    <div className="row between chart-axis"><small>{time(first.measured_at)} UTC</small>
      {first.measured_at !== last.measured_at && <small>{time(last.measured_at)} UTC</small>}</div>
  </>
}
