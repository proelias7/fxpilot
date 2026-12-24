import { type Clip, type Layer, PLACE, type Track, TURN } from './geometry/clips.ts'

type Vec = readonly [number, number, number]
/** Um giro: x, y, z e w. */
type Turn = readonly [number, number, number, number]

/**
 * Onde ficam os ossos de um ped em pé, a partir da origem dele (direita, frente, cima). O boneco da janela
 * usa as mesmas medidas (sim/src/page/figure.js), então a câmera que segue um osso enquadra a parte certa.
 */
const BONES: Readonly<Record<number, Vec>> = {
  31086: [0, 0.02, 0.66], 12844: [0, 0.02, 0.66], 65068: [0, 0.1, 0.66], 39317: [0, 0, 0.52],
  24818: [0, 0, 0.36], 24817: [0, 0, 0.22], 24816: [0, 0, 0.1], 23553: [0, 0, 0.03], 57597: [0, 0, 0], 11816: [0, 0, 0],
  10706: [0.08, 0, 0.44], 64729: [-0.08, 0, 0.44], 40269: [0.2, 0, 0.42], 45509: [-0.2, 0, 0.42],
  28252: [0.25, -0.01, 0.16], 61163: [-0.25, -0.01, 0.16], 57005: [0.27, 0.05, -0.08], 18905: [-0.27, 0.05, -0.08],
  28422: [0.275, 0.07, -0.15], 6286: [0.275, 0.07, -0.15], 60309: [-0.275, 0.07, -0.15], 36029: [-0.275, 0.07, -0.15],
  51826: [0.1, 0, -0.08], 58271: [-0.1, 0, -0.08], 36864: [0.11, 0, -0.48], 63931: [-0.11, 0, -0.48],
  52301: [0.11, -0.02, -0.9], 14201: [-0.11, -0.02, -0.9], 20781: [0.12, 0.12, -0.96], 2108: [-0.12, 0.12, -0.96],
}

/** Os que o boneco não mexe sozinhos, e quem os leva: na mão, os pontos em que os scripts prendem os objetos. */
const HELD: Readonly<Record<number, number>> = { 20781: 52301, 2108: 14201, 28422: 57005, 6286: 57005, 60309: 18905, 36029: 18905, 12844: 31086, 65068: 31086 }

/**
 * O esqueleto dos peds do jogo, de cada osso para os que ele leva: o osso, quem o leva, o giro dele nos eixos de quem o
 * leva, com o ped de braços abertos, e para qual osso, ou lado, ele aponta: o eixo x de um osso vai ao longo dele.
 */
const SKELETON: readonly (readonly [bone: number, parent: number | undefined, turn: Turn, to: number | Vec | undefined])[] = [
  [0, undefined, [0, 0, 0, 1], undefined],
  [11816, 0, [0, 0.7071, 0, 0.7071], undefined],
  [58271, 11816, [-0.0203, 0.039, -0.02, 0.9988], 63931],
  [63931, 58271, [0, 0, -0.021, 0.9998], 14201],
  [14201, 63931, [-0.0218, -0.0328, 0.6188, 0.7846], 2108],
  [51826, 11816, [0.0203, -0.039, -0.02, 0.9988], 36864],
  [36864, 51826, [0, 0, -0.021, 0.9998], 52301],
  [52301, 36864, [0.0218, 0.0328, 0.6188, 0.7846], 20781],
  [57597, 0, [0, -0.7071, 0, 0.7071], undefined],
  [23553, 57597, [0.0001, 0, -0.0476, 0.9989], 24816],
  [24816, 23553, [0, 0, 0.0444, 0.999], 24817],
  [24817, 24816, [0, 0, -0.0238, 0.9997], 24818],
  [24818, 24817, [0, 0, 0.0333, 0.9994], 39317],
  [64729, 24818, [0.1195, -0.779, -0.1009, 0.6072], 45509],
  [45509, 64729, [0.0622, -0.3612, 0.1358, 0.9205], 61163],
  [61163, 45509, [0, 0, 0.0395, 0.9992], 18905],
  [18905, 61163, [0, 0, 0, 1], 60309],
  [10706, 24818, [-0.1195, 0.779, -0.1009, 0.6072], 40269],
  [40269, 10706, [-0.0622, 0.3612, 0.1358, 0.9205], 28252],
  [28252, 40269, [0, 0, 0.0395, 0.9992], 57005],
  [57005, 28252, [0, 0, 0, 1], 28422],
  [39317, 24818, [0, 0, 0.1091, 0.994], 31086],
  [31086, 39317, [0, 0, -0.1197, 0.9928], [0, 0, 1]],
]
/** Onde a raiz fica no jogo com o ped em pé: a posição que um clipe dá a ela conta daqui. */
const ROOT: Vec = [0, 0.0071, -0.0187]

/** Os ossos que o boneco tem, na ordem em que a pose os leva: a mesma de `BONE`, em sim/src/page/figure.js. */
export const POSED: readonly number[] = SKELETON.map(([bone]) => bone)
/** Os ossos que um clipe só da parte de cima move. */
const UPPER = new Set<number>()
for (const [bone, parent] of SKELETON) if (bone === 23553 || UPPER.has(parent!)) UPPER.add(bone)

const times = ([ax, ay, az, aw]: Turn, [bx, by, bz, bw]: Turn): Turn => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
]
const back = ([x, y, z, w]: Turn): Turn => [-x, -y, -z, w]
const unit = ([x, y, z, w]: Turn): Turn => {
  const length = Math.hypot(x, y, z, w) || 1
  return [x / length, y / length, z / length, w / length]
}
const turned = (turn: Turn, [x, y, z]: Vec): Vec => {
  const [a, b, c] = times(times(turn, [x, y, z, 0]), back(turn))
  return [a, b, c]
}
const plus = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
/** Um giro a caminho de outro, pelo lado mais curto. */
const toward = (a: Turn, b: Turn, k: number): Turn => {
  const side = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -k : k
  return unit([0, 1, 2, 3].map((n) => a[n]! * (1 - k) + b[n]! * side) as unknown as Turn)
}
/** O menor giro que leva uma direção à outra. */
function swing(from: Vec, to: Vec): Turn {
  const [a, b] = [from, to].map(([x, y, z]) => [x, y, z].map((value) => value / Math.hypot(x, y, z)) as unknown as Vec) as [Vec, Vec]
  return unit([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0], 1 + a[0] * b[0] + a[1] * b[1] + a[2] * b[2]])
}

/** Se o boneco sabe onde fica o osso. */
export const isBone = (bone: number): boolean => bone === 0 || bone in BONES

const jointOf = (bone: number): Vec => BONES[bone] ?? [0, 0, 0]

/** Cada osso com o boneco em pé, de braços caídos: o giro dele no ped, o giro e o lugar nos eixos de quem o leva. */
const REST = new Map<number, { parent: number | undefined; turn: Turn; local: Turn; offset: Vec }>()
{
  const bind = new Map<number, Turn>()
  for (const [bone, parent, own, to] of SKELETON) {
    const spread = parent === undefined ? own : unit(times(bind.get(parent)!, own))
    bind.set(bone, spread)
    const along = typeof to === 'number' ? minus(jointOf(to), jointOf(bone)) : to
    const turn = along === undefined ? spread : unit(times(swing(turned(spread, [1, 0, 0]), along), spread))
    const above = parent === undefined ? undefined : REST.get(parent)!.turn
    REST.set(bone, {
      parent,
      turn,
      local: above === undefined ? turn : times(back(above), turn),
      offset: above === undefined ? [0, 0, 0] : turned(back(above), minus(jointOf(bone), jointOf(parent!))),
    })
  }
}

/** Um clipe num instante. */
export interface Playing {
  readonly clip: Clip
  /** Segundos desde o começo do clipe. */
  readonly seconds: number
  /** Se só move da cintura para cima. */
  readonly upper: boolean
  /** Quanto dele já aparece por cima do que o ped fazia antes, de 0 a 1. */
  readonly weight: number
}

/** O corpo de um ped tocando um ou mais clipes. */
export interface Pose {
  /** De cada osso de `POSED`, o giro (4 números) e o passo (3) que levam a parte dele do ped em pé para a pose. */
  readonly parts: readonly number[]
  /** Se o clipe também leva o quadril e as pernas; senão eles seguem andando ou parados. */
  readonly whole: boolean
  /** Quanto da pose aparece, de 0 a 1. */
  readonly weight: number
}

/** O valor de uma trilha num quadro dela, ou entre dois. */
function sample({ values }: Track, size: number, frame: number): number[] {
  const last = values.length / size - 1
  const [from, k] = [Math.min(last, Math.floor(frame)), frame % 1]
  const next = Math.min(last, from + 1)
  const read = (at: number) => [...values.subarray(at * size, (at + 1) * size)]
  if (k === 0 || next === from) return read(from)
  const [a, b] = [read(from), read(next)]
  return size === 4 ? [...toward(a as unknown as Turn, b as unknown as Turn, k)] : a.map((value, n) => value + (b[n]! - value) * k)
}

/** O quadro das trilhas de uma camada, `at` segundos depois do começo do clipe. */
const frameOf = ({ start, end, rate, frames, seconds, first }: Layer, at: number): number => {
  const time = rate < 0 ? Math.max(start, end + at * rate) : Math.min(end, start + at * rate)
  return seconds > 0 ? Math.max(0, Math.max(0, Math.min(1, time / seconds)) * (frames - 1) - first) : 0
}

/** A pose de quem toca `playing`, do que vai por baixo para o que vai por cima; undefined se nenhum deles move o boneco. */
export function poseOf(playing: readonly Playing[]): Pose | undefined {
  const locals = new Map<number, Turn>()
  let root: Vec | undefined
  let [whole, weight] = [false, 0]
  for (const { clip, seconds, upper, weight: own } of playing) {
    let moved = false
    for (const layer of clip.layers) {
      const frame = frameOf(layer, seconds)
      for (const track of layer.tracks) {
        if (upper && !UPPER.has(track.bone)) continue
        if (track.kind === TURN && REST.has(track.bone)) {
          const turn = sample(track, 4, frame) as unknown as Turn
          const under = locals.get(track.bone)
          locals.set(track.bone, under === undefined ? turn : toward(under, turn, own))
          moved = true
        } else if (track.kind === PLACE && track.bone === 0) root = minus(sample(track, 3, frame) as unknown as Vec, ROOT)
      }
    }
    // O de cima, por cima de outro, já entra aos poucos nos ossos dele.
    if (moved && weight === 0) weight = own
    if (moved && !upper) whole = true
  }
  if (weight === 0) return undefined

  const turns = new Map<number, Turn>()
  const places = new Map<number, Vec>()
  const parts: number[] = []
  for (const [bone, { parent, turn: rest, local, offset }] of REST) {
    const above = parent === undefined ? undefined : turns.get(parent)!
    const turn = above === undefined ? (locals.get(bone) ?? local) : unit(times(above, locals.get(bone) ?? local))
    const place = above === undefined ? (root ?? [0, 0, 0]) : plus(places.get(parent!)!, turned(above, offset))
    turns.set(bone, turn)
    places.set(bone, place)
    const change = unit(times(turn, back(rest)))
    parts.push(...change, ...minus(place, turned(change, jointOf(bone))))
  }
  return { parts: parts.map((value) => Math.round(value * 1e4) / 1e4), whole, weight: Math.round(weight * 100) / 100 }
}

/** Onde fica o osso `bone` no ped, e para onde estão virados os eixos dele, na pose ou em pé. */
export function boneIn(pose: Pose | undefined, bone: number): { at: Vec; turn: Turn } {
  const mover = HELD[bone] ?? bone
  const rest = REST.get(mover)?.turn ?? [0, 0, 0, 1]
  const from = POSED.indexOf(mover) * 7
  const parts = pose?.parts.slice(from, from + 7)
  if (parts === undefined || from < 0 || (!pose!.whole && !UPPER.has(mover))) return { at: jointOf(bone), turn: rest }
  const change = parts.slice(0, 4) as unknown as Turn
  return { at: plus(turned(change, jointOf(bone)), parts.slice(4) as unknown as Vec), turn: times(change, rest) }
}
