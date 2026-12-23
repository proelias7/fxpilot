// Desenha o mundo simulado visto de cima: serve de cenário atrás da NUI, de captura do jogo e de planta na
// janela do fxpilot (ui/src/SimSlot.tsx).

const COLORS = { ped: '#e8e4dc', player: '#f78135', vehicle: '#6db3f2', object: '#9a8f80', blip: '#ffd166' }

/**
 * @param {CanvasRenderingContext2D} g
 * @param {{ x: number, y: number, z: number, heading: number, client: number, entities: any[], blips: any[], walls: number[], floors: number[], map: boolean }} world
 * @param {number} scale pixels por metro
 * @param {{ x: number, y: number }} center ponto do mundo no meio do desenho
 */
export function drawWorld(g, world, scale, center = world) {
  const { width, height } = g.canvas
  const feet = world.z - 1
  const X = (x) => width / 2 + (x - center.x) * scale
  const Y = (y) => height / 2 - (y - center.y) * scale
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.fillStyle = '#14161a'
  g.fillRect(0, 0, width, height)

  // De baixo para cima: o chão mais alto cobre o de baixo.
  const floors = []
  for (let i = 0; i < world.floors.length; i += 7) floors.push(i)
  floors.sort((a, b) => world.floors[a + 6] - world.floors[b + 6])
  for (const i of floors) {
    const f = world.floors
    const rise = Math.max(-6, Math.min(1.2, f[i + 6] - feet))
    g.fillStyle = g.strokeStyle = `hsl(28 9% ${Math.round(31 + rise * 3.2)}%)`
    g.beginPath()
    g.moveTo(X(f[i]), Y(f[i + 1]))
    g.lineTo(X(f[i + 2]), Y(f[i + 3]))
    g.lineTo(X(f[i + 4]), Y(f[i + 5]))
    g.closePath()
    g.fill()
    // Fecha a fresta do antialiasing entre triângulos vizinhos.
    g.lineWidth = 0.6
    g.stroke()
  }

  g.strokeStyle = '#d9d2c5'
  g.lineWidth = Math.max(1.5, scale * 0.08)
  g.lineCap = 'round'
  g.beginPath()
  for (let i = 0; i < world.walls.length; i += 4) {
    g.moveTo(X(world.walls[i]), Y(world.walls[i + 1]))
    g.lineTo(X(world.walls[i + 2]), Y(world.walls[i + 3]))
  }
  g.stroke()

  // Grade: diz a escala, e é tudo o que há onde nenhuma resource traz mapa.
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => s * scale >= 60) ?? 2000
  g.font = '11px ui-monospace, Consolas, monospace'
  g.lineWidth = 1
  for (let x = Math.ceil((center.x - width / 2 / scale) / step) * step; X(x) < width; x += step) {
    g.fillStyle = 'rgba(255,255,255,.07)'
    g.fillRect(Math.round(X(x)), 0, 1, height)
    g.fillStyle = 'rgba(255,255,255,.45)'
    g.fillText(String(x), X(x) + 4, height - 6)
  }
  for (let y = Math.ceil((center.y - height / 2 / scale) / step) * step; Y(y) > 0; y += step) {
    g.fillStyle = 'rgba(255,255,255,.07)'
    g.fillRect(0, Math.round(Y(y)), width, 1)
    g.fillStyle = 'rgba(255,255,255,.45)'
    g.fillText(String(y), 4, Y(y) - 4)
  }

  const label = (text, x, y, color) => {
    if (!text) return
    g.font = '12px system-ui, sans-serif'
    g.textAlign = 'center'
    g.lineWidth = 3
    g.strokeStyle = 'rgba(12,13,16,.85)'
    g.strokeText(text, x, y)
    g.fillStyle = color
    g.fillText(text, x, y)
    g.textAlign = 'left'
  }
  for (const blip of world.blips) {
    g.strokeStyle = COLORS.blip
    g.lineWidth = 2
    g.beginPath()
    g.arc(X(blip.x), Y(blip.y), 6, 0, 7)
    g.stroke()
    label(blip.name, X(blip.x), Y(blip.y) - 11, COLORS.blip)
  }
  for (const entity of world.entities) {
    const [x, y] = [X(entity.x), Y(entity.y)]
    const [w, l] = entity.type === 'vehicle' ? [2, 4.6] : entity.type === 'object' ? [0.6, 0.6] : [0.7, 0.7]
    g.save()
    g.translate(x, y)
    g.rotate((-entity.heading * Math.PI) / 180)
    g.fillStyle = COLORS[entity.type]
    if (entity.type === 'ped') {
      const r = Math.max(5, 0.45 * scale)
      if (entity.self) g.fillStyle = COLORS.player
      g.beginPath()
      g.moveTo(0, -r * 1.5)
      g.lineTo(r, r)
      g.lineTo(0, r * 0.5)
      g.lineTo(-r, r)
      g.closePath()
      g.fill()
    } else g.fillRect((-w / 2) * scale, (-l / 2) * scale, Math.max(4, w * scale), Math.max(4, l * scale))
    g.restore()
    label(entity.name, x, y - Math.max(12, scale * 1.1), entity.self ? COLORS.player : '#fff')
  }

  g.font = '12px ui-monospace, Consolas, monospace'
  g.fillStyle = 'rgba(12,13,16,.7)'
  const line = `x ${world.x.toFixed(2)}  y ${world.y.toFixed(2)}  z ${world.z.toFixed(2)}  h ${world.heading.toFixed(0)}`
  const note = world.map ? 'simulated' : 'simulated, no map here'
  g.fillRect(8, 8, g.measureText(`${line}  ${note}`).width + 16, 24)
  g.fillStyle = '#fff'
  g.fillText(line, 16, 24)
  g.fillStyle = COLORS.player
  g.fillText(note, 16 + g.measureText(`${line}  `).width, 24)
}
