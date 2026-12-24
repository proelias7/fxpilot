// O minimapa do canto da tela: o mapa desenhado girado para onde a câmera olha, os blips e a seta do player. Onde fica,
// quanto mostra e o recorte são os que os scripts pedem (sim/src/game/radar.ts).
import { drawIcon, iconOf } from './icons.js'
import { CITY } from './plan.js'

/**
 * @typedef {{ x: number, y: number, sprite: number, color: string, alpha: number, scale: number, rotation: number, short: boolean, radius: number, area?: [number, number] }} RadarBlip
 * @typedef {{ at: { x: number, y: number, w: number, h: number }, x: number, y: number, width: number, heading: number, tilted: boolean, bare: boolean,
 *   mask?: string, player: { x: number, y: number, heading: number }, north: number, blips: RadarBlip[] }} Radar
 */

/** Deitado: onde o player fica, do alto para baixo, e quanto o mapa encolhe a cada altura do radar para cima dele. */
const [LOW, LEAN] = [0.68, 0.5]
/** O sprite do destino que o player marca no mapa, o do ponto comum e o da seta de outro player. */
const [WAYPOINT, DOT] = [8, 1]
/** O lado de um blip de escala 1, em frações da altura da tela, e o tamanho da seta. */
const [SIZE, ARROW] = [0.022, 0.017]
const DARK = '#14171c'
/** Escurece o mapa claro, como o do radar do jogo: ele fica por cima do chão, que é o mesmo mapa. */
const SHADE = '#7f8794'

const flat = new OffscreenCanvas(1, 1).getContext('2d')
const face = new OffscreenCanvas(1, 1).getContext('2d')
const resize = ({ canvas }, width, height) => {
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
}

/** O recorte que o servidor pôs no lugar do jogo, já como imagem, e o id dele. */
let cut = { id: undefined, image: undefined }

async function load(id, onLoad) {
  cut = { id, image: undefined }
  const response = await fetch('radar-mask')
  if (!response.ok) return
  const [width, height] = response.headers.get('x-size').split('x').map(Number)
  const alpha = new Uint8Array(await response.arrayBuffer())
  const image = new ImageData(width, height)
  for (let i = 0; i < alpha.length; i++) image.data[i * 4 + 3] = alpha[i]
  const bitmap = await createImageBitmap(image)
  if (cut.id !== id) return
  cut.image = bitmap
  onLoad()
}

/** O mapa com o ponto (`x`, `y`) do mundo na origem de `g` e `scale` pixels por metro. Quadro que não chegou é coberto pelo do nível de cima. */
function drawTiles(g, tile, x, y, scale, reach) {
  const zoom = Math.max(0, Math.min(CITY.maxZoom, Math.ceil(Math.log2(scale / CITY.perX))))
  const count = 2 ** zoom
  const side = CITY.tile / count
  const [px, py] = [CITY.x + x * CITY.perX, CITY.y - y * CITY.perY]
  const [rx, ry] = [reach * CITY.perX, reach * CITY.perY]
  const first = (at) => Math.max(0, Math.floor(at / side))
  const last = (at) => Math.min(count - 1, Math.floor(at / side))
  g.save()
  // O mapa não tem a mesma escala nos dois eixos.
  g.scale(scale / CITY.perX, scale / CITY.perY)
  g.translate(-px, -py)
  // Um fio a mais em cada quadro fecha a emenda.
  const seam = (0.6 * CITY.perX) / scale
  for (let row = first(py - ry); row <= last(py + ry); row++) {
    for (let column = first(px - rx); column <= last(px + rx); column++) {
      for (let up = 0; up <= zoom; up++) {
        const image = tile(zoom - up, column >> up, row >> up)
        if (!image) continue
        const part = CITY.tile / 2 ** up
        const at = (i) => (i % 2 ** up) * part
        g.drawImage(image, at(column), at(row), part, part, column * side, row * side, side + seam, side + seam)
        break
      }
    }
  }
  g.restore()
}

/** A seta do player, com a ponta para cima. */
function drawArrow(g, size) {
  g.beginPath()
  g.moveTo(0, -size)
  g.lineTo(size * 0.72, size * 0.85)
  g.lineTo(0, size * 0.42)
  g.lineTo(-size * 0.72, size * 0.85)
  g.closePath()
  g.lineJoin = 'round'
  g.lineWidth = size * 0.32
  g.strokeStyle = DARK
  g.stroke()
  g.fillStyle = '#fff'
  g.fill()
}

function drawBlip(g, { sprite, color }, size) {
  g.fillStyle = color
  g.strokeStyle = DARK
  const icon = iconOf(sprite)
  if (sprite === WAYPOINT) {
    g.fillStyle = '#c264ff'
    drawIcon(g, 'flag', size * 1.15, size * 0.09)
  } else if (icon !== undefined) drawIcon(g, icon, size, size * 0.09)
  else {
    // Um sprite que não tem desenho aqui é um ponto na cor dele.
    g.beginPath()
    g.arc(0, 0, size * (sprite === DOT ? 0.36 : 0.32), 0, 7)
    g.lineWidth = size * 0.18
    g.stroke()
    g.fill()
    if (sprite === DOT) return
    g.beginPath()
    g.arc(0, 0, size * 0.12, 0, 7)
    g.fillStyle = DARK
    g.fill()
  }
}

/**
 * @param {CanvasRenderingContext2D} g
 * @param {Radar} radar
 * @param {(zoom: number, x: number, y: number) => ImageBitmap | undefined} tile
 * @param {() => void} onLoad chegou o recorte do servidor: vale desenhar de novo
 */
export function drawRadar(g, radar, tile, onLoad) {
  const { width: across, height: down } = g.canvas
  const { at, tilted } = radar
  const [w, h] = [Math.round(at.w * across), Math.round(at.h * down)]
  if (w < 8 || h < 8) return
  if (radar.mask !== cut.id) void load(radar.mask, onLoad).catch(() => {})
  const scale = w / radar.width
  const [cx, cy] = [w / 2, tilted ? h * LOW : h / 2]
  const lean = tilted ? LEAN / h : 0
  const turn = (radar.heading * Math.PI) / 180
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
  /** Um ponto do mundo em pixels do mapa ainda plano: à direita e à frente do meio. */
  const plane = (x, y) => {
    const [dx, dy] = [(x - radar.x) * scale, (y - radar.y) * scale]
    return [dx * cos + dy * sin, dy * cos - dx * sin]
  }

  // O mapa plano, com sobra para o que o radar deitado alcança em cima e dos lados.
  const widest = 1 / (1 - lean * cy)
  const [ahead, behind] = [cy * widest, (h - cy) / (1 + lean * (h - cy))]
  const [fw, fh] = [Math.ceil(w * widest) + 2, Math.ceil(ahead + behind) + 2]
  resize(flat, fw, fh)
  flat.setTransform(1, 0, 0, 1, 0, 0)
  flat.fillStyle = radar.bare ? '#23272d' : CITY.sea
  flat.fillRect(0, 0, fw, fh)
  flat.translate(fw / 2, ahead + 1)
  flat.rotate(turn)
  flat.imageSmoothingQuality = 'high'
  if (!radar.bare) drawTiles(flat, tile, radar.x, radar.y, scale, Math.hypot(fw / 2, Math.max(ahead, behind)) / scale)
  flat.save()
  flat.setTransform(1, 0, 0, 1, 0, 0)
  flat.globalCompositeOperation = 'multiply'
  flat.fillStyle = SHADE
  flat.fillRect(0, 0, fw, fh)
  flat.restore()
  for (const { x, y, radius, area, color, alpha, rotation } of radar.blips) {
    if (radius === 0 && area === undefined) continue
    flat.save()
    flat.translate((x - radar.x) * scale, (radar.y - y) * scale)
    flat.globalAlpha = alpha
    flat.fillStyle = color
    flat.beginPath()
    if (area === undefined) flat.arc(0, 0, radius * scale, 0, 7)
    else {
      flat.rotate((-rotation * Math.PI) / 180)
      flat.rect((-area[0] / 2) * scale, (-area[1] / 2) * scale, area[0] * scale, area[1] * scale)
    }
    flat.fill()
    flat.restore()
  }

  resize(face, w, h)
  face.setTransform(1, 0, 0, 1, 0, 0)
  face.globalCompositeOperation = 'source-over'
  if (tilted) {
    // Linha por linha: quanto mais para cima, mais longe e mais estreito.
    const far = (row) => (cy - row) / (1 - lean * (cy - row))
    for (let row = 0; row < h; row++) {
      const k = 1 / (1 - lean * (cy - row - 0.5))
      const [top, bottom] = [far(row), far(row + 1)]
      face.drawImage(flat.canvas, (fw - w * k) / 2, ahead + 1 - top, w * k, Math.max(0.5, top - bottom), 0, row, w, 1)
    }
  } else face.drawImage(flat.canvas, (fw - w) / 2, 1, w, h, 0, 0, w, h)

  // O recorte: o do servidor ou, sem ele, o retângulo do jogo.
  face.globalCompositeOperation = 'destination-in'
  if (cut.image !== undefined) face.drawImage(cut.image, 0, 0, w, h)
  else {
    face.fillStyle = '#000'
    face.beginPath()
    face.roundRect(0, 0, w, h, h * 0.03)
    face.fill()
  }

  g.save()
  g.setTransform(1, 0, 0, 1, Math.round(at.x * across), Math.round(at.y * down))
  g.imageSmoothingEnabled = true
  g.drawImage(face.canvas, 0, 0)
  const unit = down * SIZE
  /** Um ponto do mundo no radar; o que está fora dele, se `kept`, para na beirada. */
  const put = (x, y, kept, margin) => {
    let [right, up] = plane(x, y)
    // Atrás de quem olha a conta da perspectiva não vale mais: basta a direção.
    const k = 1 / (1 + lean * Math.max(up, -behind))
    right *= k
    up *= k
    const [left, top, bottom] = [cx - margin, cy - margin, h - cy - margin]
    const over = Math.max(Math.abs(right) / left, up / top, -up / bottom)
    if (over > 1) {
      if (!kept) return undefined
      right /= over
      up /= over
    }
    return [cx + right, cy - up]
  }
  const icon = (spot, draw, alpha = 1, rotation = 0) => {
    if (spot === undefined) return
    g.save()
    g.globalAlpha = alpha
    g.translate(...spot)
    g.rotate(rotation)
    draw()
    g.restore()
  }
  if (radar.north > 0) {
    // O norte está sempre longe demais: fica na beirada, do lado dele.
    icon(put(radar.x, radar.y + 1e5, true, unit * 0.55), () => {
      g.fillStyle = DARK
      g.beginPath()
      g.arc(0, 0, unit * 0.42, 0, 7)
      g.fill()
      g.fillStyle = '#fff'
      g.font = `800 ${unit * 0.56}px Nunito, "Segoe UI", system-ui, sans-serif`
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      g.fillText('N', 0, unit * 0.04)
    }, radar.north)
  }
  for (const blip of radar.blips) {
    if (blip.radius !== 0 || blip.area !== undefined) continue
    const size = unit * Math.max(0.3, Math.min(2.5, blip.scale))
    icon(put(blip.x, blip.y, !blip.short, size * 0.65), () => drawBlip(g, blip, size), blip.alpha)
  }
  const { player } = radar
  icon(put(player.x, player.y, true, unit / 2), () => drawArrow(g, down * ARROW), 1, ((radar.heading - player.heading) * Math.PI) / 180)
  g.restore()
}
