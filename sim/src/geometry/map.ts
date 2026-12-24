import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { readYbn, readYdr } from './bounds.ts'
import { closestPoint, type Extent, extentOf, facingOf, heightAt, type Hit, normalOf, Piece, rayTriangle, WALKABLE } from './collision.ts'
import { joaat, type MapEntity, readYmap } from './meta.ts'
import { apply, fromQuaternion, Rsc, type Transform, UnreadableResource, type Vec3 } from './rsc.ts'

/** Raio e alturas (acima do chão) das esferas que fazem o corpo do ped. */
const BODY_RADIUS = 0.3
const BODY = [0.65, 1.1, 1.55]
/** O que o ped sobe sem pular, e quanto pode descer num passo sem cair. */
export const STEP = 0.55
/** Da origem do ped até a sola do pé. */
export const PED_HEIGHT = 1

export interface MapFile {
  /** Caminho do arquivo a partir da pasta de resources. */
  readonly path: string
  readonly resource: string
  readonly pieces: number
  readonly triangles: number
}

export interface MapReport {
  readonly files: readonly MapFile[]
  /** Arquivos que não deram para ler, pelo motivo (o escrow do Cfx é o comum). */
  readonly unreadable: Readonly<Record<string, readonly string[]>>
  readonly triangles: number
  readonly ms: number
}

/** Um pedaço de colisão: de que arquivo sai e onde fica. */
interface Source extends Extent {
  readonly file: string
  /** A colisão está dentro de um modelo (.ydr), e não num .ybn. */
  readonly model: boolean
  readonly transform: Transform | undefined
}

/** Um lugar em volta do qual nada se sabe. */
interface Blind {
  readonly x: number
  readonly y: number
  readonly radius: number
}

/** O que se sabe dos mapas depois de os ler todos, sem os triângulos: passa de uma thread à outra. */
export interface MapIndex {
  readonly sources: readonly Source[]
  readonly blind: readonly Blind[]
  readonly report: MapReport
}

/** Fatia do mapa para desenhar a planta: paredes cortadas na altura do peito e o chão que aparece dela. */
export interface Plan {
  /** x1, y1, x2, y2 por segmento. */
  readonly walls: number[]
  /** x1, y1, x2, y2, x3, y3, z médio por triângulo. */
  readonly floors: number[]
}

/** O que há numa coordenada. `unknown` nunca quer dizer livre: é o mapa base do GTA ou um mapa que não deu para ler. */
export interface Spot {
  readonly status: 'free' | 'blocked' | 'unknown'
  readonly reason?: 'wall' | 'solid' | 'below_ground' | 'in_air' | 'no_geometry' | 'unreadable_map'
  /** Altura do chão ali embaixo. */
  readonly ground?: number
  /** Metros da coordenada até o chão. */
  readonly above_ground?: number
}

export interface Standing {
  readonly x: number
  readonly y: number
  /** Altura do chão. */
  readonly z: number
  readonly distance: number
}

/** A CDS de um ped fica a 1 m do chão e a de um script costuma ser a do próprio chão: as duas valem, com folga. */
const ABOVE = PED_HEIGHT + 0.3
const BELOW = 0.3
/** Acima disto, o mapa base pode ter outro chão no meio do caminho. */
const MAX_AIR = 10
/** Até onde se procura parede e teto em volta de uma coordenada. */
const SIGHT = 60

/** Quanto de colisão fica na memória, em bytes, e por quantos ms o que alguém usou não sai mesmo acima disso. */
const [ROOM, KEPT] = [32 * 1024 * 1024, 10_000]

/** Distância máxima de um caminho a pé, em metros. */
const MAX_PATH = 2000

/** Lê os mapas das pastas de resources dadas (nome e caminho no disco). */
export function indexMap(resources: readonly { name: string; path: string }[], root: string): MapIndex {
  const started = performance.now()
  const sources: Source[] = []
  const blind: Blind[] = []
  const files: MapFile[] = []
  const unreadable: Record<string, string[]> = {}
  const bounds = new Map<number, Asset>()
  const models = new Map<number, Asset>()
  const entities: MapEntity[] = []
  const seen = new Set<number>()
  const attempt = (asset: Asset, read: () => void) => {
    try {
      read()
      seen.add(joaat(asset.name))
    } catch (error) {
      // Um arquivo fora do padrão não derruba os outros.
      const reason = error instanceof UnreadableResource ? error.message : 'formato inesperado'
      ;(unreadable[reason] ??= []).push(asset.path)
    }
  }
  for (const resource of resources) {
    for (const asset of streamed(resource, root)) {
      const name = joaat(asset.name)
      if (asset.extension === 'ybn') bounds.set(name, asset)
      else if (asset.extension === 'ydr') models.set(name, asset)
      else attempt(asset, () => entities.push(...readYmap(new Rsc(readFileSync(asset.file)))))
    }
  }
  const place = (asset: Asset, transforms: readonly (Transform | undefined)[]) =>
    attempt(asset, () => {
      const { file } = asset
      const model = asset.extension === 'ydr'
      const local = trianglesOf({ file, model, transform: undefined })
      if (local.length === 0) return
      for (const transform of transforms) sources.push({ file, model, transform, ...extentOf(transform === undefined ? local : moved(local, transform)) })
      files.push({ path: asset.path, resource: asset.resource, pieces: transforms.length, triangles: local.length / 9 })
    })
  const placed = new Map<number, MapEntity[]>()
  for (const entity of entities) {
    const list = placed.get(entity.archetype)
    if (list === undefined) placed.set(entity.archetype, [entity])
    else list.push(entity)
  }
  // O .ybn de um interior fica onde o .ymap o põe; os outros já estão em coordenadas do mundo.
  for (const [name, asset] of bounds) {
    const interiors = placed.get(name)?.filter((entity) => entity.mlo) ?? []
    place(asset, interiors.length > 0 ? interiors.map(transformOf) : [undefined])
  }
  // Peças soltas de um .ymap têm a colisão dentro do próprio modelo.
  for (const [name, asset] of models) {
    const uses = placed.get(name)?.filter((entity) => !entity.mlo) ?? []
    if (uses.length > 0 && !bounds.has(name)) place(asset, uses.map(transformOf))
  }
  for (const { archetype, mlo, position } of entities) {
    // Um objeto que não veio nas resources é do jogo base; um interior sem colisão é sempre um buraco.
    if (seen.has(archetype) || !(mlo || models.has(archetype))) continue
    blind.push({ x: position[0], y: position[1], radius: mlo ? 40 : 4 })
  }
  const triangles = sources.reduce((sum, { count }) => sum + count, 0)
  return { sources, blind, report: { files, unreadable, triangles, ms: Math.round(performance.now() - started) } }
}

/** Os triângulos de um pedaço, lidos do arquivo e postos no lugar. */
function trianglesOf({ file, model, transform }: Pick<Source, 'file' | 'model' | 'transform'>): Float32Array {
  const read = model ? readYdr : readYbn
  const local = collect((emit) => read(readFileSync(file), emit))
  return transform === undefined ? local : moved(local, transform)
}

/** O mapa que as resources trazem na pasta stream: colisão, chão e linha de visão. O mapa base do GTA não faz parte. */
export class GameMap {
  readonly #pieces: Piece[] = []
  #plan: { readonly key: string; readonly plan: Plan } | undefined
  /** Onde há um mapa que não deu para ler, e o raio em volta em que nada se sabe. */
  readonly #blind: Blind[] = []
  report: MapReport = { files: [], unreadable: {}, triangles: 0, ms: 0 }

  get empty(): boolean {
    return this.#pieces.length === 0
  }

  /** Quantos arquivos de mapa não deram para ler, por motivo. */
  get unreadable(): Record<string, number> {
    return Object.fromEntries(Object.entries(this.report.unreadable).map(([reason, files]) => [reason, files.length]))
  }

  /** `read` lê os mesmos triângulos de novo: eles não ficam na memória. */
  add(triangles: Float32Array, read = () => triangles): void {
    if (triangles.length > 0) this.#pieces.push(new Piece(extentOf(triangles), read))
  }

  /** Passa a valer o que indexMap leu. */
  fill({ sources, blind, report }: MapIndex): void {
    for (const source of sources) {
      this.#pieces.push(
        new Piece(source, () => {
          try {
            return trianglesOf(source)
          } catch {
            // Apagado ou trocado no meio do teste: dali em diante não há nada ali.
            return new Float32Array()
          }
        }),
      )
    }
    this.#blind.push(...blind)
    this.report = report
  }

  #near(x: number, y: number, radius: number, visit: (t: Float32Array, i: number) => void): void {
    for (const piece of this.#pieces) this.#within(piece, x - radius, y - radius, x + radius, y + radius, visit)
  }

  #within(piece: Piece, minX: number, minY: number, maxX: number, maxY: number, visit: (t: Float32Array, i: number) => void): void {
    if (!piece.overlaps(minX, minY, maxX, maxY)) return
    if (piece.bytes === 0) {
      piece.load()
      this.#makeRoom()
    }
    piece.within(minX, minY, maxX, maxY, visit)
  }

  /** Tira da memória a colisão de onde ninguém passa há mais tempo. */
  #makeRoom(): void {
    const loaded = this.#pieces.filter(({ bytes }) => bytes > 0).sort((a, b) => a.used - b.used)
    let bytes = loaded.reduce((sum, piece) => sum + piece.bytes, 0)
    const recent = performance.now() - KEPT
    for (const piece of loaded) {
      if (bytes <= ROOM || piece.used > recent) return
      bytes -= piece.bytes
      piece.drop()
    }
  }

  /** Altura do chão mais alto em (x, y) até `z`, ou undefined se não há nada ali embaixo. */
  ground(x: number, y: number, z: number): number | undefined {
    let best: number | undefined
    this.#near(x, y, 0, (t, i) => {
      const height = heightAt(t, i, x, y)
      if (height === undefined || height > z || (best !== undefined && height <= best)) return
      if (normalOf(t, i)[2] >= WALKABLE) best = height
    })
    return best
  }

  /** O primeiro ponto do mapa no segmento de `from` a `to`. */
  ray(from: Vec3, to: Vec3): Hit | undefined {
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
    let best = 1
    let hit: { t: Float32Array; i: number } | undefined
    const low = Math.min(from[2], to[2])
    const high = Math.max(from[2], to[2])
    for (const piece of this.#pieces) {
      const visit = (t: Float32Array, i: number) => {
        if (t[i + 2]! < low && t[i + 5]! < low && t[i + 8]! < low) return
        if (t[i + 2]! > high && t[i + 5]! > high && t[i + 8]! > high) return
        const s = rayTriangle(t, i, from, d)
        if (s !== undefined && s >= 0 && s <= best) {
          best = s
          hit = { t, i }
        }
      }
      // Em pedaços curtos, para um raio longo na diagonal não varrer o retângulo inteiro.
      const pieces = Math.max(1, Math.ceil(Math.hypot(d[0], d[1]) / 16))
      for (let k = 0; k < pieces && k / pieces <= best; k++) {
        const [x0, y0] = [from[0] + (d[0] * k) / pieces, from[1] + (d[1] * k) / pieces]
        const [x1, y1] = [from[0] + (d[0] * (k + 1)) / pieces, from[1] + (d[1] * (k + 1)) / pieces]
        this.#within(piece, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1), visit)
      }
    }
    if (hit === undefined) return undefined
    const normal = facingOf(hit.t, hit.i)
    const back = normal[0] * d[0] + normal[1] * d[1] + normal[2] * d[2] > 0
    // A normal aponta para quem olha.
    const away = back ? -1 : 1
    return {
      point: [from[0] + d[0] * best, from[1] + d[1] * best, from[2] + d[2] * best],
      normal: [normal[0] * away, normal[1] * away, normal[2] * away],
      distance: Math.hypot(...d) * best,
      back,
    }
  }

  /** Se um corpo com os pés em `feet` encosta em alguma parede, móvel ou teto. */
  touches(x: number, y: number, feet: number, radius = 0.25): boolean {
    let touching = false
    this.#near(x, y, radius, (t, i) => {
      if (touching) return
      const [z0, z1, z2] = [t[i + 2]!, t[i + 5]!, t[i + 8]!]
      if (Math.max(z0, z1, z2) < feet + BODY[0]! - radius || Math.min(z0, z1, z2) > feet + BODY[2]! + radius) return
      touching = BODY.some((height) => {
        const [px, py, pz] = closestPoint(t, i, [x, y, feet + height])
        return Math.hypot(px - x, py - y, pz - feet - height) < radius
      })
    })
    return touching
  }

  /** Se o ponto está dentro de um sólido: olhando em volta, quase tudo o que se vê são faces por trás. */
  #enclosed(x: number, y: number, z: number): boolean {
    let hits = 0
    let back = 0
    for (let i = 0; i < 9; i++) {
      const angle = (i * Math.PI) / 4 + 0.1
      const to: Vec3 = i === 8 ? [x, y, z + SIGHT] : [x + Math.cos(angle) * SIGHT, y + Math.sin(angle) * SIGHT, z]
      const hit = this.ray([x, y, z], to)
      if (hit === undefined) continue
      hits++
      if (hit.back) back++
    }
    return hits >= 5 && back / hits >= 0.8
  }

  /** Diz se um ped cabe em pé na coordenada. Só conhece o mapa das resources. */
  spot(x: number, y: number, z: number): Spot {
    const ground = this.ground(x, y, z + BELOW)
    const above = ground === undefined ? Infinity : z - ground
    const height = ground === undefined ? {} : { ground: round(ground), above_ground: round(above) }
    if (above > ABOVE) {
      // Um chão visto por baixo, logo acima, diz que a coordenada está enterrada.
      if (this.ray([x, y, z], [x, y, z + SIGHT])?.back === true) return { status: 'blocked', reason: 'below_ground', ...height }
      return above <= MAX_AIR ? { status: 'blocked', reason: 'in_air', ...height } : { status: 'unknown', reason: 'no_geometry', ...height }
    }
    if (this.touches(x, y, ground!)) return { status: 'blocked', reason: 'wall', ...height }
    if (this.#enclosed(x, y, ground! + BODY[1]!)) return { status: 'blocked', reason: 'solid', ...height }
    if (this.#blind.some((hole) => Math.hypot(hole.x - x, hole.y - y) < hole.radius)) {
      return { status: 'unknown', reason: 'unreadable_map', ...height }
    }
    return { status: 'free', ...height }
  }

  /** O lugar livre mais perto de uma coordenada, no chão e com espaço para sair andando. */
  nearest(x: number, y: number, z: number, radius: number, budget = 1000): Standing | undefined {
    const deadline = performance.now() + budget
    const SIZE = 0.5
    const reach = Math.ceil(radius / SIZE)
    const columns: [flat: number, x: number, y: number][] = []
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        const flat = Math.hypot(i, j) * SIZE
        if (flat <= radius) columns.push([flat, x + i * SIZE, y + j * SIZE])
      }
    }
    columns.sort((a, b) => a[0] - b[0])
    let best: Standing | undefined
    for (const [flat, px, py] of columns) {
      if (performance.now() > deadline || (best !== undefined && flat >= best.distance)) break
      const floors = new Set<number>()
      this.#near(px, py, 0, (t, i) => {
        const height = heightAt(t, i, px, py)
        if (height !== undefined && normalOf(t, i)[2] >= WALKABLE) floors.add(height)
      })
      for (const floor of floors) {
        // Quem está na altura certa não mudou de andar.
        const rise = Math.max(0, z - floor - ABOVE, floor - z - BELOW)
        const distance = Math.hypot(flat, rise)
        if (distance > radius || (best !== undefined && distance >= best.distance)) continue
        if (this.spot(px, py, floor).status === 'free' && this.#roomy(px, py, floor)) best = { x: round(px), y: round(py), z: round(floor), distance: round(distance) }
      }
    }
    return best
  }

  /** Se dá para sair andando para pelo menos dois lados: em cima de um móvel ou de um muro, não dá. */
  #roomy(x: number, y: number, floor: number): boolean {
    let ways = 0
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const { at, falling } = this.walk([x, y, floor], x + dx, y + dy)
      const supported = this.ground(at[0], at[1], at[2] + STEP)
      if (!falling && supported !== undefined && supported > at[2] - STEP && Math.hypot(at[0] - x, at[1] - y) > 0.8) ways++
    }
    return ways >= 2
  }

  /** Empurra o corpo de um ped, com os pés em `feet`, para fora das paredes. */
  pushOut(x: number, y: number, feet: number): [x: number, y: number] {
    for (let round = 0; round < 3; round++) {
      let moved = false
      this.#near(x, y, BODY_RADIUS, (t, i) => {
        // O chão e o que está acima da cabeça são a maioria: saem antes da conta cara.
        const [z0, z1, z2] = [t[i + 2]!, t[i + 5]!, t[i + 8]!]
        if (Math.max(z0, z1, z2) < feet + BODY[0]! - BODY_RADIUS) return
        if (Math.min(z0, z1, z2) > feet + BODY[2]! + BODY_RADIUS) return
        const [x0, x1, x2] = [t[i]!, t[i + 3]!, t[i + 6]!]
        if (Math.min(x0, x1, x2) > x + BODY_RADIUS || Math.max(x0, x1, x2) < x - BODY_RADIUS) return
        const [y0, y1, y2] = [t[i + 1]!, t[i + 4]!, t[i + 7]!]
        if (Math.min(y0, y1, y2) > y + BODY_RADIUS || Math.max(y0, y1, y2) < y - BODY_RADIUS) return
        for (const height of BODY) {
          const center: Vec3 = [x, y, feet + height]
          const p = closestPoint(t, i, center)
          const [dx, dy, dz] = [x - p[0], y - p[1], center[2] - p[2]]
          const flat = Math.hypot(dx, dy)
          const reach = BODY_RADIUS * BODY_RADIUS - dz * dz
          if (reach <= 0 || flat < 1e-6 || flat * flat >= reach - 1e-6) continue
          const push = (Math.sqrt(reach) - flat) / flat
          x += dx * push
          y += dy * push
          moved = true
        }
      })
      if (!moved) break
    }
    return [x, y]
  }

  /** Anda de `from` (os pés) em direção a (x, y), escorregando nas paredes e seguindo o chão. */
  walk(from: Vec3, x: number, y: number): { at: Vec3; falling: boolean } {
    let [cx, cy, cz] = from
    const total = Math.hypot(x - cx, y - cy)
    // Passos menores que o raio do corpo: nenhum atravessa uma parede fina.
    const steps = Math.max(1, Math.ceil(total / (BODY_RADIUS * 0.8)))
    const [sx, sy] = [(x - cx) / steps, (y - cy) / steps]
    let falling = false
    for (let i = 0; i < steps; i++) {
      const [nx, ny] = this.pushOut(cx + sx, cy + sy, cz)
      // Do lado de lá de uma parede: quem empurrou foi a outra face dela.
      const blocked = BODY.some((height) => this.ray([cx, cy, cz + height], [nx, ny, cz + height]) !== undefined)
      if (blocked) break
      const ground = this.ground(nx, ny, cz + STEP)
      ;[cx, cy] = [nx, ny]
      if (ground === undefined) continue
      if (ground < cz - STEP) {
        falling = true
        break
      }
      cz = ground
    }
    return { at: [cx, cy, cz], falling }
  }

  /** Caminho a pé entre dois pontos (os pés), ou até o ponto alcançável mais perto do alvo. */
  path(from: Vec3, to: Vec3, budget = 800): Vec3[] {
    const deadline = performance.now() + budget
    // Fora do que dá para percorrer a pé (ou nem é um número): reto, sem procurar.
    if (!(Math.hypot(to[0] - from[0], to[1] - from[1]) < MAX_PATH)) return [to]
    // Sem parede no caminho, reto.
    const straight = this.walk(from, to[0], to[1])
    if (!straight.falling && Math.hypot(straight.at[0] - to[0], straight.at[1] - to[1]) < 0.3) return [to]
    const SIZE = 0.6
    interface Node {
      readonly at: Vec3
      readonly cost: number
      readonly rank: number
      readonly previous: Node | undefined
    }
    const key = (p: Vec3) => `${Math.round((p[0] - from[0]) / SIZE)},${Math.round((p[1] - from[1]) / SIZE)},${Math.round(p[2] / 1.5)}`
    const left = (p: Vec3) => Math.hypot(to[0] - p[0], to[1] - p[1]) + Math.abs(to[2] - p[2]) * 0.5
    const open = new Heap<Node>((node) => node.rank)
    const costs = new Map<string, number>([[key(from), 0]])
    // Onde os pés ficam em cada célula e andar, se um corpo cabe ali: vale para as 8 chegadas a ela.
    const stands = new Map<string, Vec3 | undefined>()
    const stand = (x: number, y: number, z: number): Vec3 | undefined => {
      const id = key([x, y, z])
      if (stands.has(id)) return stands.get(id)
      const ground = this.ground(x, y, z + STEP)
      let at: Vec3 | undefined
      if (ground !== undefined) {
        const [px, py] = this.pushOut(x, y, ground)
        if (Math.hypot(px - x, py - y) < 0.2) at = [x, y, ground]
      }
      stands.set(id, at)
      return at
    }
    const clear = (a: Vec3, b: Vec3) =>
      BODY.every((height) => this.ray([a[0], a[1], Math.max(a[2], b[2]) + height], [b[0], b[1], Math.max(a[2], b[2]) + height]) === undefined)
    let best: Node = { at: from, cost: 0, rank: left(from), previous: undefined }
    open.push(best)
    while (performance.now() < deadline) {
      const node = open.pop()
      if (node === undefined) break
      if (left(node.at) < left(best.at)) best = node
      if (left(node.at) < SIZE) break
      const [column, row] = [Math.round((node.at[0] - from[0]) / SIZE), Math.round((node.at[1] - from[1]) / SIZE)]
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) continue
          const [x, y] = [from[0] + (column + dx) * SIZE, from[1] + (row + dy) * SIZE]
          const cost = node.cost + Math.hypot(x - node.at[0], y - node.at[1])
          const at = stand(x, y, node.at[2])
          // Descer um degrau alto pode; cair de um telhado, não.
          if (at === undefined || at[2] > node.at[2] + STEP || at[2] < node.at[2] - 1.2) continue
          const id = key(at)
          if (cost >= (costs.get(id) ?? Infinity) || !clear(node.at, at)) continue
          costs.set(id, cost)
          // Um pouco guloso: acha mais rápido um caminho quase tão curto.
          open.push({ at, cost, rank: cost + left(at) * 1.3, previous: node })
        }
      }
    }
    const points: Vec3[] = []
    for (let node: Node | undefined = best; node?.previous !== undefined; node = node.previous) points.unshift(node.at)
    if (left(best.at) < SIZE) points.push(to)
    return points
  }

  /** A planta em volta de (x, y): a parede é o corte na altura do peito de quem está com os pés em `feet`. */
  plan(x: number, y: number, feet: number, radius: number): Plan {
    // Quem anda um pouco vê a mesma planta: recorta só a cada 8 m, ou quando muda de altura.
    const [cx, cy, height] = [Math.round(x / 8) * 8, Math.round(y / 8) * 8, Math.round(feet * 2) / 2]
    const key = `${cx},${cy},${height},${radius}`
    if (this.#plan?.key !== key) this.#plan = { key, plan: this.#slice(cx, cy, height, radius + 8) }
    return this.#plan.plan
  }

  #slice(x: number, y: number, feet: number, radius: number): Plan {
    const cut = feet + 1.1
    const walls: number[] = []
    const floors: number[] = []
    const cm = (v: number) => Math.round(v * 100) / 100
    this.#near(x, y, radius, (t, i) => {
      const [z0, z1, z2] = [t[i + 2]!, t[i + 5]!, t[i + 8]!]
      const low = Math.min(z0, z1, z2)
      const high = Math.max(z0, z1, z2)
      if (low <= cut && high >= cut && high - low > 0.01) {
        const ends: number[] = []
        for (const [a, b] of [[0, 3], [3, 6], [6, 0]] as const) {
          const [za, zb] = [t[i + a + 2]!, t[i + b + 2]!]
          if (za > cut === zb > cut) continue
          const s = (cut - za) / (zb - za)
          ends.push(cm(t[i + a]! + (t[i + b]! - t[i + a]!) * s), cm(t[i + a + 1]! + (t[i + b + 1]! - t[i + a + 1]!) * s))
        }
        if (ends.length === 4 && (ends[0] !== ends[2] || ends[1] !== ends[3])) walls.push(...ends)
      }
      if (low <= cut && high >= feet - 6 && normalOf(t, i)[2] >= WALKABLE) {
        floors.push(cm(t[i]!), cm(t[i + 1]!), cm(t[i + 3]!), cm(t[i + 4]!), cm(t[i + 6]!), cm(t[i + 7]!), cm((z0 + z1 + z2) / 3))
      }
    })
    return { walls, floors }
  }
}

interface Asset {
  readonly name: string
  readonly extension: 'ybn' | 'ymap' | 'ydr'
  readonly file: string
  readonly path: string
  readonly resource: string
}

/** Arquivos de mapa da pasta stream de uma resource. */
function* streamed(resource: { name: string; path: string }, root: string): Generator<Asset> {
  const visit = function* (directory: string): Generator<Asset> {
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = join(directory, entry.name)
      if (entry.isDirectory()) {
        yield* visit(file)
        continue
      }
      const match = /^(.+)\.(ybn|ymap|ydr)$/i.exec(entry.name)
      if (match === null) continue
      const extension = match[2]!.toLowerCase() as Asset['extension']
      yield { name: match[1]!, extension, file, path: relative(root, file).replaceAll('\\', '/'), resource: resource.name }
    }
  }
  yield* visit(join(resource.path, 'stream'))
}

const round = (v: number) => Math.round(v * 100) / 100

const transformOf = (entity: MapEntity): Transform =>
  fromQuaternion(entity.rotation, entity.position, [entity.scaleXY, entity.scaleXY, entity.scaleZ])

function collect(read: (emit: (a: Vec3, b: Vec3, c: Vec3) => void) => void): Float32Array {
  const values: number[] = []
  read((a, b, c) => values.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]))
  return Float32Array.from(values)
}

function moved(triangles: Float32Array, transform: Transform): Float32Array {
  const out = new Float32Array(triangles.length)
  for (let i = 0; i < triangles.length; i += 3) out.set(apply(transform, triangles[i]!, triangles[i + 1]!, triangles[i + 2]!), i)
  return out
}

/** Fila de prioridade: o de menor nota sai primeiro. */
class Heap<T> {
  readonly #items: T[] = []
  readonly #rank: (item: T) => number

  constructor(rank: (item: T) => number) {
    this.#rank = rank
  }

  push(item: T): void {
    const items = this.#items
    let i = items.push(item) - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.#rank(items[parent]!) <= this.#rank(item)) break
      items[i] = items[parent]!
      i = parent
    }
    items[i] = item
  }

  pop(): T | undefined {
    const items = this.#items
    const top = items[0]
    const last = items.pop()
    if (last === undefined || items.length === 0) return top
    let i = 0
    for (;;) {
      let child = i * 2 + 1
      if (child >= items.length) break
      if (child + 1 < items.length && this.#rank(items[child + 1]!) < this.#rank(items[child]!)) child++
      if (this.#rank(items[child]!) >= this.#rank(last)) break
      items[i] = items[child]!
      i = child
    }
    items[i] = last
    return top
  }
}
