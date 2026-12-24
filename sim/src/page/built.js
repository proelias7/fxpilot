// As construções dos mapas das resources: que peças a câmera mostra com o modelo de verdade (props.js). O emulador manda só
// as de perto do player, e na placa cabem as mais próximas da câmera, até um limite de memória.
import { keepShapes, load, shapeOf, weightOf } from './props.js'

/** Quantos bytes de peças de mapa ficam na placa. */
const BUDGET = 96 * 1024 * 1024
/** Quantos metros a câmera anda até as peças de perto serem pedidas de novo, e até elas serem escolhidas de novo. */
const [MARGIN, STEP] = [30, 2]
/** Quantos modelos são pedidos de cada vez: os mais perto primeiro, sem passar muito do limite. */
const PENDING = 8
/** Até quantos metros tudo tem de ter chegado para a colisão sair do desenho. */
const AROUND = 25
/** Uma peça menor que isto na tela, em pixels, não se vê. */
const SPECK = 1.5

/** @typedef {{ shape: string, x: number, y: number, z: number, m: readonly number[], ball: readonly number[], reach: number, box: readonly number[], far?: number }} Piece */
/** @type {{ stamp: number, at: readonly number[], pieces: Piece[] }} */
let known = { stamp: 0, at: [], pieces: [] }
/** @type {Piece[]} */
let chosen = []
let ready = false
let asking = false
/** Onde a câmera estava na última escolha; sem valor, alguma coisa mudou desde ela. */
let from
/** O peso de cada modelo que já chegou: um que não coube não é pedido de novo só para saber disso. @type {Map<string, number>} */
const weights = new Map()

const apart = (a, b) => (a === undefined || a.length === 0 ? Infinity : Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))

async function ask(stamp, at, arrived) {
  asking = true
  try {
    const data = await load(`built.json?x=${at[0].toFixed(1)}&y=${at[1].toFixed(1)}&z=${at[2].toFixed(1)}&margin=${MARGIN}`)
    if (data === undefined) return
    known = { stamp, at, pieces: JSON.parse(new TextDecoder().decode(data)) }
    from = undefined
    choose(at, arrived)
    arrived()
  } catch (error) {
    console.debug(error)
  } finally {
    asking = false
  }
}

/** Escolhe as peças que cabem, das mais perto às mais longe, e pede as que faltam. */
function choose(at, arrived) {
  from = at
  const near = known.pieces
    .map((piece) => ({ ...piece, far: Math.max(0, apart(piece.ball, at) - piece.ball[3]) }))
    .filter(({ far, reach }) => far < reach + STEP)
    .sort((a, b) => a.far - b.far)
  const more = () => {
    // Um modelo que chega abre a vez de outro.
    choose(from ?? at, arrived)
    arrived()
  }
  const kept = new Set()
  const left = new Set()
  let [total, pending] = [0, 0]
  ready = known.stamp > 0
  chosen = []
  for (const piece of near) {
    const { shape: model, far } = piece
    if (left.has(model)) continue
    if (!kept.has(model)) {
      const weight = weightOf(model) ?? weights.get(model)
      if (total + (weight ?? 0) > BUDGET || (weightOf(model) === undefined && pending >= PENDING)) {
        left.add(model)
        if (far < AROUND && weight === undefined) ready = false
        continue
      }
      kept.add(model)
      shapeOf(model, more)
      if (weightOf(model) === undefined) {
        pending++
        if (far < AROUND) ready = false
      } else weights.set(model, weightOf(model))
      total += weight ?? 0
    }
    chosen.push(piece)
  }
  keepShapes(kept)
}

/**
 * As peças de mapa que a câmera vê, com a forma, das mais perto às mais longe, e se elas já fazem as vezes da colisão.
 * @param {number} stamp muda quando os mapas são lidos de novo (GameMap)
 * @param {{ x: number, y: number, z: number, m: readonly number[] }} camera
 * @param {number} zoom pixels da tela por metro a um metro da câmera
 */
export function piecesIn(stamp, camera, zoom, width, height, arrived) {
  const at = [camera.x, camera.y, camera.z]
  if (stamp === 0) return { pieces: [], ready: false }
  if (!asking && (known.stamp !== stamp || apart(known.at, at) > MARGIN * 0.6)) void ask(stamp, at, arrived)
  if (apart(from, at) > STEP) choose(at, arrived)
  const c = camera.m
  const [side, tall] = [width / 2 / zoom, height / 2 / zoom]
  const [leanX, leanY] = [Math.hypot(1, side), Math.hypot(1, tall)]
  const pieces = []
  for (const piece of chosen) {
    const [dx, dy, dz, radius] = [piece.ball[0] - at[0], piece.ball[1] - at[1], piece.ball[2] - at[2], piece.ball[3]]
    const ahead = c[1] * dx + c[4] * dy + c[7] * dz
    if (ahead + radius < 0 || radius * zoom < SPECK * ahead) continue
    if (Math.hypot(dx, dy, dz) - radius > piece.reach) continue
    const [right, up] = [Math.abs(c[0] * dx + c[3] * dy + c[6] * dz), Math.abs(c[2] * dx + c[5] * dy + c[8] * dz)]
    if (right - ahead * side > radius * leanX || up - ahead * tall > radius * leanY) continue
    const shape = shapeOf(piece.shape, arrived)
    if (shape !== undefined) pieces.push({ x: piece.x, y: piece.y, z: piece.z, m: piece.m, alpha: 1, shape })
  }
  // As do mesmo modelo juntas, na ordem em que o mais perto delas vem.
  const order = new Map()
  for (const { shape } of pieces) if (!order.has(shape)) order.set(shape, order.size)
  return { pieces: pieces.sort((a, b) => order.get(a.shape) - order.get(b.shape)), ready }
}
