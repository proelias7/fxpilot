// Desenha o mundo simulado visto de cima: é o que a janela mostra no lugar da câmera quando se escolhe o mapa.

const COLORS = { ped: '#e8e4dc', player: '#f78135', vehicle: '#4f8fcf', object: '#a8937a', edge: 'rgba(13,15,20,.8)' }

/** Metros de diferença de altura a partir dos quais algo está em outro andar. */
const STOREY = 2.5

const rgba = ([r, g, b, a], most = 1) => `rgba(${r},${g},${b},${Math.min(most, a / 255)})`

// As fontes da janela do fxpilot; fora dela valem as do sistema.
const UI = 'Nunito, "Segoe UI", system-ui, sans-serif'
const MONO = '"Geist Mono", ui-monospace, Consolas, monospace'

// Onde um ponto do mundo cai no mapa desenhado, em pixels do nível 0 (um quadro de 256 px com tudo).
export const CITY = { x: 117.3, y: 172.8, perX: 0.02072, perY: 0.0205, tile: 256, maxZoom: 5, sea: '#0fa8d2' }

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
 * @typedef {[number, number, number, number]} Color
 * @typedef {{ type: 'ped' | 'vehicle' | 'object', self: boolean, player: boolean, x: number, y: number, z: number, heading: number,
 *   box: number[], name: string, model: string, plate: string, hidden: boolean, dead: boolean, inside: boolean }} Entity
 * @typedef {{ kind: 'rect', x: number, y: number, w: number, h: number, color: Color }
 *   | { kind: 'text', x: number, y: number, text: string, scale: number, align: 'left' | 'center' | 'right', color: Color }} Hud
 * @typedef {{
 *   markers: { type: number, x: number, y: number, z: number, w: number, l: number, h: number, heading: number, color: Color }[],
 *   lines: [number, number, number, number, number, number, Color][],
 *   areas: { points: number[], rise?: number, color: Color }[],
 *   labels: { x: number, y: number, z: number, text: string, color: Color }[],
 *   hud: Hud[], help: string, notices: string[],
 * }} Drawn
 * @typedef {{ at: number[], walls: number[], floors: number[] }} Plan
 * @typedef {{ x: number, y: number, z: number, heading: number, map: boolean, fade: number,
 *   entities: Entity[], blips: { x: number, y: number, name: string, color: string, radius: number }[], drawn: Drawn, plan?: Plan, scene: import('./scene.js').Scene }} World
 */

/** Um carro visto de cima, com a frente para cima: o vidro diz para onde ele aponta. */
function drawVehicle(g, left, top, width, length) {
  const r = Math.min(width, length) * 0.28
  g.beginPath()
  g.roundRect(left, top, width, length, [r * 1.3, r * 1.3, r, r])
  g.fill()
  g.stroke()
  if (width < 7) return
  g.fillStyle = 'rgba(13,15,20,.55)'
  g.beginPath()
  const inset = width * 0.13
  g.moveTo(left + inset, top + length * 0.3)
  g.quadraticCurveTo(left + width / 2, top + length * 0.21, left + width - inset, top + length * 0.3)
  g.lineTo(left + width - inset * 1.7, top + length * 0.41)
  g.lineTo(left + inset * 1.7, top + length * 0.41)
  g.closePath()
  g.fill()
  g.beginPath()
  g.roundRect(left + inset * 1.6, top + length * 0.76, width - inset * 3.2, length * 0.08, r * 0.3)
  g.fill()
}

/** Uma pessoa vista de cima: ombros, cabeça e o lado para onde olha. */
function drawPed(g, r, dead) {
  if (!dead) {
    const look = g.createRadialGradient(0, 0, r, 0, 0, r * 4.2)
    look.addColorStop(0, 'rgba(255,255,255,.42)')
    look.addColorStop(1, 'rgba(255,255,255,0)')
    const color = g.fillStyle
    g.fillStyle = look
    g.beginPath()
    g.moveTo(0, 0)
    g.arc(0, 0, r * 4.2, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5)
    g.closePath()
    g.fill()
    g.fillStyle = color
  }
  g.beginPath()
  g.ellipse(0, 0, r * 1.25, r * 0.72, 0, 0, 7)
  g.fill()
  g.stroke()
  g.beginPath()
  g.arc(0, -r * 0.12, r * 0.6, 0, 7)
  g.fill()
  g.stroke()
}

/**
 * @param {CanvasRenderingContext2D} g
 * @param {World} world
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
  const { walls, floors: f } = world.plan ?? { walls: [], floors: [] }
  const floors = []
  for (let i = 0; i < f.length; i += 7) floors.push(i)
  floors.sort((a, b) => f[a + 6] - f[b + 6])
  for (const i of floors) {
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
  for (let i = 0; i < walls.length; i += 4) {
    g.moveTo(X(walls[i]), Y(walls[i + 1]))
    g.lineTo(X(walls[i + 2]), Y(walls[i + 3]))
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
  const label = (text, x, y, color, size = 12) => {
    if (!text) return
    g.font = `600 ${size * ratio}px ${UI}`
    const half = g.measureText(text).width / 2
    // Nome em cima de nome (o jogador e o veículo dele): o segundo sobe uma linha.
    const line = (size + 3) * ratio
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
  /** Fora do andar do player: mais apagado, com a diferença de altura escrita. */
  const storey = (z) => {
    const rise = z - world.z
    return Math.abs(rise) < STOREY ? '' : `${rise > 0 ? '▲' : '▼'} ${Math.abs(rise).toFixed(0)} m`
  }
  // Vista de longe, a cidade inteira cabe na tela: só o essencial tem nome.
  const far = scale < 0.4 * ratio
  const close = scale >= 4 * ratio
  const inView = (x, y, margin) => x > -margin && y > -margin && x < width + margin && y < height + margin

  for (const { x, y, radius, color } of world.blips) {
    if (!radius) continue
    g.beginPath()
    g.arc(X(x), Y(y), radius * scale, 0, 7)
    g.globalAlpha = 0.16
    g.fillStyle = color
    g.fill()
    g.globalAlpha = 0.6
    g.strokeStyle = color
    g.lineWidth = 1.5 * ratio
    g.stroke()
    g.globalAlpha = 1
  }

  const { markers, lines, areas, labels } = world.drawn
  for (const { points, color } of areas) {
    g.beginPath()
    for (let i = 0; i < points.length; i += 3) g.lineTo(X(points[i]), Y(points[i + 1]))
    g.closePath()
    g.fillStyle = rgba(color, 0.5)
    g.fill()
  }
  g.lineWidth = 1.5 * ratio
  for (const [x1, y1, , x2, y2, , color] of lines) {
    g.strokeStyle = rgba(color)
    g.beginPath()
    g.moveTo(X(x1), Y(y1))
    g.lineTo(X(x2), Y(y2))
    g.stroke()
  }
  if (!far) {
    for (const marker of markers) {
      const [x, y] = [X(marker.x), Y(marker.y)]
      // O tamanho do marker é o diâmetro, menos no da esfera, em que é o raio.
      const k = marker.type === 28 ? 1 : 0.5
      const [w, l] = [Math.max(3 * ratio, marker.w * k * scale), Math.max(3 * ratio, marker.l * k * scale)]
      if (!inView(x, y, Math.max(w, l))) continue
      const [r, green, b] = marker.color
      const faint = storey(marker.z) === '' ? 1 : 0.4
      g.beginPath()
      g.ellipse(x, y, w, l, (-marker.heading * Math.PI) / 180, 0, 7)
      g.fillStyle = `rgba(${r},${green},${b},${0.28 * faint})`
      g.fill()
      g.strokeStyle = `rgba(${r},${green},${b},${0.95 * faint})`
      g.lineWidth = 2 * ratio
      g.stroke()
    }
  }

  for (const entity of world.entities) {
    // O que um script escondeu não se vê no jogo; o player sempre se vê aqui.
    if (entity.hidden && !entity.self) continue
    const [x, y] = [X(entity.x), Y(entity.y)]
    const [x0, y0, , x1, y1] = entity.box
    const reach = Math.max(x1 - x0, y1 - y0) * scale
    if (!inView(x, y, reach + 40 * ratio)) continue
    const height = entity.self ? '' : storey(entity.z)
    g.save()
    g.globalAlpha = (height === '' ? 1 : 0.4) * (entity.hidden ? 0.5 : 1)
    g.translate(x, y)
    g.rotate((-entity.heading * Math.PI) / 180)
    g.fillStyle = entity.self ? COLORS.player : COLORS[entity.type]
    g.strokeStyle = COLORS.edge
    g.lineWidth = 1.2 * ratio
    let top = 8 * ratio
    if (entity.type === 'ped') {
      const r = Math.max(5 * ratio, 0.4 * scale)
      if (entity.inside) {
        g.beginPath()
        g.arc(0, 0, r * 0.7, 0, 7)
        g.fill()
        g.stroke()
      } else drawPed(g, r, entity.dead)
      top = r * 1.5
    } else {
      // Do tamanho de verdade; de longe, o mínimo para ainda ser visto.
      const least = entity.type === 'vehicle' ? 5 * ratio : 3 * ratio
      const [w, l] = [Math.max(least, (x1 - x0) * scale), Math.max(least, (y1 - y0) * scale)]
      const [left, front] = [((x0 + x1) / 2) * scale - w / 2, (-(y0 + y1) / 2) * scale - l / 2]
      if (entity.type === 'vehicle') drawVehicle(g, left, front, w, l)
      else {
        g.fillRect(left, front, w, l)
        g.strokeRect(left, front, w, l)
      }
      const turn = (entity.heading * Math.PI) / 180
      top = (Math.abs(Math.cos(turn)) * l + Math.abs(Math.sin(turn)) * w) / 2
    }
    g.restore()
    if (far && !entity.player) continue
    const what = entity.type === 'ped' ? entity.name : close ? [entity.model, entity.plate].filter(Boolean).join(' · ') : ''
    const color = entity.self ? COLORS.player : entity.type === 'object' ? '#d9ccba' : '#fff'
    label([entity.dead ? '✕' : '', what, what || entity.type === 'vehicle' ? height : ''].filter(Boolean).join(' '), x, y - top - 5 * ratio, color, entity.type === 'object' ? 10 : 12)
  }

  for (const blip of world.blips) {
    const [x, y] = [X(blip.x), Y(blip.y)]
    if (blip.radius || !inView(x, y, 60 * ratio)) continue
    g.strokeStyle = 'rgba(13,15,20,.85)'
    g.lineWidth = 2 * ratio
    g.beginPath()
    g.arc(x, y, (far ? 3.5 : 5) * ratio, 0, 7)
    g.fillStyle = blip.color
    g.stroke()
    g.fill()
    if (!far) label(blip.name, x, y - 10 * ratio, blip.color)
  }

  if (close) {
    for (const { x, y, z, text, color } of labels) {
      if (!inView(X(x), Y(y), 100 * ratio) || Math.abs(z - world.z) > 6) continue
      const rows = text.split('\n')
      rows.forEach((row, i) => label(row, X(x), Y(y) + (i - rows.length + 1) * 15 * ratio, rgba(color)))
    }
  }
}

/** Um cartão de texto; devolve a altura dele. */
function drawCard(g, text, x, y, size, most) {
  g.font = `500 ${size}px ${UI}`
  const rows = []
  for (const line of text.split('\n')) {
    let row = ''
    for (const word of line.split(' ')) {
      const next = row === '' ? word : `${row} ${word}`
      if (row !== '' && g.measureText(next).width > most) {
        rows.push(row)
        row = word
      } else row = next
    }
    rows.push(row)
  }
  const pad = size * 0.75
  const width = Math.max(...rows.map((row) => g.measureText(row).width)) + pad * 2
  const height = rows.length * size * 1.35 + pad * 1.4
  const left = x
  g.fillStyle = 'rgba(13,15,20,.86)'
  g.beginPath()
  g.roundRect(left, y, width, height, size * 0.5)
  g.fill()
  g.fillStyle = '#fff'
  rows.forEach((row, i) => g.fillText(row, left + pad, y + pad * 0.7 + size * (1.02 + i * 1.35)))
  return height
}

/**
 * O que os scripts desenham na tela pelo jogo, e não por NUI: menus, textos, ajuda e avisos.
 * @param {CanvasRenderingContext2D} g
 * @param {World} world
 * @param {{ x: number, y: number, width: number, height: number }} screen onde fica a tela simulada
 */
export function drawHud(g, world, screen) {
  const { hud, help, notices } = world.drawn
  const at = (x, y) => [screen.x + x * screen.width, screen.y + y * screen.height]
  g.save()
  g.beginPath()
  g.rect(screen.x, screen.y, screen.width, screen.height)
  g.clip()
  if (world.fade > 0) {
    g.fillStyle = `rgba(0,0,0,${world.fade * 0.75})`
    g.fillRect(screen.x, screen.y, screen.width, screen.height)
  }
  for (const item of hud) {
    const [x, y] = at(item.x, item.y)
    g.fillStyle = rgba(item.color)
    if (item.kind === 'rect') {
      g.fillRect(x, y, item.w * screen.width, item.h * screen.height)
      continue
    }
    // Na escala 1 uma linha do jogo tem uns 5,4% da altura da tela.
    const size = Math.max(7, item.scale * 0.046 * screen.height)
    g.font = `600 ${size}px ${UI}`
    g.textAlign = item.align
    g.lineWidth = size * 0.12
    g.strokeStyle = 'rgba(0,0,0,.6)'
    item.text.split('\n').forEach((row, i) => {
      g.strokeText(row, x, y + size * (1.05 + i * 1.25))
      g.fillText(row, x, y + size * (1.05 + i * 1.25))
    })
    g.textAlign = 'left'
  }
  const size = Math.max(11, screen.height * 0.019)
  const gap = size * 0.7
  if (help) drawCard(g, help, screen.x + gap, screen.y + gap, size, screen.width * 0.28)
  let y = screen.y + screen.height - gap
  for (const text of [...notices].reverse()) {
    // De baixo para cima, como no jogo: mede fora da tela antes de pôr no lugar.
    const height = drawCard(g, text, -9999, 0, size, screen.width * 0.24)
    y -= height
    drawCard(g, text, screen.x + gap, y, size, screen.width * 0.24)
    y -= gap * 0.6
  }
  g.restore()
}

/** A posição do jogador e um aviso num cartão no canto, para as capturas. A janela do fxpilot mostra a posição na barra de cima. */
export function drawStatus(g, world, note) {
  const parts = [
    ['X', world.x.toFixed(2)],
    ['Y', world.y.toFixed(2)],
    ['Z', world.z.toFixed(2)],
    ['H', `${world.heading.toFixed(0)}°`],
  ].flatMap(([name, value]) => [[name, '#98a2a6', 6], [value, '#eef1ef', 16]])
  parts.push([world.map ? 'simulated' : 'simulated, no collision here', COLORS.player, note ? 16 : 0])
  if (note) parts.push([note, '#98a2a6', 0])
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
