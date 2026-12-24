type Vec = readonly [number, number, number]

export type Part = 'head' | 'torso' | 'limb'

/** Um pedaço do corpo: um cilindro de pontas redondas, de `from` a `to`, medido da origem do ped (direita, frente, cima). */
interface Piece {
  readonly part: Part
  /** O número dele no jogo, o que weaponDamageEvent traz em hitComponent, e o do osso, que GetPedLastDamageBone dá. */
  readonly component: number
  readonly bone: number
  readonly from: Vec
  readonly to: Vec
  readonly radius: number
}

/** O corpo do boneco (sim/src/page/figure.js) em pé. */
const STANDING: readonly Piece[] = [
  { part: 'head', component: 20, bone: 31086, from: [0, 0.01, 0.62], to: [0, 0, 0.72], radius: 0.115 },
  { part: 'torso', component: 10, bone: 24818, from: [0, 0, 0.27], to: [0, 0, 0.42], radius: 0.17 },
  { part: 'torso', component: 0, bone: 11816, from: [0, 0, -0.02], to: [0, 0, 0.2], radius: 0.16 },
  ...[1, -1].flatMap((side): Piece[] => [
    { part: 'limb', component: side > 0 ? 15 : 12, bone: side > 0 ? 40269 : 45509, from: [side * 0.21, 0, 0.36], to: [side * 0.25, -0.01, 0.12], radius: 0.06 },
    { part: 'limb', component: side > 0 ? 16 : 13, bone: side > 0 ? 28252 : 61163, from: [side * 0.25, 0, 0.12], to: [side * 0.27, 0.06, -0.16], radius: 0.05 },
    { part: 'limb', component: side > 0 ? 4 : 1, bone: side > 0 ? 51826 : 58271, from: [side * 0.09, 0, -0.08], to: [side * 0.1, 0.01, -0.48], radius: 0.09 },
    { part: 'limb', component: side > 0 ? 5 : 2, bone: side > 0 ? 36864 : 63931, from: [side * 0.1, 0.01, -0.48], to: [side * 0.11, 0, -0.95], radius: 0.07 },
  ]),
]

/** O mesmo corpo agachado: o quadril desce e o tronco vai para a frente, como `crouching` em figure.js. */
const crouch = ([a, b, h]: Vec): Vec => (h > -0.05 ? [a, b * 0.93 + (h + 0.05) * 0.37, -0.33 + (h + 0.05) * 0.93 - b * 0.37] : [a, b + 0.2, -0.33 + (h + 0.05) * 0.69])
/** E deitado de costas, como fica quem morreu ou caiu (scene.js). */
const lie = ([a, b, h]: Vec): Vec => [a, h, b - 0.86]

const posed = (pose: (point: Vec) => Vec) => STANDING.map((piece) => ({ ...piece, from: pose(piece.from), to: pose(piece.to) }))
const BODIES = { standing: STANDING, low: posed(crouch), down: posed(lie) } as const
export type Pose = keyof typeof BODIES

const dot = (p: Vec, q: Vec) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2]

/** Onde, de 0 a 1, a reta de `from` com o tamanho e o rumo de `d` entra numa esfera em `c`. */
function sphere(from: Vec, d: Vec, c: Vec, radius: number): number | undefined {
  const m: Vec = [from[0] - c[0], from[1] - c[1], from[2] - c[2]]
  const [a, b, k] = [dot(d, d), dot(m, d), dot(m, m) - radius * radius]
  if (k <= 0) return 0
  const inside = b * b - a * k
  if (inside < 0) return undefined
  const s = (-b - Math.sqrt(inside)) / a
  return s >= 0 && s <= 1 ? s : undefined
}

/** Onde ela entra num pedaço do corpo: na lateral dele ou numa das pontas. */
function enters(from: Vec, d: Vec, { from: p, to: q, radius }: Piece): number | undefined {
  const axis: Vec = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
  const m: Vec = [from[0] - p[0], from[1] - p[1], from[2] - p[2]]
  const [aa, ad, am, dd, dm] = [dot(axis, axis), dot(axis, d), dot(axis, m), dot(d, d), dot(d, m)]
  const a = aa * dd - ad * ad
  let side: number | undefined
  if (a > 1e-12) {
    const b = aa * dm - am * ad
    const inside = b * b - a * (aa * (dot(m, m) - radius * radius) - am * am)
    if (inside >= 0) {
      const s = (-b - Math.sqrt(inside)) / a
      const along = am + s * ad
      if (s >= 0 && s <= 1 && along >= 0 && along <= aa) side = s
    }
  }
  const all = [side, sphere(from, d, p, radius), sphere(from, d, q, radius)].filter((s) => s !== undefined)
  return all.length === 0 ? undefined : Math.min(...all)
}

/** O que uma bala de `from` a `from + d`, nos eixos do ped, acerta primeiro nele, e em que ponto do caminho, de 0 a 1. */
export function hitBody(from: Vec, d: Vec, pose: Pose): { readonly at: number; readonly part: Part; readonly component: number; readonly bone: number } | undefined {
  let best: { at: number; part: Part; component: number; bone: number } | undefined
  for (const piece of BODIES[pose]) {
    const at = enters(from, d, piece)
    if (at !== undefined && at < (best?.at ?? Infinity)) best = { at, part: piece.part, component: piece.component, bone: piece.bone }
  }
  return best
}

export interface Hurts {
  readonly damage: number
  readonly head: number
  readonly npcHead: number
  readonly headRange: number
  readonly limb: number
  readonly near: number
  readonly far: number
  readonly fade: number
}

/** Quanto uma bala tira de quem ela acerta em `part`, a `distance` metros, antes do colete. */
export function damageOf(weapon: Hurts, distance: number, part: Part, player: boolean, critical: boolean): number {
  const { near, far, fade } = weapon
  const lost = distance <= near || far <= near ? 0 : Math.min(1, (distance - near) / (far - near))
  const base = weapon.damage * (1 - lost * (1 - fade))
  if (part === 'head') return base * (critical && distance <= weapon.headRange ? (player ? weapon.head : weapon.npcHead) : 1)
  return part === 'limb' ? base * weapon.limb : base
}

/** Uma direção desviada até `angle` radianos, para um lado qualquer. */
export function scattered(d: Vec, angle: number, random: () => number = Math.random): [number, number, number] {
  if (angle <= 0) return [...d]
  const [far, turn] = [Math.tan(angle) * Math.sqrt(random()), random() * 2 * Math.PI]
  const flat = Math.hypot(d[0], d[1])
  const right: Vec = flat < 1e-6 ? [1, 0, 0] : [d[1] / flat, -d[0] / flat, 0]
  const up: Vec = [right[1] * d[2] - right[2] * d[1], right[2] * d[0] - right[0] * d[2], right[0] * d[1] - right[1] * d[0]]
  const [x, y] = [Math.cos(turn) * far, Math.sin(turn) * far]
  const out = [0, 1, 2].map((n) => d[n]! + right[n]! * x + up[n]! * y)
  const length = Math.hypot(...out)
  return out.map((n) => n / length) as [number, number, number]
}
