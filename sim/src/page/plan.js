// Desenha o mundo simulado visto de cima: serve de cenário atrás da NUI, de captura do jogo e de planta na
// janela do fxpilot (ui/src/SimSlot.tsx).

const COLORS = { ped: '#e8e4dc', player: '#f78135', vehicle: '#6db3f2', object: '#9a8f80', blip: '#ffd166' }

// As fontes da janela do fxpilot; fora dela valem as do sistema.
const UI = 'Nunito, "Segoe UI", system-ui, sans-serif'
const MONO = '"Geist Mono", ui-monospace, Consolas, monospace'

// Onde um ponto do mundo cai no mapa desenhado, em pixels do nível 0 (um quadro de 256 px com tudo).
const CITY = { x: 117.3, y: 172.8, perX: 0.02072, perY: 0.0205, tile: 256, maxZoom: 5, sea: '#0fa8d2' }

// A ilha no mundo, em metros, com uma folga: o resto do quadro é mar.
const ISLAND = { left: -4000, right: 4700, bottom: -3900, top: 7500 }

/** A ilha inteira: o centro dela no mundo e a escala em que cabe em `width` x `height` pixels. */
export function wholeCity(width, height) {
  const { left, right, bottom, top } = ISLAND
  return { x: (left + right) / 2, y: (bottom + top) / 2, scale: Math.min(width / (right - left), height / (top - bottom)) }
}

/** O mapa desenhado por baixo de tudo. Quadro que ainda não chegou é coberto pelo do nível de cima. */
function drawCity(g, tile, X, Y, scale) {
  const { width, height } = g.canvas
  const zoom = Math.max(0, Math.min(CITY.maxZoom, Math.ceil(Math.log2(scale / CITY.perX))))
  const count = 2 ** zoom
  const left = (i) => Math.round(X(((i / count) * CITY.tile - CITY.x) / CITY.perX))
  const top = (i) => Math.round(Y((CITY.y - (i / count) * CITY.tile) / CITY.perY))
  g.imageSmoothingQuality = 'high'
  g.fillStyle = CITY.sea
  g.fillRect(0, 0, width, height)
  for (let y = 0; y < count; y++) {
    if (top(y + 1) < 0 || top(y) > height) continue
    for (let x = 0; x < count; x++) {
      if (left(x + 1) < 0 || left(x) > width) continue
      for (let up = 0; up <= zoom; up++) {
        const image = tile(zoom - up, x >> up, y >> up)
        if (!image) continue
        const part = CITY.tile / 2 ** up
        const at = (i) => (i % 2 ** up) * part
        g.drawImage(image, at(x), at(y), part, part, left(x), top(y), left(x + 1) - left(x), top(y + 1) - top(y))
        break
      }
    }
  }
}

/**
 * @param {CanvasRenderingContext2D} g
 * @param {{ x: number, y: number, z: number, heading: number, client: number, entities: any[], blips: any[], walls: number[], floors: number[], map: boolean }} world
 * @param {number} scale pixels por metro
 * @param {{ x: number, y: number }} center ponto do mundo no meio do desenho
 * @param {(zoom: number, x: number, y: number) => ImageBitmap | undefined} [tile] quadros do mapa desenhado de Los Santos, se houver
 * @param {number} [ratio] pixels do canvas por pixel da tela, para os textos não encolherem em tela com escala
 */
export function drawWorld(g, world, scale, center = world, tile, ratio = 1) {
  const { width, height } = g.canvas
  const feet = world.z - 1
  const X = (x) => width / 2 + (x - center.x) * scale
  const Y = (y) => height / 2 - (y - center.y) * scale
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.fillStyle = '#14161a'
  g.fillRect(0, 0, width, height)
  // Sem nem o quadro do mapa inteiro (offline), fica o fundo escuro de sempre.
  const city = !!tile?.(0, 0, 0)
  if (city) drawCity(g, tile, X, Y, scale)
  const ink = city ? '30,34,40' : '255,255,255'

  // De baixo para cima: o chão mais alto cobre o de baixo.
  const floors = []
  for (let i = 0; i < world.floors.length; i += 7) floors.push(i)
  floors.sort((a, b) => world.floors[a + 6] - world.floors[b + 6])
  for (const i of floors) {
    const f = world.floors
    const rise = Math.max(-6, Math.min(1.2, f[i + 6] - feet))
    g.fillStyle = g.strokeStyle = `hsl(28 9% ${Math.round((city ? 62 : 31) + rise * 3.2)}%)`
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

  g.strokeStyle = city ? '#4a433a' : '#d9d2c5'
  g.lineWidth = Math.max(1.5, scale * 0.08)
  g.lineCap = 'round'
  g.beginPath()
  for (let i = 0; i < world.walls.length; i += 4) {
    g.moveTo(X(world.walls[i]), Y(world.walls[i + 1]))
    g.lineTo(X(world.walls[i + 2]), Y(world.walls[i + 3]))
  }
  g.stroke()

  // Grade: diz a escala, e é tudo o que há onde nenhuma resource traz mapa.
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => s * scale >= 60 * ratio) ?? 2000
  g.font = `${11 * ratio}px ${MONO}`
  g.lineWidth = 1
  for (let x = Math.ceil((center.x - width / 2 / scale) / step) * step; X(x) < width; x += step) {
    g.fillStyle = `rgba(${ink},.07)`
    g.fillRect(Math.round(X(x)), 0, 1, height)
    g.fillStyle = `rgba(${ink},${city ? 0.75 : 0.45})`
    g.fillText(String(x), X(x) + 4 * ratio, height - 6 * ratio)
  }
  for (let y = Math.ceil((center.y - height / 2 / scale) / step) * step; Y(y) > 0; y += step) {
    g.fillStyle = `rgba(${ink},.07)`
    g.fillRect(0, Math.round(Y(y)), width, 1)
    g.fillStyle = `rgba(${ink},${city ? 0.75 : 0.45})`
    g.fillText(String(y), 4 * ratio, Y(y) - 4 * ratio)
  }

  const placed = []
  const label = (text, x, y, color) => {
    if (!text) return
    g.font = `600 ${12 * ratio}px ${UI}`
    const half = g.measureText(text).width / 2
    // Nome em cima de nome (o jogador e o veículo dele): o segundo sobe uma linha.
    const line = 15 * ratio
    for (let i = 0; i < placed.length; i++) {
      const other = placed[i]
      if (Math.abs(other.x - x) >= other.half + half || Math.abs(other.y - y) >= line) continue
      y = other.y - line
      i = -1
    }
    placed.push({ x, y, half })
    g.textAlign = 'center'
    g.lineWidth = 3 * ratio
    g.lineJoin = 'round'
    g.strokeStyle = 'rgba(13,15,20,.85)'
    g.strokeText(text, x, y)
    g.fillStyle = color
    g.fillText(text, x, y)
    g.textAlign = 'left'
  }
  // Vista de longe, a cidade inteira cabe na tela: só o essencial tem nome.
  const far = scale < 0.4 * ratio
  for (const blip of world.blips) {
    g.strokeStyle = COLORS.blip
    g.lineWidth = 2 * ratio
    g.beginPath()
    g.arc(X(blip.x), Y(blip.y), (far ? 4 : 6) * ratio, 0, 7)
    g.fillStyle = 'rgba(12,13,16,.7)'
    g.fill()
    g.stroke()
    if (!far) label(blip.name, X(blip.x), Y(blip.y) - 11 * ratio, COLORS.blip)
  }
  for (const entity of world.entities) {
    const [x, y] = [X(entity.x), Y(entity.y)]
    const [w, l] = entity.type === 'vehicle' ? [2, 4.6] : entity.type === 'object' ? [0.6, 0.6] : [0.7, 0.7]
    g.save()
    g.translate(x, y)
    g.rotate((-entity.heading * Math.PI) / 180)
    g.fillStyle = COLORS[entity.type]
    if (entity.type === 'ped') {
      const r = Math.max(5 * ratio, 0.45 * scale)
      if (entity.self) g.fillStyle = COLORS.player
      g.beginPath()
      g.moveTo(0, -r * 1.5)
      g.lineTo(r, r)
      g.lineTo(0, r * 0.5)
      g.lineTo(-r, r)
      g.closePath()
      g.fill()
    } else g.fillRect((-w / 2) * scale, (-l / 2) * scale, Math.max(4 * ratio, w * scale), Math.max(4 * ratio, l * scale))
    g.restore()
    if (!far || entity.type === 'ped') label(entity.name, x, y - Math.max(12 * ratio, scale * 1.1), entity.self ? COLORS.player : '#fff')
  }
}

/** A posição do jogador num cartão no canto, para as capturas. A janela do fxpilot mostra a dela em HTML. */
export function drawStatus(g, world) {
  const parts = [
    ['X', world.x.toFixed(2)],
    ['Y', world.y.toFixed(2)],
    ['Z', world.z.toFixed(2)],
    ['H', `${world.heading.toFixed(0)}°`],
  ].flatMap(([name, value]) => [[name, '#98a2a6', 6], [value, '#eef1ef', 16]])
  parts.push([world.map ? 'simulated' : 'simulated, no collision here', COLORS.player, 0])
  g.font = `12px ${MONO}`
  const width = parts.reduce((sum, [text, , gap]) => sum + g.measureText(text).width + gap, 0)
  g.beginPath()
  g.roundRect(10.5, 10.5, width + 24, 30, 10)
  g.fillStyle = 'rgba(19,24,33,.92)'
  g.fill()
  g.strokeStyle = 'rgba(255,255,255,.15)'
  g.lineWidth = 1
  g.stroke()
  let x = 22.5
  for (const [text, color, gap] of parts) {
    g.fillStyle = color
    g.fillText(text, x, 30)
    x += g.measureText(text).width + gap
  }
}
