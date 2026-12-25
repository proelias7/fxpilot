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
/** Os três ossos de cada dedo, do polegar ao mínimo, da mão esquerda e da direita. O boneco não os tem: só o corpo de verdade. */
const FINGERS: readonly number[] = [
  26610, 4089, 4090, 26611, 4169, 4170, 26612, 4185, 4186, 26613, 4137, 4138, 26614, 4153, 4154,
  58866, 64016, 64017, 58867, 64096, 64097, 58868, 64112, 64113, 58869, 64064, 64065, 58870, 64080, 64081,
]
/** Os ossos que se leem de um clipe. */
export const TRACKED: readonly number[] = [...POSED, ...FINGERS]
/** Quem leva cada um de `TRACKED` que é de um dedo, na mesma ordem: a mão, ou o osso antes dele. */
const LED = FINGERS.map((_, i) => (i % 3 === 0 ? POSED.indexOf(i < 15 ? 18905 : 57005) : POSED.length + i - 1))
/** O que leva o tronco: ele e as pernas saem da raiz. */
const TRUNK = 57597
/** Os ossos que um clipe só da parte de cima move. */
const UPPER = new Set<number>()
for (const [bone, parent] of SKELETON) if (bone === 23553 || UPPER.has(parent!)) UPPER.add(bone)
for (const bone of FINGERS) UPPER.add(bone)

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

/** Onde cada osso de `SKELETON` fica nos eixos de quem o leva, no modelo dos peds do jogo: o corpo das roupas é maior que o do boneco nos ombros e nos braços. */
const PLACES: Readonly<Record<number, Vec>> = {
  0: ROOT, 58271: [0.0735, -0.0002, -0.0961], 63931: [0.4065, 0, 0], 14201: [0.413, 0, 0], 51826: [0.0735, -0.0002, 0.0961], 36864: [0.4065, 0, 0], 52301: [0.413, 0, 0],
  23553: [0.0187, -0.0101, 0], 24816: [0.0849, 0, 0], 24817: [0.0859, 0, 0], 24818: [0.1129, 0, 0], 64729: [0.218, 0.0364, 0.0319], 45509: [0.1819, 0, 0],
  61163: [0.2742, 0, 0], 18905: [0.2592, 0, 0], 10706: [0.218, 0.0364, -0.0319], 40269: [0.1819, 0, 0], 28252: [0.2742, 0, 0], 57005: [0.2592, 0, 0],
  39317: [0.2485, 0, 0], 31086: [0.1131, 0, 0],
}
/** O modelo de um ped é gravado de costas: um clipe não gira a raiz, e o corpo se vira. */
const FACING: Turn = [0, 0, 1, 0]

/** Um osso do esqueleto de um arquivo. */
export interface Bone {
  readonly tag: number
  readonly parent: number
  readonly turn: Turn
  readonly place: Vec
}

/** O que falta para vestir o boneco com um modelo de braços abertos: de cada osso de `POSED`, quem o leva, o giro que o põe como o boneco em pé e onde ele fica no modelo. */
export interface Rest {
  readonly parents: readonly number[]
  readonly turns: readonly number[]
  readonly places: readonly number[]
  /** Os dedos (FINGERS), se o esqueleto é o do próprio ped: quem leva cada um, onde ele fica no modelo, e nele o giro de quem o leva e o dele nos eixos desse. */
  readonly fingers?: { readonly parents: readonly number[]; readonly places: readonly number[]; readonly binds: readonly number[]; readonly turns: readonly number[] }
}

/** O corpo de um ped como os modelos das roupas o trazem; sem o esqueleto do ped, o de quase todos os do jogo. */
export function restOf(bones: readonly Bone[] = []): Rest {
  const own = new Map(bones.map((bone) => [bone.tag, bone]))
  const whole = SKELETON.every(([bone]) => own.has(bone))
  const bind = new Map<number, { turn: Turn; place: Vec }>()
  for (const [bone, parent, usual] of SKELETON) {
    const [turn, place] = whole ? [own.get(bone)!.turn, own.get(bone)!.place] : [bone === 0 ? FACING : usual, PLACES[bone] ?? ([0, 0, 0] as const)]
    const above = parent === undefined ? undefined : bind.get(parent)!
    bind.set(bone, above === undefined ? { turn, place } : { turn: unit(times(above.turn, turn)), place: plus(above.place, turned(above.turn, place)) })
  }
  const round = (value: number) => Math.round(value * 1e5) / 1e5
  const fingers = whole && FINGERS.every((bone) => own.has(bone)) ? { parents: LED, places: [] as number[], binds: [] as number[], turns: [] as number[] } : undefined
  if (fingers !== undefined) for (const [i, bone] of FINGERS.entries()) {
    const [above, { turn, place }] = [bind.get(TRACKED[LED[i]!]!)!, own.get(bone)!]
    const at = plus(above.place, turned(above.turn, place))
    bind.set(bone, { turn: unit(times(above.turn, turn)), place: at })
    fingers.places.push(...at.map(round))
    fingers.binds.push(...above.turn.map(round))
    fingers.turns.push(...turn.map(round))
  }
  return {
    ...(fingers && { fingers }),
    parents: SKELETON.map(([, parent]) => (parent === undefined ? -1 : POSED.indexOf(parent))),
    turns: SKELETON.flatMap(([bone]) => times(REST.get(bone)!.turn, back(bind.get(bone)!.turn)).map(round)),
    places: SKELETON.flatMap(([bone]) => bind.get(bone)!.place.map(round)),
  }
}

/** Leva um ponto do modelo, preso a um osso, para onde ele fica com o ped em pé e a sola plana, como a tela o põe. */
export function standing({ parents, turns, places }: Rest): (bone: number, point: Vec) => Vec {
  const vec = (list: readonly number[], bone: number) => list.slice(bone * 3, bone * 3 + 3) as unknown as Vec
  const turnOf = (bone: number) => ([14201, 52301].includes(POSED[bone]!) ? FACING : (turns.slice(bone * 4, bone * 4 + 4) as unknown as Turn))
  const spots: Vec[] = []
  // Um dedo vai com a mão dele.
  const led = (bone: number) => (bone < parents.length ? bone : POSED.indexOf(bone - parents.length < 15 ? 18905 : 57005))
  parents.forEach((above, bone) => spots.push(above < 0 ? vec(places, bone) : plus(spots[above]!, turned(turnOf(above), minus(vec(places, bone), vec(places, above))))))
  return (bone, point) => plus(spots[led(bone)]!, turned(turnOf(led(bone)), minus(point, vec(places, led(bone)))))
}

/** Os ossos do esqueleto dos peds do jogo, na ordem em que as peças de roupa os citam, e quem leva cada um. */
const NUMBERED = '0 11816 58271 63931 14201 2108 65245 57717 64157 60734 4115 46078 50201 24589 51826 36864 52301 20781 35502 24806 34414 62948 45075 16335 30482 20899 23639 6442 3515 16562 49473 52667 39785 34545 57597 23553 24816 24817 24818 64729 45509 61163 18905 26610 4089 4090 35939 24504 26611 4169 4170 35923 26612 4185 4186 26613 4137 4138 26614 4153 4154 60309 36029 41540 51082 61007 5232 22711 10706 40269 28252 57005 58866 64016 64017 11363 27064 58867 64096 64097 11347 58868 64112 64113 58869 64064 64065 58870 64080 64081 28422 6286 61259 26875 43810 37119 2992 39317 31086 12844 50788 5749 65068 58331 45750 25260 21550 29868 43536 27474 19336 1356 11174 37193 20178 61839 20279 17719 46240 17188 20623 47419 49979 47495 35731 64654 34911 56604'.split(' ').map(Number)
const ABOVE = '-1 0 1 2 3 4 4 4 4 8 3 2 2 2 1 14 15 16 16 16 16 20 15 14 14 14 1 1 1 28 28 1 31 31 0 34 35 36 37 38 39 40 41 42 43 44 44 43 42 48 49 48 42 52 53 42 55 56 42 58 59 42 42 42 42 41 40 40 38 68 69 70 71 72 73 73 72 71 77 78 77 71 81 82 71 84 85 71 87 88 71 71 71 71 70 69 69 38 97 98 98 98 98 102 102 102 102 102 102 102 102 102 102 102 102 114 115 115 102 118 119 120 120 119 97 38 38 0'.split(' ').map(Number)
/** Os que o jogo mexe por conta própria, e que aqui vão com a coxa: sem isso a calça ficaria para trás na virilha. */
const THIGHS: Readonly<Record<number, number>> = { 23639: 58271, 16562: 58271, 39785: 58271, 6442: 51826, 49473: 51826, 34545: 51826 }

/** Destes, os que dobram só metade do que a coxa dobra: levam a barra das camisas. */
const HALVES = new Set([16562, 39785, 49473, 34545])
/** De cada osso de um esqueleto, quem mais o leva, meio a meio com o de `carriersOf`: o quadril, nos que dobram metade. */
export const sharersOf = (bones?: readonly Pick<Bone, 'tag'>[]): (number | undefined)[] => (bones?.map(({ tag }) => tag) ?? NUMBERED).map((tag) => (HALVES.has(tag) ? 0 : undefined))

/** De cada osso de um esqueleto, qual de `moved` o leva: o rosto vai com a cabeça, e os dedos, com a mão se não estão entre eles. */
export function carriersOf(bones: readonly Pick<Bone, 'tag' | 'parent'>[] = NUMBERED.map((tag, i) => ({ tag, parent: ABOVE[i]! })), moved: readonly number[] = POSED): number[] {
  const carriers: number[] = []
  for (const { tag, parent } of bones) {
    const own = moved.indexOf(THIGHS[tag] ?? tag)
    // Quem leva um osso vem sempre antes dele.
    carriers.push(own >= 0 ? own : (carriers[parent] ?? 0))
  }
  return carriers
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
  /** Se o tronco fica virado para onde este clipe o vira, e não para onde as pernas viram: quem mira anda de lado sem tirar a arma do alvo. */
  readonly facing?: boolean
}

/** O corpo de um ped tocando um ou mais clipes. */
export interface Pose {
  /** De cada osso de `POSED`, o giro (4 números) e o passo (3) que levam a parte dele do ped em pé para a pose. */
  readonly parts: readonly number[]
  /** Se o clipe também leva o quadril e as pernas; senão eles seguem andando ou parados. */
  readonly whole: boolean
  /** Quanto da pose aparece, de 0 a 1. */
  readonly weight: number
  /** O giro de cada osso dos dedos (FINGERS) nos eixos de quem o leva, 4 números, ou null se nenhum clipe o move; sem valor se não move nenhum. */
  readonly fingers?: readonly (readonly number[] | null)[]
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
  for (const { clip, seconds, upper, weight: own, facing } of playing) {
    let moved = false
    const base = new Map<number, Turn>()
    for (const layer of clip.layers) {
      const frame = frameOf(layer, seconds)
      for (const track of layer.tracks) {
        if (facing && track.kind === TURN && (track.bone === 0 || track.bone === TRUNK)) base.set(track.bone, sample(track, 4, frame) as unknown as Turn)
        if (upper && !UPPER.has(track.bone)) continue
        if (track.kind === TURN && (REST.has(track.bone) || FINGERS.includes(track.bone))) {
          const turn = sample(track, 4, frame) as unknown as Turn
          const under = locals.get(track.bone)
          locals.set(track.bone, under === undefined ? turn : toward(under, turn, own))
          moved ||= REST.has(track.bone)
        } else if (track.kind === PLACE && track.bone === 0) {
          const to = minus(sample(track, 3, frame) as unknown as Vec, ROOT)
          const from = root
          root = from === undefined ? to : plus(from, minus(to, from).map((n) => n * own) as unknown as Vec)
        }
      }
    }
    if (base.has(TRUNK)) {
      const legs = locals.get(0) ?? REST.get(0)!.local
      const turn = times(back(legs), times(base.get(0) ?? REST.get(0)!.local, base.get(TRUNK)!))
      locals.set(TRUNK, toward(locals.get(TRUNK) ?? REST.get(TRUNK)!.local, turn, own))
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
  const fingers = FINGERS.map((bone) => locals.get(bone)?.map((value) => Math.round(value * 1e3) / 1e3) ?? null)
  return { parts: parts.map((value) => Math.round(value * 1e4) / 1e4), whole, weight: Math.round(weight * 100) / 100, ...(fingers.some((turn) => turn !== null) && { fingers }) }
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
