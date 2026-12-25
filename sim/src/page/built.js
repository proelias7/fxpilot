// As construções dos mapas das resources: que peças a câmera mostra com o modelo de verdade (props.js). O emulador manda só
// as de perto do player, e na placa cabem as mais próximas da câmera, até um limite de memória.
import { dropUnseen, keepShapes, later, load, shapeOf, undress, weightOf } from './props.js'

/** Quantos bytes de peças de mapa ficam na placa. */
const BUDGET = 96 * 1024 * 1024
/** Quantos metros a câmera anda até as peças de perto serem pedidas de novo, e até elas serem escolhidas de novo. */
const [MARGIN, STEP] = [30, 2]
/** Quantos modelos são pedidos de cada vez: os mais perto primeiro, sem passar muito do limite. */
const PENDING = 24
/** De quanto em quanto tempo, em ms, o que chega abre a vez de outros. */
const PAUSE = 60
/** Uma peça menor que isto na tela, em pixels, não se vê. */
const SPECK = 1.5

/** @typedef {{ shape: string, x: number, y: number, z: number, m: readonly number[], ball: readonly number[], reach: number, box: readonly number[], far?: number }} Piece */
/** @type {{ stamp: number, at: readonly number[], pieces: Piece[] }} */
let known = { stamp: 0, at: [], pieces: [] }
/** @type {Piece[]} */
let chosen = []
let asking = false
let choosing = false
/** Só a forma, sem as texturas: uma escolha da janela do fxpilot. */
let plain = false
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
    // De outra leitura dos mapas: uma resource subiu ou parou.
    if (known.stamp !== stamp) dropUnseen(arrived)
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
  const near = []
  for (const piece of known.pieces) {
    piece.far = Math.max(0, apart(piece.ball, at) - piece.ball[3])
    if (piece.far < piece.reach + STEP) near.push(piece)
  }
  near.sort((a, b) => a.far - b.far)
  const more = () => {
    arrived()
    // Um modelo que chega abre a vez de outro.
    if (choosing) return
    choosing = true
    later(() => {
      choosing = false
      choose(from ?? at, arrived)
      arrived()
    }, PAUSE)
  }
  const kept = new Set()
  const left = new Set()
  let [total, pending] = [0, 0]
  chosen = []
  for (const piece of near) {
    const model = piece.shape
    if (left.has(model)) continue
    if (!kept.has(model)) {
      const here = weightOf(model, plain)
      const weight = here ?? weights.get(model) ?? 0
      if (total + weight > BUDGET || (here === undefined && pending >= PENDING)) {
        left.add(model)
        continue
      }
      kept.add(model)
      shapeOf(model, more, plain)
      if (here === undefined) pending++
      else weights.set(model, here)
      total += weight
    }
    chosen.push(piece)
  }
  keepShapes(kept)
}

/** Espera as peças pedidas chegarem e serem escolhidas, para uma foto. */
export async function builtSettled() {
  while (asking || choosing) await new Promise((done) => setTimeout(done, 20))
}

/** Com `on`, as peças ficam só com a forma: carregam mais rápido e ocupam menos memória. */
export function plainPieces(on) {
  if (plain === on) return
  plain = on
  weights.clear()
  from = undefined
  if (on) undress()
}

/**
 * As peças de mapa que a câmera vê, com a forma, das mais perto às mais longe.
 * @param {number} stamp muda quando os mapas são lidos de novo (GameMap)
 * @param {{ x: number, y: number, z: number, m: readonly number[] }} camera
 * @param {number} zoom pixels da tela por metro a um metro da câmera
 */
export function piecesIn(stamp, camera, zoom, width, height, arrived) {
  const at = [camera.x, camera.y, camera.z]
  if (stamp === 0) return []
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
    const shape = shapeOf(piece.shape, arrived, plain)
    if (shape !== undefined) pieces.push({ x: piece.x, y: piece.y, z: piece.z, m: piece.m, alpha: 1, shape, plain })
  }
  // As do mesmo modelo juntas, na ordem em que o mais perto delas vem.
  const order = new Map()
  for (const { shape } of pieces) if (!order.has(shape)) order.set(shape, order.size)
  return pieces.sort((a, b) => order.get(a.shape) - order.get(b.shape))
}
