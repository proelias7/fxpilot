// O minimapa do canto da tela: o mapa desenhado girado para onde a câmera olha, os blips e a seta do player. Onde fica,
// quanto mostra e o recorte são os que os scripts pedem (sim/src/game/radar.ts).
import { drawIcon, iconOf } from './icons.js'
import { CITY } from './plan.js'

/**
 * @typedef {{ x: number, y: number, sprite: number, color: string, alpha: number, scale: number, rotation: number, short: boolean, radius: number, area?: [number, number] }} RadarBlip
 * @typedef {{ at: { x: number, y: number, w: number, h: number }, x: number, y: number, width: number, heading: number, tilted: boolean, centered: boolean, bare: boolean,
 *   mask?: string, player: { x: number, y: number, heading: number }, north: number, blips: RadarBlip[] }} Radar
 */

// As medidas deste arquivo são as de uma captura do FiveM no ecco.
/** Onde o player fica no radar, em frações dele. */
const SPOT = [0.475, 0.76]
/** Deitado: quanto o mapa encolhe a cada altura do radar para cima do player. */
const LEAN = 0.5
/** O sprite do destino que o player marca no mapa, o do ponto comum e o da seta de outro player. */
const [WAYPOINT, DOT] = [8, 1]
/** O lado de um blip de escala 1, em frações da altura da tela, e o tamanho da seta. */
const [SIZE, ARROW] = [0.022, 0.0072]
const DARK = '#14171c'
/** O mapa do radar é cinza, com as ruas claras, e deixa ver o mundo por trás. */
const [ROAD, LAND, BLOCK, WATER] = [205, 54, 40, [44, 62, 78]]
const OPACITY = 0.5

/** Pontos do quadro pronto por ponto do original: o tom, dado depois de ampliar, deixa nítida a beirada das ruas. */
const FINER = 2
/** Quadros prontos na memória: a tela usa menos de 10. */
const READY = 24
const ready = new Map()
const part = (value, from, to) => Math.max(0, Math.min(1, (value - from) / (to - from)))

/** O quadro nas cores do radar. */
function toned(image) {
  const side = CITY.tile * FINER
  const g = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true })
  g.imageSmoothingQuality = 'high'
  g.drawImage(image, 0, 0, side, side)
  const pixels = g.getImageData(0, 0, side, side)
  const { data } = pixels
  for (let i = 0; i < data.length; i += 4) {
    const [red, green, blue] = [data[i], data[i + 1], data[i + 2]]
    if (blue - red > 24) {
      data[i] = WATER[0]
      data[i + 1] = WATER[1]
      data[i + 2] = WATER[2]
      continue
    }
    const light = red * 0.3 + green * 0.59 + blue * 0.11
    // Os prédios são cinza; o verde e a areia, mesmo escuros, são chão.
    const ground = red - blue > 24 ? LAND : BLOCK + (LAND - BLOCK) * part(light, 196, 212)
    data[i] = data[i + 1] = data[i + 2] = ground + (ROAD - ground) * part(light, 226, 246)
  }
  g.putImageData(pixels, 0, 0)
  return g.canvas
}

/** Quem entrega os quadros prontos. Dar o tom custa uns milissegundos: na janela é um por desenho, e `onLoad` pede o próximo. */
function toner(tile, all, onLoad) {
  let left = all ? Infinity : 1
  return (zoom, x, y) => {
    const key = `${zoom}/${x}/${y}`
    let done = ready.get(key)
    if (done === undefined) {
      const image = tile(zoom, x, y)
      if (image === undefined) return undefined
      if (left-- <= 0) {
        onLoad()
        return undefined
      }
      done = toned(image)
    }
    // O usado por último vai para o fim; sai o que está há mais tempo sem uso.
    ready.delete(key)
    ready.set(key, done)
    if (ready.size > READY) ready.delete(ready.keys().next().value)
    return done
  }
}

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
        const piece = (CITY.tile * FINER) / 2 ** up
        const at = (i) => (i % 2 ** up) * piece
        g.drawImage(image, at(column), at(row), piece, piece, column * side, row * side, side + seam, side + seam)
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
 * @param {() => void} onLoad vale desenhar de novo
 * @param {boolean} all uma captura: o mapa sai completo neste desenho
 */
export function drawRadar(g, radar, tile, onLoad, all) {
  const { width: across, height: down } = g.canvas
  const { at, tilted } = radar
  const [w, h] = [Math.round(at.w * across), Math.round(at.h * down)]
  if (w < 8 || h < 8) return
  if (radar.mask !== cut.id) void load(radar.mask, onLoad).catch(() => {})
  const scale = w / radar.width
  const [cx, cy] = radar.centered ? [w / 2, h / 2] : [w * SPOT[0], h * SPOT[1]]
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
  // Do lado mais largo a partir do player, que não está bem no meio.
  const [fw, fh] = [Math.ceil(2 * Math.max(cx, w - cx) * widest) + 2, Math.ceil(ahead + behind) + 2]
  resize(flat, fw, fh)
  flat.setTransform(1, 0, 0, 1, 0, 0)
  flat.globalCompositeOperation = 'source-over'
  flat.fillStyle = radar.bare ? `rgb(${BLOCK},${BLOCK},${BLOCK})` : `rgb(${WATER})`
  flat.fillRect(0, 0, fw, fh)
  flat.translate(fw / 2, ahead + 1)
  flat.rotate(turn)
  flat.imageSmoothingQuality = 'high'
  if (!radar.bare) drawTiles(flat, toner(tile, all, onLoad), radar.x, radar.y, scale, Math.hypot(fw / 2, Math.max(ahead, behind)) / scale)
  flat.save()
  flat.setTransform(1, 0, 0, 1, 0, 0)
  flat.globalCompositeOperation = 'destination-in'
  flat.globalAlpha = OPACITY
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
  face.clearRect(0, 0, w, h)
  if (tilted) {
    // Linha por linha: quanto mais para cima, mais longe e mais estreito.
    const far = (row) => (cy - row) / (1 - lean * (cy - row))
    for (let row = 0; row < h; row++) {
      const k = 1 / (1 - lean * (cy - row - 0.5))
      const [top, bottom] = [far(row), far(row + 1)]
      face.drawImage(flat.canvas, fw / 2 - cx * k, ahead + 1 - top, w * k, Math.max(0.5, top - bottom), 0, row, w, 1)
    }
  } else face.drawImage(flat.canvas, fw / 2 - cx, 1, w, h, 0, 0, w, h)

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
    const [side, top, bottom] = [(right < 0 ? cx : w - cx) - margin, cy - margin, h - cy - margin]
    const over = Math.max(Math.abs(right) / side, up / top, -up / bottom)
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
