// O que a câmera vê, a do jogo ou a de um script: o chão (ground.js), as paredes dos mapas das resources, bonecos
// (figure.js), carros e objetos desenhados aqui mesmo, no lugar da cena 3D do jogo.
import { piecesIn } from './built.js'
import { isDui, showDui } from './duis.js'
import { drawFigure, drawHands, wornFigure } from './figure.js'
import { drawItem, layered } from './hud.js'
import { markerLayers } from './markers.js'
import { drawTriangle, pictureOf, tinted } from './pictures.js'
import { depthOf, drawHoles, drawPieces, drawProps, frontOf, pagesOn, shapeOf } from './props.js'

const FONT = 'Nunito, "Segoe UI", system-ui, sans-serif'

/**
 * @typedef {{ x: number, y: number, z: number, m: readonly number[], model: number, alpha: number, hidden: boolean, self: boolean, inside?: boolean }} Place
 * @typedef {Place & { type: 'ped', dead: boolean, walked: number, sway: number, rush?: number, low: boolean, air: number, landing: number, female: boolean, outfit: number, player?: number, worn?: { slot: number, shape: string }[], lacking?: { slot: number, drawable: number }[], lent?: boolean, whole?: boolean, topless?: boolean,
 *   weapon?: { group: string, model: string }, aim?: number, reloading?: boolean, shot?: number, struck?: number }} Actor
 * @typedef {Place & { type: 'vehicle', box: readonly number[], base: number, shape: string, bike: boolean, riders: Actor[], paint?: readonly number[], colour: number, coats: number[][], doors: number[] }} Car
 * @typedef {{ camera: { x: number, y: number, z: number, m: readonly number[], fov: number }, game: boolean, floor: number, actors: (Actor | Car)[] }} Scene
 */

/** Quem está escondido ou translúcido é desenhado aqui e vai inteiro para a tela: as peças não somam transparência. */
const layer = new OffscreenCanvas(1, 1)
/** O que se vê das construções, sem mais nada na frente, e o pedaço dela que volta por cima de quem está atrás. */
const [city, patch] = [new OffscreenCanvas(1, 1), new OffscreenCanvas(1, 1)]

/** Até onde as paredes e os objetos aparecem, em metros, e a altura das paredes, de que só se conhece o corte no peito. */
const [SIGHT, WALL] = [70, 2.6]
/** Quantas paredes cabem num quadro. */
const WALLS = 1500

/** Por quanto tempo se vê um tiro, o rastro dele e uma explosão, em ms: os de SEEN em sim/src/game/field.ts. */
const [SHOT, TRACER, BLAST] = [160, 90, 700]

/** Quantas faces de veículos com o modelo de verdade cabem num quadro: os mais longe que passam disto vão de caixas. */
const FACES = 4_000_000

/** Metros do meio ao canto até onde uma caixa se junta às que encostam nela: um mapa inteiro não é peça de nada. */
const PIECE = 4

/** Uma distância do mundo nos eixos de quem está girado por `m`. */
const turnedBack = (m, x, y, z) => [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z]

/**
 * As caixas que encostam umas nas outras, juntas: um objeto que um script monta com várias peças é um objeto só.
 * @param {{ m: readonly number[], corners: number[][], low: number[], high: number[], reach: number, model: string }[]} boxes
 */
export function grouped(boxes) {
  const groups = []
  for (const { m, corners, low, high, reach, model } of [...boxes].sort((a, b) => b.reach - a.reach)) {
    const touched = reach > PIECE ? [] : groups.filter((other) => other.reach <= PIECE && other.pieces.some((p) => [0, 1, 2].every((axis) => p.low[axis] <= high[axis] && p.high[axis] >= low[axis])))
    const [first, ...others] = touched
    if (first === undefined) {
      groups.push({ m, reach, corners: [...corners], models: [model], pieces: [{ low, high }] })
      continue
    }
    first.corners.push(...corners)
    first.models.push(model)
    first.pieces.push({ low, high })
    // A peça nova pode ligar dois grupos que não se tocavam.
    for (const other of others) {
      for (const key of ['corners', 'models', 'pieces']) first[key].push(...other[key])
      groups.splice(groups.indexOf(other), 1)
    }
  }
  return groups
}

/** Se a reta de `from` a `to` passa por uma caixa. */
function between(from, to, box) {
  let [enter, leave] = [0, 1]
  for (let axis = 0; axis < 3; axis++) {
    const step = to[axis] - from[axis]
    if (Math.abs(step) < 1e-9) {
      if (from[axis] < box[axis] || from[axis] > box[axis + 3]) return false
      continue
    }
    const [a, b] = [(box[axis] - from[axis]) / step, (box[axis + 3] - from[axis]) / step]
    enter = Math.max(enter, Math.min(a, b))
    leave = Math.min(leave, Math.max(a, b))
  }
  return enter <= leave
}

const rgba = ([r, g, b, a], most = 1) => `rgba(${r},${g},${b},${Math.min(most, a / 255)})`

/**
 * @param {CanvasRenderingContext2D} g
 * @param {import('./plan.js').World} world
 * @param {CanvasImageSource} backdrop o céu e o chão
 * @param {number} ratio pixels do canvas por pixel da tela, para os textos
 * @param {() => void} arrived a forma de um objeto ou uma textura chegou, e há o que desenhar de novo
 */
export function drawScene(g, { built, scene: { camera, floor, actors }, marks, plan, entities, drawn: { markers, lines, areas, hud, replaced } }, backdrop, ratio, arrived) {
  const { width, height } = g.canvas
  const zoom = height / 2 / Math.tan((camera.fov * Math.PI) / 360)
  const c = camera.m
  /** Um ponto do mundo na câmera: direita, cima e distância à frente. */
  const see = (x, y, z) => {
    const [dx, dy, dz] = [x - camera.x, y - camera.y, z - camera.z]
    return [c[0] * dx + c[3] * dy + c[6] * dz, c[2] * dx + c[5] * dy + c[8] * dz, c[1] * dx + c[4] * dy + c[7] * dz]
  }
  const put = ([right, up, ahead]) => [width / 2 + (right / ahead) * zoom, height / 2 - (up / ahead) * zoom]
  /** Como `put`, ainda por dividir pela distância: é o que torce uma página até o lugar dela. */
  const lens = ([right, up, ahead]) => [(width / 2) * ahead + right * zoom, (height / 2) * ahead - up * zoom, ahead]
  const NEAREST = 0.08
  /** Traça um polígono do mundo, sem a parte dele que está atrás da câmera; false se não sobra nada. */
  const trace = (points) => {
    const seen = points.map((point) => see(...point))
    g.beginPath()
    let corners = 0
    for (let i = 0; i < seen.length; i++) {
      const [p, q] = [seen[i], seen[(i + 1) % seen.length]]
      if (p[2] >= NEAREST) {
        g.lineTo(...put(p))
        corners++
      }
      if (p[2] >= NEAREST === q[2] >= NEAREST) continue
      const k = (p[2] - NEAREST) / (p[2] - q[2])
      g.lineTo(...put(p.map((value, axis) => value + (q[axis] - value) * k)))
      corners++
    }
    if (corners > 2) g.closePath()
    return corners > 1
  }

  g.save()
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.imageSmoothingQuality = 'high'
  g.drawImage(backdrop, 0, 0, width, height)

  // O chão dos mapas das resources, do mais baixo para o mais alto.
  const pieces = piecesIn(built, camera, zoom, width, height, arrived)
  const { walls, floors: f } = plan ?? { walls: [], floors: [] }
  const near = (x, y) => Math.hypot(x - camera.x, y - camera.y) < SIGHT
  const floors = []
  for (let i = 0; i < f.length; i += 7) if (f[i + 6] < camera.z && near(f[i], f[i + 1])) floors.push(i)
  floors.sort((a, b) => f[a + 6] - f[b + 6])
  for (const i of floors) {
    const z = f[i + 6]
    if (!trace([[f[i], f[i + 1], z], [f[i + 2], f[i + 3], z], [f[i + 4], f[i + 5], z]])) continue
    g.fillStyle = g.strokeStyle = `hsl(32 8% ${Math.round(Math.max(38, Math.min(66, 56 + (z - floor) * 4)))}%)`
    g.fill()
    // Fecha a fresta do antialiasing entre triângulos vizinhos.
    g.lineWidth = 0.6
    g.stroke()
  }

  // Uma malha de um metro no chão em volta de quem está em cena: diz a escala e o quanto a câmera anda.
  const first = actors.find(({ self }) => self) ?? actors[0]
  if (first !== undefined) {
    const [ox, oy] = [Math.round(first.x), Math.round(first.y)]
    g.lineWidth = ratio
    for (let i = -12; i <= 12; i++) {
      g.strokeStyle = `rgba(20,24,30,${(0.2 * (1 - Math.abs(i) / 13)).toFixed(3)})`
      if (trace([[ox + i, oy - 12, floor], [ox + i, oy + 12, floor]])) g.stroke()
      if (trace([[ox - 12, oy + i, floor], [ox + 12, oy + i, floor]])) g.stroke()
    }
  }

  /** Põe na cena objetos com forma e as páginas que os cobrem. */
  const putProps = (list, sheet) => {
    g.drawImage(sheet, 0, 0)
    const holes = replaced.length > 0 ? drawHoles(list, camera, replaced) : undefined
    if (holes === undefined) return
    g.globalCompositeOperation = 'destination-out'
    g.drawImage(holes, 0, 0)
    g.globalCompositeOperation = 'source-over'
    for (const { x, y, z, m, shape } of list.filter(({ figure }) => !figure)) {
      const at = ([a, b, h]) => see(x + m[0] * a + m[1] * b + m[2] * h, y + m[3] * a + m[4] * b + m[5] * h, z + m[6] * a + m[7] * b + m[8] * h)
      for (const { image, planes } of pagesOn(shape, replaced, arrived)) for (const { corners, uv, piece } of planes) showDui(g, image, corners.map((p) => lens(at(p))), uv, 1, piece, true)
    }
  }
  /** Guarda a cena de agora, que é o que volta por cima de quem ficar atrás de uma construção. */
  const keepCity = () => {
    for (const canvas of [city, patch]) if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
    const on = city.getContext('2d')
    on.globalCompositeOperation = 'copy'
    on.drawImage(g.canvas, 0, 0)
  }
  if (pieces.length > 0) {
    depthOf(pieces, camera, zoom, width, height, replaced, arrived)
    putProps(pieces, drawPieces(pieces, camera, zoom, width, height, replaced, arrived))
    keepCity()
  } else if (city.width > 1) for (const canvas of [city, patch]) canvas.width = canvas.height = 1
  /** Põe as construções que estão a menos de `far` metros por cima do que acabou de ser desenhado, na tela inteira ou num pedaço dela. */
  const cover = (far, [left, top, w, h] = [0, 0, width, height]) => {
    if (pieces.length === 0 || far <= NEAREST || w <= 0 || h <= 0) return
    const front = frontOf(far, [left, top, w, h])
    const on = patch.getContext('2d')
    on.save()
    on.beginPath()
    on.rect(left, top, w, h)
    on.clip()
    on.globalCompositeOperation = 'copy'
    on.drawImage(front, left, top, w, h, left, top, w, h)
    on.globalCompositeOperation = 'source-in'
    on.drawImage(city, left, top, w, h, left, top, w, h)
    on.restore()
    g.globalCompositeOperation = 'destination-out'
    g.drawImage(front, left, top, w, h, left, top, w, h)
    g.globalCompositeOperation = 'source-over'
    g.drawImage(patch, left, top, w, h, left, top, w, h)
  }
  /** O pedaço da tela em que cabe uma esfera, ou undefined se é a tela toda. */
  const areaOf = (x, y, z, radius) => {
    const [right, up, ahead] = see(x, y, z)
    if (ahead < radius * 1.5) return undefined
    const [cx, cy] = put([right, up, ahead])
    const r = (radius / (ahead - radius)) * zoom
    const [left, top] = [Math.max(0, Math.floor(cx - r)), Math.max(0, Math.floor(cy - r))]
    return [left, top, Math.min(width, Math.ceil(cx + r)) - left, Math.min(height, Math.ceil(cy + r)) - top]
  }

  /** Uma elipse deitada no mundo; false se parte dela está atrás da câmera. */
  const ring = (at, w, l) => {
    const points = Array.from({ length: 28 }, (_, i) => see(...at(Math.cos((i / 14) * Math.PI) * w, Math.sin((i / 14) * Math.PI) * l)))
    if (points.some((p) => p[2] < NEAREST)) return false
    g.beginPath()
    for (const p of points) g.lineTo(...put(p))
    g.closePath()
    return true
  }
  for (const { points, rise = 0, color, image, uv } of areas) {
    const base = []
    for (let i = 0; i < points.length; i += 3) base.push(points.slice(i, i + 3))
    if (isDui(image)) {
      const seen = base.map((point) => see(...point))
      if (seen.every((p) => p[2] >= NEAREST)) showDui(g, image, seen.map(lens), [0, 2, 4].map((i) => uv.slice(i, i + 2)), color[3] / 255)
      continue
    }
    const picture = pictureOf(image, arrived)
    if (picture !== undefined) {
      const seen = base.map((point) => see(...point))
      if (seen.some((p) => p[2] < NEAREST)) continue
      g.globalAlpha = color[3] / 255
      drawTriangle(g, tinted(picture, color), seen.map(put), [0, 2, 4].map((i) => uv.slice(i, i + 2)))
      g.globalAlpha = 1
      continue
    }
    const top = base.map(([x, y, z]) => [x, y, z + rise])
    const sides = rise > 0 ? base.map((corner, i) => [corner, base[(i + 1) % base.length], top[(i + 1) % base.length], top[i]]) : []
    g.fillStyle = rgba(color, 0.5)
    for (const face of rise > 0 ? [base, ...sides, top] : [base]) if (trace(face)) g.fill()
  }
  g.lineWidth = 1.5 * ratio
  for (const [x1, y1, z1, x2, y2, z2, color] of lines) {
    g.strokeStyle = rgba(color)
    if (trace([[x1, y1, z1], [x2, y2, z2]])) g.stroke()
  }

  const world = ({ x, y, z, m, dead }) => (point) => {
    // Quem morreu está deitado de costas.
    const [a, b, h] = dead ? [point[0], point[2], point[1] - 0.86] : point
    return [x + m[0] * a + m[1] * b + m[2] * h, y + m[3] * a + m[4] * b + m[5] * h, z + m[6] * a + m[7] * b + m[8] * h]
  }
  const opacityOf = (actor) => (actor.hidden ? 0.45 : actor.alpha)
  /** A sombra no chão, mais clara embaixo de quem está no ar. */
  const drawShadow = (actor) => {
    const at = world(actor)
    const [w, l, low] = actor.type === 'ped' ? [0.34, 0.26, -0.995 - actor.air] : [(actor.box[3] - actor.box[0]) / 1.9, (actor.box[4] - actor.box[1]) / 2.05, actor.base]
    if (actor.dead || !ring((a, b) => at([a, b, low]), w, l)) return
    g.fillStyle = `rgba(0,0,0,${(0.35 * opacityOf(actor)) / (1 + (actor.air ?? 0))})`
    g.fill()
  }
  /** Quem vai numa moto, do assento para cima, um atrás do outro. */
  const drawRiders = (on, { box: [x0, y0, z0, x1, y1, z1], riders }, spot) => {
    const [middle, l] = [(x0 + x1) / 2, y1 - y0]
    riders.forEach((rider, i) => {
      const [back, up] = [y0 + l * 0.34 - i * 0.32, z0 + Math.min(z1 - z0, l * 0.53) * 0.66 + 0.13]
      drawFigure(on, { ...rider, riding: true }, ([a, b, h]) => spot([middle + a, back + b, up + h]), put, NEAREST)
    })
  }
  const drawActor = (actor) => {
    if (actor.inside) {
      if (actor.type === 'ped' && !actor.hidden && !actor.dead) drawHands(g, actor, put, NEAREST)
      return
    }
    const at = world(actor)
    const spot = (point) => see(...at(point))
    const opacity = opacityOf(actor)
    drawShadow(actor)
    let on = g
    if (opacity < 1) {
      // Mudar o tamanho também limpa.
      layer.width = width
      layer.height = height
      on = layer.getContext('2d')
    }
    if (actor.type === 'ped') drawFigure(on, actor, spot, put, NEAREST)
    else {
      const [m, dx, dy, dz] = [actor.m, camera.x - actor.x, camera.y - actor.y, camera.z - actor.z]
      const eye = [m[0] * dx + m[3] * dy + m[6] * dz, m[1] * dx + m[4] * dy + m[7] * dz]
      drawCar(on, actor, spot, put, NEAREST, eye)
      drawRiders(on, actor, spot)
    }
    if (on === g) return
    g.globalAlpha = opacity
    g.drawImage(layer, 0, 0)
    g.globalAlpha = 1
  }
  /** Um polígono liso, com a luz vindo de um lado só. */
  const face = (points, color) => {
    if (!trace(points)) return
    g.fillStyle = color
    g.fill()
    g.strokeStyle = 'rgba(20,24,30,.35)'
    g.lineWidth = ratio
    g.stroke()
  }

  /** Um tiro, o rastro e o lugar em que ele pegou, ou uma explosão. */
  const markLayer = ({ kind, from, to, age, hit, radius }) => {
    const end = see(...to)
    if (kind === 'blast') {
      const [k, r] = [age / BLAST, radius * 0.45 * (1 - Math.exp((-age - 30) / 90))]
      return [{ far: end[2] - r, near: end[2] - r, area: areaOf(...to, r + 0.5), draw: () => end[2] > NEAREST && drawBlast(g, put(end), (r / end[2]) * zoom, k) }]
    }
    const start = see(...from)
    const layers = [{ far: end[2] - 0.05, near: end[2] - 0.05, area: areaOf(...to, 0.5), draw: () => end[2] > NEAREST && drawPuff(g, put(end), (zoom / end[2]) * 0.05, age / SHOT, hit) }]
    if (age > TRACER) return layers
    const [p, q] = [0.15, 1].map((k) => from.map((n, i) => n + (to[i] - n) * k))
    return [...layers, { far: (start[2] + end[2]) / 2, near: Math.max(NEAREST, Math.min(start[2], end[2])), draw: () => {
      g.strokeStyle = `rgba(255,226,150,${(0.75 * (1 - age / TRACER)).toFixed(2)})`
      g.lineWidth = 1.6 * ratio
      if (trace([p, q])) g.stroke()
    } }]
  }
  /** O objeto com forma `prop`, na ordem do que está em volta: quem está em cima ou na frente de um grande está mais perto que ele, onde quer que fique o meio dele. */
  const thingOf = (prop, box, middle, reach, far) => {
    const { x, y, z, m } = prop
    const thing = { far, prop }
    const eye = turnedBack(m, camera.x - x, camera.y - y, camera.z - z)
    for (const actor of actors) {
      if ((actor.x === x && actor.y === y && actor.z === z) || Math.hypot(actor.x - middle[0], actor.y - middle[1], actor.z - middle[2]) > reach + 3) continue
      const body = see(actor.x, actor.y, actor.z)[2]
      if (between(eye, turnedBack(m, actor.x - x, actor.y - y, actor.z - z), box)) thing.far = Math.min(thing.far, body - 0.01)
      else thing.far = Math.max(thing.far, body + 0.01)
    }
    return thing
  }
  let faces = FACES
  /** Um veículo com o modelo que uma resource traz, a sombra dele e quem vai nele; undefined se vai de caixas. */
  const carLayers = (car) => {
    const shape = car.shape ? shapeOf(car.shape, arrived) : undefined
    if (shape === undefined || (faces -= shape.faces) < 0) return undefined
    const { x, y, z, m, box, coats } = car
    const at = world(car)
    const middle = at([0, 1, 2].map((axis) => (box[axis] + box[axis + 3]) / 2))
    const reach = Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / 2
    const centre = see(...middle)[2]
    if (centre + reach < NEAREST) return []
    const thing = thingOf({ x, y, z, m, alpha: opacityOf(car), shape, coats }, box, middle, reach, centre)
    const area = areaOf(...middle, reach + 0.3)
    return [
      { far: thing.far + 0.004, near: centre - reach, area, draw: () => drawShadow(car) },
      thing,
      ...(car.riders.length === 0 ? [] : [{ far: thing.far - 0.004, near: centre - 0.35, area, draw: () => drawRiders(g, car, (point) => see(...at(point))) }]),
    ]
  }

  /** Um ped com as peças que uma resource traz, a sombra dele e o clarão do tiro; undefined se vai o boneco inteiro. */
  const pedLayers = (ped) => {
    const pieces = (ped.worn ?? []).flatMap(({ shape }) => shapeOf(shape, arrived) ?? [])
    if (pieces.length === 0) return undefined
    const at = world(ped)
    const far = see(ped.x, ped.y, ped.z)[2]
    const [near, area] = [far - 0.35, areaOf(ped.x, ped.y, ped.z, 1.4)]
    // Os eixos dele no mundo: os de quem morreu são os de quem está deitado.
    const from = at([0, 0, 0])
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => at(axis).map((value, i) => value - from[i]))
    const m = [0, 1, 2].flatMap((row) => axes.map((axis) => axis[row]))
    const figure = wornFigure(ped, pieces)
    return [
      { far: far + 0.004, near, area, draw: () => drawShadow(ped) },
      { far, prop: { x: from[0], y: from[1], z: from[2], m, alpha: opacityOf(ped), pieces, figure } },
      ...(figure.flash ? [{ far: far - 0.004, near, area, draw: () => figure.flash(g, (point) => see(...at(point)), put, NEAREST) }] : []),
    ]
  }

  // Do mais longe para o mais perto: paredes, objetos, carros e peds.
  const layers = actors.flatMap((actor) => {
    const real = actor.type === 'vehicle' ? carLayers(actor) : actor.inside ? undefined : pedLayers(actor)
    if (real !== undefined) return real
    const far = see(actor.x, actor.y, actor.z)[2]
    const radius = actor.type === 'ped' ? 1.4 : Math.hypot(actor.box[3] - actor.box[0], actor.box[4] - actor.box[1], actor.box[5] - actor.box[2]) / 2 + 0.3
    // O que está na mão de quem olha fica na frente de tudo.
    if (actor.inside) return { far: 0, near: 0, draw: () => drawActor(actor) }
    return { far, near: far - (actor.type === 'ped' ? 0.35 : radius), area: areaOf(actor.x, actor.y, actor.z, radius), draw: () => drawActor(actor) }
  })
  layers.push(...markerLayers(g, markers, { camera, floor, zoom, see, put, lens, nearest: NEAREST, arrived }))
  layers.push(...marks.flatMap((mark) => markLayer(mark)))
  const feet = (plan?.at[2] ?? floor)
  for (let i = 0; i < walls.length; i += 4) {
    const [x1, y1, x2, y2] = [walls[i], walls[i + 1], walls[i + 2], walls[i + 3]]
    const far = see((x1 + x2) / 2, (y1 + y2) / 2, feet + 1.1)[2]
    if (far < 0.3 || far > SIGHT) continue
    const light = 52 + 14 * Math.abs(Math.cos(Math.atan2(y2 - y1, x2 - x1) - 0.6)) - far * 0.15
    layers.push({
      far,
      near: far - 0.3,
      wall: true,
      draw: () => face([[x1, y1, feet], [x2, y2, feet], [x2, y2, feet + WALL], [x1, y1, feet + WALL]], `hsl(34 9% ${light.toFixed(1)}%)`),
    })
  }
  const names = []
  /** Os nomes das caixas, para não se empilharem. */
  const nameless = []
  /** Os objetos sem forma: do jogo base, criptografados, ponteiros do Git LFS ou ainda chegando. Deles só se mostra a caixa de colisão. */
  const boxed = []
  for (const { type, x, y, z, m, box, shape: known, alpha, model, name, hidden, self, inside } of entities) {
    const at = see(x, y, z)
    if (type !== 'object') {
      if (!hidden && name && !self && !inside && at[2] >= NEAREST && at[2] <= SIGHT && at[2] < 40) names.push({ x, y, z: z + 1.05, text: name, color: [255, 255, 255, 255] })
      continue
    }
    const spot = (a, b, h) => [x + m[0] * a + m[1] * b + m[2] * h, y + m[3] * a + m[4] * b + m[5] * h, z + m[6] * a + m[7] * b + m[8] * h]
    const middle = spot((box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2)
    const centre = see(...middle)
    const reach = Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / 2
    // Um objeto grande pode ter o meio atrás da câmera e ainda aparecer.
    if (hidden || centre[2] + reach < NEAREST || centre[2] - reach > SIGHT) continue
    const shape = known ? shapeOf(known, arrived) : undefined
    if (shape === undefined) {
      const corners = [0, 3].flatMap((a) => [1, 4].flatMap((b) => [2, 5].map((h) => spot(box[a], box[b], box[h]))))
      const [low, high] = [Math.min, Math.max].map((most) => [0, 1, 2].map((axis) => most(...corners.map((p) => p[axis]))))
      boxed.push({ m, corners, low, high, reach, model })
      continue
    }
    layers.push(thingOf({ x, y, z, m, alpha, shape }, box, middle, reach, centre[2]))
  }
  for (const { m, corners, models } of grouped(boxed)) {
    // Uma caixa só, vazada, em volta de todas as peças, nos eixos da maior delas.
    const turned = corners.map((p) => turnedBack(m, ...p))
    const [low, high] = [Math.min, Math.max].map((most) => [0, 1, 2].map((axis) => most(...turned.map((p) => p[axis]))))
    const spot = (a, b, h) => [m[0] * a + m[1] * b + m[2] * h, m[3] * a + m[4] * b + m[5] * h, m[6] * a + m[7] * b + m[8] * h]
    const [bottom, top] = [low, high].map(([, , h]) => [[low[0], low[1]], [high[0], low[1]], [high[0], high[1]], [low[0], high[1]]].map(([a, b]) => spot(a, b, h)))
    const sides = [...bottom.map((from, i) => [from, bottom[(i + 1) % 4], top[(i + 1) % 4], top[i]]), top, bottom]
    const [x, y] = spot(...[0, 1, 2].map((axis) => (low[axis] + high[axis]) / 2))
    const far = see(...spot(...[0, 1, 2].map((axis) => (low[axis] + high[axis]) / 2)))[2]
    layers.push({
      far,
      near: far - Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]) / 2,
      draw: () => {
        g.strokeStyle = 'rgba(247,129,53,.9)'
        g.fillStyle = 'rgba(247,129,53,.07)'
        g.lineWidth = 1.2 * ratio
        for (const side of sides) if (trace(side)) (g.fill(), g.stroke())
      },
    })
    const known = models.filter(Boolean)
    if (known.length > 0 && far < 15) nameless.push({ far, x, y, z: Math.max(...top.map((p) => p[2]), ...bottom.map((p) => p[2])) + 0.08, text: known[0], more: known.length - 1 })
  }
  layers.sort((a, b) => a.far - b.far)
  let room = WALLS
  // Do mais longe para o mais perto. Os objetos com forma que vêm seguidos vão juntos para a placa de vídeo.
  let run = []
  const flush = () => {
    if (run.length > 0) putProps(run, drawProps(run, camera, zoom, width, height, replaced, arrived, pieces.length > 0))
    run = []
  }
  /** O que já foi desenhado e ainda não passou por trás das construções: de uma vez, o que está quase à mesma distância. */
  let bare
  const hide = () => {
    if (bare !== undefined) cover(bare.near, bare.area)
    bare = undefined
  }
  /** Se o que se desenha ainda é o que está rente ao chão, e fica debaixo de tudo. */
  let lying = pieces.length > 0
  for (const { far, near, area, wall, draw, prop } of layers.filter(({ wall }) => !wall || room-- > 0).reverse()) {
    if (lying && far <= SIGHT) {
      flush()
      hide()
      keepCity()
      lying = false
    }
    if (prop !== undefined) {
      hide()
      run.push(prop)
      continue
    }
    flush()
    if (bare !== undefined && (area !== undefined || bare.area !== undefined || bare.near - near > (wall && bare.wall ? bare.near * 0.12 : 0.3))) hide()
    draw()
    bare ??= { near, area, wall }
  }
  flush()
  hide()

  // Um nome por lugar da tela: os que cairiam em cima dele só são contados.
  const taken = []
  for (const { x, y, z, text, more } of nameless.sort((a, b) => a.far - b.far)) {
    const at = see(x, y, z)
    if (at[2] < NEAREST) continue
    const [left, top] = put(at)
    const over = taken.find((other) => Math.abs(other.left - left) < 150 * ratio && Math.abs(other.top - top) < 18 * ratio)
    if (over !== undefined) over.count += 1 + more
    else taken.push({ left, top, count: more, name: { x, y, z, text, color: [255, 205, 170, 255], small: true } })
  }
  for (const { name, count } of taken) names.push(count === 0 ? name : { ...name, text: `${name.text}  +${count}` })

  g.textAlign = 'center'
  g.lineJoin = 'round'
  for (const { x, y, z, text, color, small } of names) {
    const at = see(x, y, z)
    if (at[2] < NEAREST || at[2] > SIGHT) continue
    const [left, top] = put(at)
    const size = (small ? 11 : 13) * ratio
    g.font = `600 ${size}px ${FONT}`
    g.lineWidth = 3 * ratio
    g.strokeStyle = 'rgba(13,15,20,.85)'
    g.fillStyle = `rgba(${color[0]},${color[1]},${color[2]},${color[3] / 255})`
    text.split('\n').forEach((row, i, rows) => {
      const line = top + (i - rows.length + 1) * size * 1.25
      g.strokeText(row, left, line)
      g.fillText(row, left, line)
    })
  }
  // O que um script prendeu a um lugar do mundo (SetDrawOrigin), do tamanho que ele pediu: por cima de tudo, como no jogo.
  for (const item of layered(hud.filter(({ at }) => at !== undefined))) {
    const at = see(...item.at)
    if (at[2] < NEAREST) continue
    const [x, y] = put(at)
    drawItem(g, item, { x, y, width, height }, arrived)
  }
  g.restore()
}

/** Onde uma bala pegou: poeira do que é duro, vermelho em quem foi ferido. `size` é a escala de lá, em pixels. */
function drawPuff(g, [x, y], size, k, hit) {
  g.beginPath()
  g.arc(x, y, Math.max(1.5, size * (0.6 + k * 1.6)), 0, 7)
  g.fillStyle = `rgba(${hit ? '206,40,36' : '214,206,190'},${(0.8 * (1 - k)).toFixed(2)})`
  g.fill()
}

/** Uma explosão: a bola de fogo cresce, escurece e some em fumaça. */
function drawBlast(g, [x, y], r, k) {
  const fade = Math.max(0, 1 - k)
  const fire = g.createRadialGradient(x, y, 0, x, y, Math.max(1, r))
  fire.addColorStop(0, `rgba(255,${Math.round(246 - 120 * k)},${Math.round(200 - 170 * k)},${(0.95 * fade).toFixed(2)})`)
  fire.addColorStop(0.45, `rgba(${Math.round(250 - 130 * k)},${Math.round(150 - 80 * k)},${Math.round(48 + 10 * k)},${(0.85 * fade).toFixed(2)})`)
  fire.addColorStop(0.8, `rgba(70,62,58,${(0.55 * fade).toFixed(2)})`)
  fire.addColorStop(1, 'rgba(60,56,54,0)')
  g.beginPath()
  g.arc(x, y, Math.max(1, r), 0, 7)
  g.fillStyle = fire
  g.fill()
}

/** Um carro ou uma moto de caixas, nas medidas do modelo. `eye` é a câmera vista por ele (direita, frente). */
function drawCar(g, car, spot, put, nearest, eye) {
  const [x0, y0, z0, x1, y1, z1] = car.box
  const [w, l, h] = [x1 - x0, y1 - y0, z1 - z0]
  const [cx, belt] = [(x0 + x1) / 2, z0 + h * 0.58]
  // O preto de um carro sem cor engoliria as formas dele.
  const base = car.paint ?? (car.colour === 0 ? [44, 48, 56] : car.coats[0])
  const paint = (k) => `rgb(${base.map((n) => Math.round(Math.min(255, n * k + 12 * k))).join(',')})`
  const faces = []
  /** Uma caixa que afina em cima, por seis faces; `inset` é quanto o teto recua: lados, trás e frente. */
  const box = ([ax, ay, az], [bx, by, bz], [side, back, front], colors) => {
    const bottom = [[ax, ay, az], [bx, ay, az], [bx, by, az], [ax, by, az]]
    const top = [[ax + side, ay + back, bz], [bx - side, ay + back, bz], [bx - side, by - front, bz], [ax + side, by - front, bz]]
    faces.push({ points: top, color: colors[0] })
    for (let i = 0; i < 4; i++) faces.push({ points: [bottom[i], bottom[(i + 1) % 4], top[(i + 1) % 4], top[i]], color: colors[1 + (i % 2)] })
  }
  const depth = (points) => points.reduce((sum, p) => sum + spot(p)[2], 0) / points.length
  const draw = ({ points, color }) => {
    const seen = points.map(spot)
    if (seen.some((p) => p[2] < nearest)) return
    g.beginPath()
    for (const p of seen) g.lineTo(...put(p))
    g.closePath()
    g.fillStyle = color
    g.fill()
    g.strokeStyle = 'rgba(10,12,16,.45)'
    g.lineWidth = 1
    g.lineJoin = 'round'
    g.stroke()
  }
  const wheel = (x, y, r) => {
    const points = Array.from({ length: 22 }, (_, i) => [x, y + Math.cos((i / 11) * Math.PI) * r, z0 + r + Math.sin((i / 11) * Math.PI) * r])
    draw({ points, color: '#15171b' })
    const [my, mz] = [1, 2].map((axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length)
    draw({ points: points.map(([x, y, z]) => [x, my + (y - my) * 0.6, mz + (z - mz) * 0.6]), color: '#8b929c' })
  }
  const byDepth = (list) => list.map((face) => ({ ...face, far: depth(face.points) })).sort((a, b) => b.far - a.far)
  if (car.bike) {
    // A caixa de uma moto guarda lugar para quem vai nela.
    const [r, tall] = [l * 0.16, Math.min(h, l * 0.53)]
    const thin = w * 0.17
    const [tread, near] = [thin * 0.45, eye[0] < cx ? -1 : 1]
    for (const y of eye[1] > (y0 + y1) / 2 ? [y0 + r, y1 - r] : [y1 - r, y0 + r]) {
      // O pneu, que de frente é só uma faixa, e a face dele do lado da câmera.
      box([cx - tread, y - r * 0.35, z0 + r * 0.07], [cx + tread, y + r * 0.35, z0 + r * 1.93], [0, 0, 0], ['#1c1f24', '#0f1013', '#15171b'])
      for (const face of byDepth(faces.splice(0))) draw(face)
      wheel(cx + near * tread, y, r)
    }
    const part = (width, [back, low], [front, high], colors) => box([cx - width, y0 + l * back, z0 + tall * low], [cx + width, y0 + l * front, z0 + tall * high], [width * 0.2, 0, 0], colors)
    const dark = ['#3a3f48', '#20242a', '#2a2f37']
    part(thin, [0.34, 0.24], [0.64, 0.52], dark)
    part(thin * 1.25, [0.44, 0.52], [0.72, 0.76], [paint(1.35), paint(0.95), paint(1.12)])
    part(thin, [0.06, 0.56], [0.44, 0.66], dark)
    part(w * 0.48, [0.7, 0.82], [0.73, 0.87], dark)
    part(thin * 0.5, [0.76, 0.3], [0.8, 0.82], dark)
    for (const face of byDepth(faces)) draw(face)
    const [y, z, color] = eye[1] > y1 ? [0.81, 0.66, '#fff4cf'] : [0.05, 0.6, '#e2453c']
    if (eye[1] > y1 || eye[1] < y0) {
      const [a, b, low, high] = [cx - thin * 0.6, cx + thin * 0.6, z0 + tall * z, z0 + tall * (z + 0.07)]
      draw({ points: [[a, y0 + l * y, low], [b, y0 + l * y, low], [b, y0 + l * y, high], [a, y0 + l * y, high]], color })
    }
    return
  }
  box([x0, y0, z0 + h * 0.17], [x1, y1, belt], [w * 0.03, l * 0.015, l * 0.03], [paint(1.35), paint(0.95), paint(1.12)])
  const cabin = faces.length
  box([x0 + w * 0.05, y0 + l * 0.16, belt], [x1 - w * 0.05, y1 - l * 0.27, z1], [w * 0.11, l * 0.09, l * 0.14], [paint(1.45), '#262c35', '#343c47'])
  for (const face of byDepth(faces.slice(0, cabin))) draw(face)
  for (const face of byDepth(faces.slice(cabin))) draw(face)
  // Só as rodas do lado da câmera: as outras ficam atrás da carroceria.
  for (const side of [-1, 1]) {
    if (side * (eye[0] - cx) <= w / 2) continue
    for (const y of [y0 + l * 0.2, y1 - l * 0.19]) wheel(cx + side * (w / 2 - 0.01), y, h * 0.25)
  }
  // Faróis na frente, lanternas atrás: só do lado que se vê.
  for (const [y, color] of [[y1, '#fff4cf'], [y0, '#e2453c']]) {
    if (y === y1 ? eye[1] < y1 : eye[1] > y0) continue
    for (const side of [-1, 1]) {
      const [a, b] = [cx + side * w * 0.44, cx + side * w * 0.28]
      draw({ points: [[a, y, z0 + h * 0.4], [b, y, z0 + h * 0.4], [b, y, z0 + h * 0.48], [a, y, z0 + h * 0.48]], color })
    }
  }
}

/** Diz que é um boneco: numa captura, o agente não pode achar que está vendo o modelo ou a roupa. */
export function captionOf({ actors }) {
  const peds = actors.filter(({ type }) => type === 'ped')
  if (peds.length === 0) return actors.every(({ shape }) => shape) ? '' : 'Stand-in vehicle: real size, not the real model'
  if (peds.every(({ hidden }) => hidden)) return 'Stand-in figure, see-through because a script has it hidden'
  const standIns = peds.filter(({ whole, worn = [] }) => !whole || worn.length === 0)
  if (standIns.length === 0) return ''
  // Da cabeça aos pés, com o corpo exportado do jogo: os componentes de sim/src/clothes.ts.
  if (standIns.every(({ worn = [] }) => [0, 3, 4, 6, 11].every((slot) => worn.some((piece) => piece.slot === slot)))) {
    const [lent] = standIns.filter((ped) => ped.lent)
    const lacking = [...new Set(standIns.flatMap((ped) => (ped.lacking ?? []).map(({ slot, drawable }) => `component ${slot} drawable ${drawable}`)))]
    return [
      lent ? 'The model of a ped is in no started resource: the exported body stands in for it' : 'Real body and clothes, without hair colour, face features or tattoos',
      ...(lacking.length > 0 ? [`No file for ${lacking.join(', ')}: the last piece that has one stays`] : []),
    ].join('. ')
  }
  return standIns.every(({ worn = [] }) => worn.length > 0) ? 'Real clothes: the rest of the figure is a stand-in' : 'Stand-in figure: not the real model or clothes'
}
