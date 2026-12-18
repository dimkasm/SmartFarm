import { useLayoutEffect, useRef } from 'react'

type Point = [x: number, y: number]
const artWidth = 760
const artHeight = 570

export function GreenhouseIllustration() {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const draw = () => {
      const bounds = canvas.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(bounds.width * ratio)
      canvas.height = Math.round(bounds.height * ratio)
      const scale = Math.min(canvas.width / artWidth, canvas.height / artHeight)
      context.setTransform(scale, 0, 0, scale, (canvas.width - artWidth * scale) / 2, (canvas.height - artHeight * scale) / 2)
      const styles = getComputedStyle(canvas)
      drawGreenhouse(context, (token) => styles.getPropertyValue(token).trim())
    }

    const layout = new ResizeObserver(draw)
    const theme = new MutationObserver(draw)
    layout.observe(canvas)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
    draw()
    return () => { layout.disconnect(); theme.disconnect() }
  }, [])

  return <figure className="login-visual">
    <div className="login-illustration">
      <canvas ref={ref} width={artWidth} height={artHeight} aria-hidden="true" />
    </div>
  </figure>
}

function drawGreenhouse(context: CanvasRenderingContext2D, color: (token: string) => string) {
  const frame = color('--scene-frame')
  const fine = color('--scene-fine')
  const earth = color('--scene-earth')
  const path = color('--scene-path')
  const glass = color('--scene-glass')
  const foliage = color('--scene-foliage')
  const foliageLight = color('--scene-foliage-light')
  const width = 352
  const depth = 370
  const wall = 115
  const ridge = 196

  function project(x: number, y: number, z = 0): Point {
    return [88 + .95 * x + .59 * y, 381 + .33 * x - .47 * y - z]
  }
  function line(points: Point[], stroke: string, thickness = 1, fill?: string) {
    context.beginPath()
    context.moveTo(...points[0])
    for (const point of points.slice(1)) context.lineTo(...point)
    if (fill) {
      context.closePath()
      context.fillStyle = fill
      context.fill()
    }
    context.lineWidth = thickness
    context.strokeStyle = stroke
    context.stroke()
  }
  function floor(x: number, y: number, w: number, d: number, fill: string, z = 0) {
    line([project(x, y, z), project(x + w, y, z), project(x + w, y + d, z), project(x, y + d, z)], fine, .85, fill)
  }
  function leaf(base: Point, length: number, direction: number, shade: string) {
    const [x, y] = base
    const dx = direction * length * .64
    context.beginPath()
    context.moveTo(x, y)
    context.quadraticCurveTo(x + dx * .12, y - length * .68, x + dx, y - length)
    context.quadraticCurveTo(x + dx * .94, y - length * .23, x, y)
    context.fillStyle = shade
    context.fill()
    context.strokeStyle = frame
    context.lineWidth = .55
    context.stroke()
  }

  context.lineJoin = 'round'
  context.lineCap = 'round'

  // Keep the outside paving and planting beds in one projection.
  floor(-35, -30, width + 76, depth + 61, path, -8)
  for (let x = -26; x <= width + 23; x += 16) {
    line([project(x, -25, -8), project(x - 9, -11, -8)], fine, .75)
  }
  for (let y = -15; y <= depth + 18; y += 14) {
    line([project(width + 8, y, -8), project(width + 32, y + 3, -8)], fine, .75)
  }
  floor(0, 0, width, depth, glass)
  floor(145, 0, 61, depth, path)
  for (let y = 11; y < depth; y += 12) line([project(147, y), project(204, y)], fine, .62)

  line([project(0, depth), project(0, depth, wall), project(width / 2, depth, ridge),
    project(width, depth, wall), project(width, depth), project(0, depth)], fine, 1.4)
  for (const x of [68, 128, 222, 282]) line([project(x, depth), project(x, depth, wall)], fine, .95)

  for (const [bed, x] of [19, 84, 220, 284].entries()) {
    const y = 25
    const w = 50
    const d = 316
    line([project(x, y), project(x + w, y), project(x + w, y, 8), project(x, y, 8)], fine, .9, earth)
    line([project(x + w, y), project(x + w, y + d), project(x + w, y + d, 8), project(x + w, y, 8)], fine, .9, earth)
    floor(x, y, w, d, earth, 8)
    for (const shift of [13, 36]) {
      line([project(x + shift, y + 5, 9), project(x + shift, y + d - 8, 9)], fine, .68)
      for (let j = 0; j < 11; j++) {
        const stem = project(x + shift, y + d - 15 - j * 27, 8)
        const height = 11 + ((bed * 7 + shift + j * 11) % 8)
        const tip: Point = [stem[0] + (j % 3) - 1, stem[1] - height]
        line([stem, tip], frame, .74)
        leaf([tip[0], tip[1] + 4], height * .78, -1, foliage)
        leaf([tip[0], tip[1] + 2], height * .66, 1, foliageLight)
      }
    }
  }

  line([project(width, 0), project(width, depth), project(width, depth, wall), project(width, 0, wall)], frame, 1.3, glass)
  for (const y of [74, 148, 222, 296, depth]) {
    line([project(width, y), project(width, y, wall), project(width / 2, y, ridge)], fine, 1.15)
    line([project(0, y, wall), project(0, y)], fine, .95)
  }

  // Open the left roof plane and draw the glazed half above the beds.
  line([project(width / 2, 0, ridge), project(width / 2, depth, ridge),
    project(width, depth, wall), project(width, 0, wall)], frame, 1.75, glass)
  for (const y of [74, 148, 222, 296]) {
    line([project(width / 2, y, ridge), project(width, y, wall)], fine, 1.1)
  }
  for (const [x, z] of [[225, 174], [278, 149], [326, 127]]) {
    line([project(x, 0, z), project(x, depth, z)], fine, .9)
  }
  context.setLineDash([6, 6])
  line([project(0, 0, wall), project(0, depth, wall), project(width / 2, depth, ridge)], fine, 1.1)
  context.setLineDash([])
  line([project(0, 0), project(0, 0, wall), project(width / 2, 0, ridge), project(width, 0, wall),
    project(width, 0), project(209, 0)], frame, 1.95)
  line([project(141, 0), project(0, 0)], frame, 1.95)
  line([project(0, 0, wall), project(width, 0, wall)], frame, 1.5)
  for (const x of [70, 141, 209, 281]) line([project(x, 0), project(x, 0, wall)], frame, 1.4)
  line([project(141, 0, 92), project(209, 0, 92)], frame, 1.2)
  line([project(141, 0), project(124, -22), project(191, -22), project(209, 0)], fine, .85, path)

}
