import { apply, compose, IDENTITY, Rsc, type Transform, type Vec3 } from './rsc.ts'

/** Recebe cada triângulo de colisão, já em coordenadas do destino. */
export type Emit = (a: Vec3, b: Vec3, c: Vec3) => void

const TYPE = { sphere: 0, capsule: 1, box: 3, geometry: 4, bvh: 8, composite: 10, disc: 12, cylinder: 13 } as const

/** Lê o conjunto de colisões (phBound) em `at` e os filhos dele. */
export function readBounds(rsc: Rsc, at: number, transform: Transform, emit: Emit): void {
  switch (rsc.u8(at + 0x10)) {
    case TYPE.composite:
      return composite(rsc, at, transform, emit)
    case TYPE.geometry:
    case TYPE.bvh:
      return geometry(rsc, at, transform, emit)
    case TYPE.sphere:
    case TYPE.capsule:
    case TYPE.box:
    case TYPE.disc:
    case TYPE.cylinder:
      // Formas simples: a caixa delas basta para planta, parede e chão.
      return box(rsc.vec3(at + 0x30), rsc.vec3(at + 0x20), transform, emit)
  }
}

function composite(rsc: Rsc, at: number, transform: Transform, emit: Emit): void {
  const children = rsc.pointer(at + 0x70)
  const matrices = rsc.pointer(at + 0x78)
  if (children === undefined) return
  for (let i = 0; i < rsc.u16(at + 0xa0); i++) {
    const child = rsc.pointer(children + i * 8)
    if (child === undefined) continue
    let local = IDENTITY
    if (matrices !== undefined) {
      const m = matrices + i * 64
      local = [0, 16, 32, 48].flatMap((row) => rsc.vec3(m + row))
    }
    readBounds(rsc, child, compose(transform, local), emit)
  }
}

function geometry(rsc: Rsc, at: number, transform: Transform, emit: Emit): void {
  const polygons = rsc.pointer(at + 0x88)
  const vertices = rsc.pointer(at + 0xb0)
  if (polygons === undefined || vertices === undefined) return
  const quantum = rsc.vec3(at + 0x90)
  const center = rsc.vec3(at + 0xa0)
  const vertexCount = rsc.u32(at + 0xd0)
  const points: Vec3[] = new Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) {
    const v = vertices + i * 6
    points[i] = apply(
      transform,
      rsc.i16(v) * quantum[0] + center[0],
      rsc.i16(v + 2) * quantum[1] + center[1],
      rsc.i16(v + 4) * quantum[2] + center[2],
    )
  }
  const point = (at: number) => points[rsc.u16(at) & 0x7fff]
  for (let i = 0; i < rsc.u32(at + 0xd4); i++) {
    const p = polygons + i * 16
    // Os 3 bits baixos do primeiro byte dizem o tipo: 0 triângulo, 1 esfera, 2 cápsula, 3 caixa, 4 cilindro.
    const type = rsc.u8(p) & 7
    if (type === 0) {
      const [a, b, c] = [point(p + 4), point(p + 6), point(p + 8)]
      if (a && b && c) emit(a, b, c)
    } else if (type === 1) {
      const c = point(p + 2)
      if (c) around(c, c, rsc.f32(p + 4), emit)
    } else if (type === 2 || type === 4) {
      const [a, b] = [point(p + 2), point(p + 8)]
      if (a && b) around(a, b, rsc.f32(p + 4), emit)
    } else if (type === 3) {
      const corners = [point(p + 4), point(p + 6), point(p + 8), point(p + 10)]
      if (corners.every((v) => v !== undefined)) diagonalBox(corners as Vec3[], emit)
    }
  }
}

/** A caixa alinhada aos eixos em volta de um segmento com raio. */
function around(a: Vec3, b: Vec3, radius: number, emit: Emit): void {
  const min = a.map((v, i) => Math.min(v, b[i]!) - radius) as Vec3
  const max = a.map((v, i) => Math.max(v, b[i]!) + radius) as Vec3
  box(min, max, IDENTITY, emit)
}

/** As 12 faces de uma caixa pelos 8 cantos: o bit 0 do índice é o eixo 1, o bit 1 o 2, o bit 2 o 3. */
const FACES = [
  [0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1],
  [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3],
] as const

function faces(corners: readonly Vec3[], emit: Emit): void {
  for (const [a, b, c] of FACES) emit(corners[a]!, corners[b]!, corners[c]!)
}

function box(min: Vec3, max: Vec3, transform: Transform, emit: Emit): void {
  const corners = Array.from({ length: 8 }, (_, i) =>
    apply(transform, i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]),
  )
  faces(corners, emit)
}

/** Caixa gravada por 4 cantos não vizinhos (um tetraedro inscrito): o centro é a média deles. */
function diagonalBox([a, b, c, d]: readonly Vec3[], emit: Emit): void {
  const mid = (p: Vec3, q: Vec3): Vec3 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]
  const center = mid(mid(a!, b!), mid(c!, d!))
  // As diagonais de faces opostas dão os meio-eixos: do centro ao meio de cada par.
  const axes = [mid(a!, b!), mid(a!, c!), mid(a!, d!)].map((m) => m.map((v, i) => v - center[i]!))
  const corners = Array.from({ length: 8 }, (_, i) =>
    center.map((v, k) => axes.reduce((sum, axis, n) => sum + (i & (1 << n) ? axis[k]! : -axis[k]!), v)),
  ) as Vec3[]
  faces(corners, emit)
}

/** Colisões de um .ybn. */
export function readYbn(bytes: Uint8Array, emit: Emit): void {
  readBounds(new Rsc(bytes), 0, IDENTITY, emit)
}

/** Colisão embutida num .ydr, em coordenadas do modelo. Muitos mapas só têm essa. */
export function readYdr(bytes: Uint8Array, emit: Emit): void {
  const rsc = new Rsc(bytes)
  const bound = rsc.pointer(0xc8)
  if (bound !== undefined) readBounds(rsc, bound, IDENTITY, emit)
}
