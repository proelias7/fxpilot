import type { Vec3 } from './rsc.ts'

/** Lado das células da grade, em metros. */
const CELL = 2
/** Uma face menos inclinada que isto (componente z da normal) é chão; as outras são parede ou teto. */
export const WALKABLE = 0.6

export interface Hit {
  readonly point: Vec3
  readonly normal: Vec3
  readonly distance: number
  /** O raio saiu por trás da face: quem olha está dentro de um sólido ou embaixo do chão. */
  readonly back: boolean
}

/** Os limites de uma lista de triângulos, e quantos são. */
export interface Extent {
  readonly min: Vec3
  readonly max: Vec3
  readonly count: number
}

/** `triangles`: 9 números por triângulo. */
export function extentOf(triangles: Float32Array): Extent {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < triangles.length; i++) {
    const axis = i % 3
    const v = triangles[i]!
    if (v < min[axis]!) min[axis] = v
    if (v > max[axis]!) max[axis] = v
  }
  return { min, max, count: triangles.length / 9 }
}

/** A colisão de um arquivo de mapa. Só os limites ficam na memória; os triângulos são lidos quando alguém chega perto. */
export class Piece {
  readonly min: Vec3
  readonly max: Vec3
  /** Quando foi visitada pela última vez. */
  used = 0
  readonly #read: () => Float32Array<ArrayBuffer>
  #grid: Grid | undefined

  /** `read` lê os triângulos, em coordenadas do mundo. */
  constructor({ min, max }: Extent, read: () => Float32Array<ArrayBuffer>) {
    this.min = min
    this.max = max
    this.#read = read
  }

  /** Bytes que os triângulos ocupam agora; zero se não estão na memória. */
  get bytes(): number {
    return this.#grid?.bytes ?? 0
  }

  load(): void {
    this.used = performance.now()
    this.#grid ??= new Grid(cellsOf(this.#read(), this.min, this.max), this.min)
  }

  /** Recebe o que outra thread leu; se alguém já precisou da colisão antes, vale a que está aqui. */
  adopt(cells: Cells): void {
    this.used = performance.now()
    this.#grid ??= new Grid(cells, this.min)
  }

  drop(): void {
    this.#grid = undefined
  }

  overlaps(minX: number, minY: number, maxX: number, maxY: number): boolean {
    return minX <= this.max[0] && maxX >= this.min[0] && minY <= this.max[1] && maxY >= this.min[1]
  }

  /** Visita uma vez cada triângulo (a lista e o índice nela) das células que tocam o retângulo. */
  within(minX: number, minY: number, maxX: number, maxY: number, visit: (t: Float32Array, i: number) => void): void {
    this.load()
    this.#grid!.within(minX, minY, maxX, maxY, visit)
  }

  /** O mesmo com as células em que a reta de `from` a `from + d` passa, do começo dela até a fração que `visit` devolver. */
  along(from: Vec3, d: Vec3, visit: (t: Float32Array, i: number) => number): void {
    this.load()
    this.#grid!.along(from, d, visit)
  }
}

/** Triângulos numa grade 2D: em que lista de `items` estão os de cada célula. Passa de uma thread à outra. */
export interface Cells {
  readonly triangles: Float32Array<ArrayBuffer>
  readonly columns: number
  readonly rows: number
  /** Onde começa a lista de cada célula em `items`, com um fim a mais. */
  readonly starts: Uint32Array<ArrayBuffer>
  readonly items: Uint32Array<ArrayBuffer>
}

const cellOf = (value: number, min: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor((value - min) / CELL)))

export function cellsOf(triangles: Float32Array<ArrayBuffer>, min: Vec3, max: Vec3): Cells {
  const [columns, rows] = [Math.floor((max[0] - min[0]) / CELL) + 1, Math.floor((max[1] - min[1]) / CELL) + 1]
  const eachCell = (visit: (cell: number, triangle: number) => void) => {
    const t = triangles
    for (let i = 0; i < t.length; i += 9) {
      const x0 = cellOf(Math.min(t[i]!, t[i + 3]!, t[i + 6]!), min[0], columns)
      const x1 = cellOf(Math.max(t[i]!, t[i + 3]!, t[i + 6]!), min[0], columns)
      const y0 = cellOf(Math.min(t[i + 1]!, t[i + 4]!, t[i + 7]!), min[1], rows)
      const y1 = cellOf(Math.max(t[i + 1]!, t[i + 4]!, t[i + 7]!), min[1], rows)
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) visit(y * columns + x, i)
    }
  }
  // Duas passadas: conta quantos triângulos há em cada célula, depois os distribui.
  const starts = new Uint32Array(columns * rows + 1)
  eachCell((cell) => starts[cell + 1]!++)
  for (let i = 1; i < starts.length; i++) starts[i]! += starts[i - 1]!
  const items = new Uint32Array(starts[starts.length - 1]!)
  const next = starts.slice()
  eachCell((cell, triangle) => {
    items[next[cell]!++] = triangle
  })
  return { triangles, columns, rows, starts, items }
}

class Grid {
  readonly #cells: Cells
  readonly #min: Vec3
  /** Marca de visita por triângulo, para não testar duas vezes o que está em várias células. */
  readonly #seen: Uint32Array
  #visit = 0

  constructor(cells: Cells, min: Vec3) {
    this.#cells = cells
    this.#min = min
    this.#seen = new Uint32Array(cells.triangles.length / 9)
  }

  get bytes(): number {
    const { triangles, starts, items } = this.#cells
    return triangles.byteLength + this.#seen.byteLength + starts.byteLength + items.byteLength
  }

  within(minX: number, minY: number, maxX: number, maxY: number, visit: (t: Float32Array, i: number) => void): void {
    const mark = ++this.#visit
    const { triangles, columns, rows, starts, items } = this.#cells
    const [x, y] = this.#min
    const [x0, x1, y0, y1] = [cellOf(minX, x, columns), cellOf(maxX, x, columns), cellOf(minY, y, rows), cellOf(maxY, y, rows)]
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const cell = y * columns + x
        for (let k = starts[cell]!; k < starts[cell + 1]!; k++) {
          const i = items[k]!
          if (this.#seen[i / 9] === mark) continue
          this.#seen[i / 9] = mark
          visit(triangles, i)
        }
      }
    }
  }
  along(from: Vec3, d: Vec3, visit: (t: Float32Array, i: number) => number): void {
    const mark = ++this.#visit
    const { triangles, columns, rows, starts, items } = this.#cells
    const [x, y] = this.#min
    const [first, last] = [cellOf(from[0], x, columns), cellOf(from[0] + d[0], x, columns)]
    const step = first <= last ? 1 : -1
    let until = 1
    for (let column = first; column !== last + step; column += step) {
      const [enter, leave] = clip(from[0], d[0], x + column * CELL, x + (column + 1) * CELL)
      if (enter > leave) continue
      if (enter > until) return
      // Um fio de folga: um ponto bem na divisa pode cair na célula vizinha.
      const [a, b] = [from[1] + d[1] * enter, from[1] + d[1] * leave]
      const [low, high] = [cellOf(Math.min(a, b) - 0.01, y, rows), cellOf(Math.max(a, b) + 0.01, y, rows)]
      for (let row = low; row <= high; row++) {
        const cell = row * columns + column
        for (let k = starts[cell]!; k < starts[cell + 1]!; k++) {
          const i = items[k]!
          if (this.#seen[i / 9] === mark) continue
          this.#seen[i / 9] = mark
          until = visit(triangles, i)
        }
      }
    }
  }
}

/** Que fração de uma reta fica entre `low` e `high` num dos eixos; de `enter` > `leave`, nenhuma. */
export function clip(from: number, d: number, low: number, high: number): [enter: number, leave: number] {
  if (d === 0) return from < low || from > high ? [1, 0] : [0, 1]
  const [a, b] = [(low - from) / d, (high - from) / d]
  return [Math.max(0, Math.min(a, b)), Math.min(1, Math.max(a, b))]
}

/** Normal do triângulo `i` pela ordem dos vértices, que no jogo aponta para fora do sólido; nula se ele não tem área. */
export function facingOf(t: Float32Array, i: number): Vec3 {
  const [ax, ay, az] = [t[i + 3]! - t[i]!, t[i + 4]! - t[i + 1]!, t[i + 5]! - t[i + 2]!]
  const [bx, by, bz] = [t[i + 6]! - t[i]!, t[i + 7]! - t[i + 1]!, t[i + 8]! - t[i + 2]!]
  const n: Vec3 = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
  const length = Math.hypot(...n)
  return length === 0 ? [0, 0, 0] : [n[0] / length, n[1] / length, n[2] / length]
}

/** A mesma normal, sempre com z para cima. */
export function normalOf(t: Float32Array, i: number): Vec3 {
  const n = facingOf(t, i)
  return n[2] < 0 ? [-n[0], -n[1], -n[2]] : n
}

/** Altura do triângulo `i` em (x, y), se ele passa por ali visto de cima. */
export function heightAt(t: Float32Array, i: number, x: number, y: number): number | undefined {
  const [x0, y0, x1, y1, x2, y2] = [t[i]!, t[i + 1]!, t[i + 3]!, t[i + 4]!, t[i + 6]!, t[i + 7]!]
  // A maioria dos triângulos da célula não passa por ali.
  if ((x < x0 && x < x1 && x < x2) || (x > x0 && x > x1 && x > x2)) return undefined
  if ((y < y0 && y < y1 && y < y2) || (y > y0 && y > y1 && y > y2)) return undefined
  const d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
  if (Math.abs(d) < 1e-9) return undefined
  const a = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / d
  const b = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / d
  const c = 1 - a - b
  // Folga mínima: sem ela o ponto cai na fresta entre dois triângulos vizinhos.
  if (a < -1e-5 || b < -1e-5 || c < -1e-5) return undefined
  return a * t[i + 2]! + b * t[i + 5]! + c * t[i + 8]!
}

/** Distância (em unidades de `d`) até o triângulo `i` pelo raio `o + s * d`, dos dois lados dele. */
export function rayTriangle(t: Float32Array, i: number, o: Vec3, d: Vec3): number | undefined {
  const [e1x, e1y, e1z] = [t[i + 3]! - t[i]!, t[i + 4]! - t[i + 1]!, t[i + 5]! - t[i + 2]!]
  const [e2x, e2y, e2z] = [t[i + 6]! - t[i]!, t[i + 7]! - t[i + 1]!, t[i + 8]! - t[i + 2]!]
  const [px, py, pz] = [d[1] * e2z - d[2] * e2y, d[2] * e2x - d[0] * e2z, d[0] * e2y - d[1] * e2x]
  const det = e1x * px + e1y * py + e1z * pz
  if (Math.abs(det) < 1e-10) return undefined
  const [sx, sy, sz] = [o[0] - t[i]!, o[1] - t[i + 1]!, o[2] - t[i + 2]!]
  const u = (sx * px + sy * py + sz * pz) / det
  if (u < 0 || u > 1) return undefined
  const [qx, qy, qz] = [sy * e1z - sz * e1y, sz * e1x - sx * e1z, sx * e1y - sy * e1x]
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det
  if (v < 0 || u + v > 1) return undefined
  return (e2x * qx + e2y * qy + e2z * qz) / det
}

/** Ponto do triângulo `i` mais perto de `p` (Ericson, Real-Time Collision Detection, 5.1.5). */
export function closestPoint(t: Float32Array, i: number, p: Vec3): Vec3 {
  const a: Vec3 = [t[i]!, t[i + 1]!, t[i + 2]!]
  const ab: Vec3 = [t[i + 3]! - a[0], t[i + 4]! - a[1], t[i + 5]! - a[2]]
  const ac: Vec3 = [t[i + 6]! - a[0], t[i + 7]! - a[1], t[i + 8]! - a[2]]
  const at = (v: number, w: number): Vec3 => [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]
  const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]
  const [d1, d2] = [dot(ab, ap), dot(ac, ap)]
  if (d1 <= 0 && d2 <= 0) return at(0, 0)
  const bp: Vec3 = [ap[0] - ab[0], ap[1] - ab[1], ap[2] - ab[2]]
  const [d3, d4] = [dot(ab, bp), dot(ac, bp)]
  if (d3 >= 0 && d4 <= d3) return at(1, 0)
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0)
  const cp: Vec3 = [ap[0] - ac[0], ap[1] - ac[1], ap[2] - ac[2]]
  const [d5, d6] = [dot(ab, cp), dot(ac, cp)]
  if (d6 >= 0 && d5 <= d6) return at(0, 1)
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6))
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6))
    return at(1 - w, w)
  }
  const sum = va + vb + vc
  return sum === 0 ? at(0, 0) : at(vb / sum, vc / sum)
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
