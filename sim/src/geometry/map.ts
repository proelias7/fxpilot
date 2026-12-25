import { closeSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { join, relative } from 'node:path'

import { readYbn, readYdr } from './bounds.ts'
import { type Cells, cellsOf, clip, closestPoint, type Extent, extentOf, facingOf, heightAt, type Hit, normalOf, Piece, rayTriangle, WALKABLE } from './collision.ts'
import { drawableIn, cornersOf } from './drawable.ts'
import { type Archetype, joaat, type MapEntity, readYmap, readYtyp } from './meta.ts'
import { apply, compose, fromQuaternion, Rsc, type Transform, UnreadableResource, type Vec3 } from './rsc.ts'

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
export interface Source extends Extent {
  readonly file: string
  /** A colisão está dentro de um modelo (.ydr), e não num .ybn. */
  readonly model: boolean
  readonly transform: Transform | undefined
  /** Os modelos de verdade cobrem este pedaço: a câmera os mostra no lugar da colisão. */
  readonly dressed: boolean
}

/** As peças dos mapas que se desenham com o modelo de verdade, em números, para passarem de uma thread à outra. */
export interface Built {
  /** O modelo de cada peça, pelo hash do nome. */
  readonly models: Uint32Array
  /** Por peça, `PIECE` números: a transformação (12), o meio da caixa (3), o raio dela e até onde a peça aparece. */
  readonly pieces: Float32Array
  /** A caixa de cada modelo, nos eixos dele. */
  readonly boxes: ReadonlyMap<number, readonly number[]>
}

const PIECE = 17

/** Uma peça perto de alguém. */
export interface Near {
  readonly model: number
  readonly x: number
  readonly y: number
  readonly z: number
  /** Direita, frente e cima, por linhas, com a escala. */
  readonly m: readonly number[]
  /** O meio e o raio da esfera em volta dela, e até quantos metros da esfera ela aparece. */
  readonly ball: readonly [x: number, y: number, z: number, radius: number]
  readonly reach: number
  readonly box: readonly number[]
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
  readonly built: Built
  readonly report: MapReport
}

/** Fatia do mapa para desenhar a planta: paredes cortadas na altura do peito e o chão que aparece dela. */
export interface Plan {
  /** x1, y1, x2, y2 por segmento. */
  readonly walls: number[]
  /** x1, y1, x2, y2, x3, y3, z médio por triângulo. */
  readonly floors: number[]
}

/** O que cortar para uma planta: os pés de quem a pede, os metros em volta e as peças que há ali. Passa de uma thread à outra. */
export interface PlanOrder {
  readonly at: readonly [x: number, y: number, feet: number]
  readonly radius: number
  readonly sources: readonly Source[]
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

/**
 * Quanto de colisão fica na memória, em bytes, e por quantos ms o que alguém usou não sai mesmo acima disso. Depois de `UNUSED` ms
 * sem ninguém por perto ela sai mesmo que caiba.
 */
const [ROOM, KEPT, UNUSED] = [32 * 1024 * 1024, 10_000, 60_000]

/** A quantos metros de alguém a colisão já é lida, antes de os pés dele precisarem dela. */
const AHEAD = 60

/** Até quantos metros uma peça de mapa aparece, por maior que o mapa a queira: é o que cabe na memória de uma tela. */
const FARTHEST = 150
/** Quantas peças vão de uma vez para uma tela, das mais perto. */
const MOST = 1500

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
  const drawables = new Map<number, Asset>()
  const archetypes = new Map<number, Archetype>()
  const entities: Placed[] = []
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
      else if (asset.extension === 'ymap') attempt(asset, () => entities.push(...readYmap(new Rsc(readFileSync(asset.file))).map((entity) => ({ ...entity, resource: asset.resource }))))
      else if (asset.extension === 'ytyp') attempt(asset, () => readYtyp(new Rsc(readFileSync(asset.file))).forEach((archetype) => archetypes.set(archetype.name, archetype)))
      else {
        if (asset.extension === 'ydr') models.set(name, asset)
        // De um nome com os dois, vale o .ydr, como nos objetos (sim/src/props.ts).
        if (asset.extension === 'ydr' || !drawables.has(name)) drawables.set(name, asset)
      }
    }
  }
  const place = (asset: Asset, transforms: readonly (Transform | undefined)[]) =>
    attempt(asset, () => {
      const { file } = asset
      const model = asset.extension === 'ydr'
      const local = trianglesOf({ file, model, transform: undefined })
      if (local.length === 0) return
      for (const transform of transforms) {
        const extent = extentOf(transform === undefined ? local : moved(local, transform))
        sources.push({ file, model, transform, dressed: model ? built.boxes.has(joaat(asset.name)) : covers(asset.resource, extent), ...extent })
      }
      files.push({ path: asset.path, resource: asset.resource, pieces: transforms.length, triangles: local.length / 9 })
    })
  const { built, covers } = build(entities, drawables, archetypes)
  const placed = new Map<number, Placed[]>()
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
  return { sources, blind, built, report: { files, unreadable, triangles, ms: Math.round(performance.now() - started) } }
}

type Placed = MapEntity & { readonly resource: string }

/** As peças com um modelo que dá para ler, as dos interiores também, e quem diz se elas cobrem um lugar. */
function build(entities: readonly Placed[], drawables: ReadonlyMap<number, Asset>, archetypes: ReadonlyMap<number, Archetype>) {
  const boxes = new Map<number, readonly number[]>()
  const missing = new Set<number>()
  const boxOf = (name: number): readonly number[] | undefined => {
    if (missing.has(name)) return undefined
    let box = boxes.get(name)
    if (box === undefined) {
      const archetype = archetypes.get(name)
      const asset = drawables.get(name) ?? drawables.get(archetype?.dictionary ?? 0)
      box = asset && boxIn(asset, name, archetype)
      if (box === undefined) missing.add(name)
      else boxes.set(name, box)
    }
    return box
  }
  const models: number[] = []
  const pieces: number[] = []
  /** Os retângulos vistos de cima que as peças de cada resource ocupam. */
  const areas = new Map<string, number[][]>()
  const put = (entity: MapEntity, resource: string, parent: Transform | undefined) => {
    const own = transformOf(entity)
    const transform = parent === undefined ? own : compose(parent, own)
    const inside = archetypes.get(entity.archetype)?.inside
    if (inside !== undefined && parent === undefined) {
      for (const piece of [...inside.always, ...entity.sets.flatMap((set) => inside.sets.get(set) ?? [])]) put(piece, resource, transform)
      return
    }
    const box = entity.distant ? undefined : boxOf(entity.archetype)
    if (box === undefined) return
    const middle = apply(transform, (box[0]! + box[3]!) / 2, (box[1]! + box[4]!) / 2, (box[2]! + box[5]!) / 2)
    const scale = Math.max(...[0, 3, 6].map((k) => Math.hypot(transform[k]!, transform[k + 1]!, transform[k + 2]!)))
    const radius = (Math.hypot(box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!) / 2) * scale
    const reach = entity.reach > 0 ? entity.reach : (archetypes.get(entity.archetype)?.reach ?? 0)
    models.push(entity.archetype)
    pieces.push(...transform, ...middle, radius, Math.min(FARTHEST, reach > 0 ? reach : FARTHEST))
    const corners = [0, 3].flatMap((a) => [1, 4].flatMap((b) => [2, 5].map((c) => apply(transform, box[a]!, box[b]!, box[c]!))))
    const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]!))
    let list = areas.get(resource)
    if (list === undefined) areas.set(resource, (list = []))
    list.push([Math.min(...xs!), Math.min(...ys!), Math.max(...xs!), Math.max(...ys!)])
  }
  for (const entity of entities) put(entity, entity.resource, undefined)
  /** Se as peças da resource ocupam ao menos metade de um lugar: um poste sozinho não faz as vezes do chão em que está. */
  const covers = (resource: string, { min, max }: Extent) => {
    const overlap = (from: number, to: number, low: number, high: number) => Math.max(0, Math.min(to, high) - Math.max(from, low))
    let covered = 0
    for (const [x0, y0, x1, y1] of areas.get(resource) ?? []) covered += overlap(x0!, x1!, min[0], max[0]) * overlap(y0!, y1!, min[1], max[1])
    return covered > ((max[0] - min[0]) * (max[1] - min[1])) / 2
  }
  return { built: { models: Uint32Array.from(models), pieces: Float32Array.from(pieces), boxes } satisfies Built, covers }
}

/** A caixa de um modelo: a que o .ytyp diz, se o arquivo é um que dá para abrir, ou a que está nele. */
function boxIn({ file, extension }: Asset, name: number, archetype: Archetype | undefined): readonly number[] | undefined {
  try {
    const corners = () => {
      const rsc = new Rsc(readFileSync(file))
      const at = drawableIn(rsc, extension as 'ydr' | 'ydd' | 'yft', name)
      return at === undefined ? [] : cornersOf(rsc, at).flat()
    }
    const box = archetype === undefined ? corners() : readable(file) ? [...archetype.min, ...archetype.max] : []
    return box.length === 6 && box.every(Number.isFinite) && [0, 1, 2].every((axis) => box[axis]! <= box[axis + 3]!) ? box : undefined
  } catch {
    return undefined
  }
}

/** Se um arquivo não está criptografado nem é um ponteiro do Git LFS, pelo começo dele. */
function readable(file: string): boolean {
  const start = Buffer.alloc(4)
  const opened = openSync(file, 'r')
  try {
    readSync(opened, start, 0, 4, 0)
  } finally {
    closeSync(opened)
  }
  return start.toString('latin1') === 'RSC7'
}

/** Os triângulos de um pedaço, lidos do arquivo e postos no lugar. */
function trianglesOf({ file, model, transform }: Pick<Source, 'file' | 'model' | 'transform'>): Float32Array<ArrayBuffer> {
  const read = model ? readYdr : readYbn
  const local = collect((emit) => read(readFileSync(file), emit))
  return transform === undefined ? local : moved(local, transform)
}

/** Os mesmos triângulos, ou nenhum se o arquivo foi apagado ou trocado no meio do teste: dali em diante não há nada ali. */
function present(source: Source): Float32Array<ArrayBuffer> {
  try {
    return trianglesOf(source)
  } catch {
    return new Float32Array()
  }
}

/** A colisão de um pedaço, pronta para GameMap.approach. */
export const readCells = (source: Source): Cells => cellsOf(present(source), source.min, source.max)

/** Lado dos quadrados em que as peças são procuradas, em metros, e quantos cabem numa coluna do mundo. */
const [BLOCK, SPREAD] = [64, 65_536]
const blockOf = (value: number) => Math.floor(value / BLOCK)

/** O mapa que as resources trazem na pasta stream: colisão, chão e linha de visão. O mapa base do GTA não faz parte. */
export class GameMap {
  readonly #pieces: Piece[] = []
  /** As peças de cada quadrado de `BLOCK` metros: um raio não passa por todas as da cidade. */
  readonly #blocks = new Map<number, Piece[]>()
  /** De onde sai cada peça que indexMap leu. */
  readonly #sources = new Map<Piece, Source>()
  /** As que outra thread está lendo. */
  readonly #coming = new Set<Piece>()
  /** Onde há um mapa que não deu para ler, e o raio em volta em que nada se sabe. */
  readonly #blind: Blind[] = []
  #built: Built | undefined
  /** Quantas vezes os mapas já foram lidos: quem desenha o que havia neles precisa saber que mudou. */
  stamp = 0
  report: MapReport = { files: [], unreadable: {}, triangles: 0, ms: 0 }

  get empty(): boolean {
    return this.#pieces.length === 0
  }

  /** Quantos arquivos de mapa não deram para ler, por motivo. */
  get unreadable(): Record<string, number> {
    return Object.fromEntries(Object.entries(this.report.unreadable).map(([reason, files]) => [reason, files.length]))
  }

  /** `read` lê os mesmos triângulos de novo: eles não ficam na memória. */
  add(triangles: Float32Array<ArrayBuffer>, read = () => triangles): void {
    if (triangles.length > 0) this.#place(new Piece(extentOf(triangles), read))
  }

  #place(piece: Piece): void {
    this.#pieces.push(piece)
    for (let x = blockOf(piece.min[0]); x <= blockOf(piece.max[0]); x++) {
      for (let y = blockOf(piece.min[1]); y <= blockOf(piece.max[1]); y++) {
        const block = this.#blocks.get(x * SPREAD + y)
        if (block === undefined) this.#blocks.set(x * SPREAD + y, [piece])
        else block.push(piece)
      }
    }
  }

  /** As peças que tocam um retângulo. */
  #over(minX: number, minY: number, maxX: number, maxY: number): Piece[] {
    const [x0, x1, y0, y1] = [blockOf(minX), blockOf(maxX), blockOf(minY), blockOf(maxY)]
    let found: Iterable<Piece> = this.#pieces
    if (x0 === x1 && y0 === y1) found = this.#blocks.get(x0 * SPREAD + y0) ?? []
    else if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 16) {
      const each = new Set<Piece>()
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const piece of this.#blocks.get(x * SPREAD + y) ?? []) each.add(piece)
      found = each
    }
    const touched: Piece[] = []
    for (const piece of found) if (piece.overlaps(minX, minY, maxX, maxY)) touched.push(piece)
    return touched
  }

  /** Passa a valer o que indexMap leu, no lugar do que ele tinha lido antes. */
  fill({ sources, blind, built, report }: MapIndex): void {
    this.#pieces.length = this.#blind.length = 0
    this.#blocks.clear()
    this.#sources.clear()
    this.#coming.clear()
    this.#built = built
    this.stamp++
    for (const source of sources) {
      const piece = new Piece(source, () => present(source))
      this.#place(piece)
      this.#sources.set(piece, source)
    }
    this.#blind.push(...blind)
    this.report = report
  }

  /** Alguém chega perto de (x, y): `read` lê noutra thread a colisão dali que ainda não está na memória. */
  approach(x: number, y: number, read: (source: Source) => Promise<Cells>): void {
    for (const [piece, source] of this.#sources) {
      if (!piece.overlaps(x - AHEAD, y - AHEAD, x + AHEAD, y + AHEAD)) continue
      // A de perto não sai da memória, para não ser lida de novo.
      if (piece.bytes > 0) piece.used = performance.now()
      else if (!this.#coming.has(piece)) {
        this.#coming.add(piece)
        read(source)
          .then((cells) => {
            if (!this.#coming.has(piece)) return
            piece.adopt(cells)
            this.#makeRoom()
          })
          .catch(() => {})
          .finally(() => this.#coming.delete(piece))
      }
    }
  }

  /** O que cortar para a planta em volta de (x, y); sem `whole`, só do que a câmera não mostra com o modelo de verdade. */
  planOrder(x: number, y: number, feet: number, radius: number, whole: boolean): PlanOrder {
    const near = [...this.#sources.values()].filter(({ min, max, dressed }) => (whole || !dressed) && min[0] <= x + radius && max[0] >= x - radius && min[1] <= y + radius && max[1] >= y - radius)
    return { at: [x, y, feet], radius, sources: near }
  }

  /** As peças de mapa que podem aparecer para quem está a até `margin` metros daqui, das mais perto às mais longe. */
  around(x: number, y: number, z: number, margin: number): Near[] {
    const { models, pieces, boxes } = this.#built ?? { models: [], pieces: [], boxes: new Map<number, number[]>() }
    const found: { i: number; far: number }[] = []
    for (let i = 0; i < models.length; i++) {
      const at = i * PIECE + 12
      const far = Math.hypot(pieces[at]! - x, pieces[at + 1]! - y, pieces[at + 2]! - z) - pieces[at + 3]!
      if (far < pieces[at + 4]! + margin) found.push({ i, far })
    }
    const mm = (value: number) => Math.round(value * 1000) / 1000
    return found.sort((a, b) => a.far - b.far).slice(0, MOST).map(({ i }) => {
      const t = [...pieces.slice(i * PIECE, (i + 1) * PIECE)]
      const [cx, cy, cz, radius, reach] = t.slice(12).map(mm) as [number, number, number, number, number]
      return {
        model: models[i]!,
        ...{ x: mm(t[9]!), y: mm(t[10]!), z: mm(t[11]!) },
        m: [0, 3, 6, 1, 4, 7, 2, 5, 8].map((k) => Math.round(t[k]! * 1e5) / 1e5),
        ball: [cx, cy, cz, radius],
        reach,
        box: boxes.get(models[i]!)!.map(mm),
      }
    })
  }

  #near(x: number, y: number, radius: number, visit: (t: Float32Array, i: number) => void): void {
    for (const piece of this.#over(x - radius, y - radius, x + radius, y + radius)) this.#within(piece, x - radius, y - radius, x + radius, y + radius, visit)
  }

  #within(piece: Piece, minX: number, minY: number, maxX: number, maxY: number, visit: (t: Float32Array, i: number) => void): void {
    this.#bring(piece)
    piece.within(minX, minY, maxX, maxY, visit)
  }

  #bring(piece: Piece): void {
    if (piece.bytes > 0) return
    piece.load()
    this.#makeRoom()
  }

  /** Solta a colisão de onde ninguém está mais: chamada de tempos em tempos, porque quem saiu de um mapa pode não ler outro. */
  tidy(): void {
    this.#makeRoom()
  }

  /** Tira da memória a colisão de onde ninguém passa há mais tempo. */
  #makeRoom(): void {
    const loaded = this.#pieces.filter(({ bytes }) => bytes > 0).sort((a, b) => a.used - b.used)
    let bytes = loaded.reduce((sum, piece) => sum + piece.bytes, 0)
    const now = performance.now()
    for (const piece of loaded) {
      if (now - piece.used < (bytes > ROOM ? KEPT : UNUSED)) return
      bytes -= piece.bytes
      piece.drop()
    }
  }

  /** Altura do chão mais alto em (x, y) até `z`, ou undefined se não há nada ali embaixo. */
  ground(x: number, y: number, z: number): number | undefined {
    return this.floor(x, y, z)?.z
  }

  /** O mesmo chão, e para onde ele se inclina. */
  floor(x: number, y: number, z: number): { readonly z: number; readonly normal: Vec3 } | undefined {
    let best: { z: number; normal: Vec3 } | undefined
    this.#near(x, y, 0, (t, i) => {
      const height = heightAt(t, i, x, y)
      if (height === undefined || height > z || (best !== undefined && height <= best.z)) return
      const normal = normalOf(t, i)
      if (normal[2] >= WALKABLE) best = { z: height, normal }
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
    for (const piece of this.#over(Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1]))) {
      // Pela caixa dela a reta pode nem passar, ou só depois do que já foi achado.
      const spans = [0, 1, 2].map((axis) => clip(from[axis]!, d[axis]!, piece.min[axis]! - 0.01, piece.max[axis]! + 0.01))
      const enter = Math.max(...spans.map(([enter]) => enter))
      if (enter > best || enter > Math.min(...spans.map(([, leave]) => leave))) continue
      this.#bring(piece)
      piece.along(from, d, (t, i) => {
        if (t[i + 2]! < low && t[i + 5]! < low && t[i + 8]! < low) return best
        if (t[i + 2]! > high && t[i + 5]! > high && t[i + 8]! > high) return best
        const s = rayTriangle(t, i, from, d)
        if (s !== undefined && s >= 0 && s <= best) {
          best = s
          hit = { t, i }
        }
        return best
      })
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
}

/** Os triângulos das últimas plantas: quem anda pede quase as mesmas peças de novo. */
const sliced = new Map<string, Float32Array>()

/** A planta de um lugar: a parede é o corte na altura do peito de quem está com os pés em `at`. */
export function slice({ at: [x, y, feet], radius, sources }: PlanOrder): Plan {
  const cut = feet + 1.1
  const walls: number[] = []
  const floors: number[] = []
  const cm = (v: number) => Math.round(v * 100) / 100
  const kept = new Set<string>()
  for (const source of sources) {
    const key = `${source.file}|${source.transform?.join() ?? ''}`
    kept.add(key)
    let t = sliced.get(key)
    if (t === undefined) sliced.set(key, (t = present(source)))
    for (let i = 0; i < t.length; i += 9) {
      const [z0, z1, z2] = [t[i + 2]!, t[i + 5]!, t[i + 8]!]
      const low = Math.min(z0, z1, z2)
      if (low > cut) continue
      const high = Math.max(z0, z1, z2)
      if (high < feet - 6) continue
      if (Math.max(t[i]!, t[i + 3]!, t[i + 6]!) < x - radius || Math.min(t[i]!, t[i + 3]!, t[i + 6]!) > x + radius) continue
      if (Math.max(t[i + 1]!, t[i + 4]!, t[i + 7]!) < y - radius || Math.min(t[i + 1]!, t[i + 4]!, t[i + 7]!) > y + radius) continue
      if (high >= cut && high - low > 0.01) {
        const ends: number[] = []
        for (const [a, b] of [[0, 3], [3, 6], [6, 0]] as const) {
          const [za, zb] = [t[i + a + 2]!, t[i + b + 2]!]
          if (za > cut === zb > cut) continue
          const s = (cut - za) / (zb - za)
          ends.push(cm(t[i + a]! + (t[i + b]! - t[i + a]!) * s), cm(t[i + a + 1]! + (t[i + b + 1]! - t[i + a + 1]!) * s))
        }
        if (ends.length === 4 && (ends[0] !== ends[2] || ends[1] !== ends[3])) walls.push(...ends)
      }
      if (normalOf(t, i)[2] >= WALKABLE) {
        floors.push(cm(t[i]!), cm(t[i + 1]!), cm(t[i + 3]!), cm(t[i + 4]!), cm(t[i + 6]!), cm(t[i + 7]!), cm((z0 + z1 + z2) / 3))
      }
    }
  }
  let bytes = [...sliced.values()].reduce((sum, { byteLength }) => sum + byteLength, 0)
  for (const [key, { byteLength }] of sliced) {
    if (bytes <= ROOM) break
    if (kept.has(key) || !sliced.delete(key)) continue
    bytes -= byteLength
  }
  return { walls, floors }
}

interface Asset {
  readonly name: string
  readonly extension: 'ybn' | 'ymap' | 'ytyp' | 'ydr' | 'ydd' | 'yft'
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
      const match = /^(.+)\.(ybn|ymap|ytyp|ydr|ydd|yft)$/i.exec(entry.name)
      if (match === null) continue
      const extension = match[2]!.toLowerCase() as Asset['extension']
      yield { name: match[1]!, extension, file, path: relative(root, file).replaceAll('\\', '/'), resource: resource.name }
    }
  }
  yield* visit(join(resource.path, 'stream'))
}

/** Se uma resource traz algum mapa. */
export function hasMaps(path: string): boolean {
  for (const { extension } of streamed({ name: '', path }, path)) if (extension === 'ymap' || extension === 'ybn') return true
  return false
}

const round = (v: number) => Math.round(v * 100) / 100

const transformOf = (entity: MapEntity): Transform =>
  fromQuaternion(entity.rotation, entity.position, [entity.scaleXY, entity.scaleXY, entity.scaleZ])

function collect(read: (emit: (a: Vec3, b: Vec3, c: Vec3) => void) => void): Float32Array<ArrayBuffer> {
  const values: number[] = []
  read((a, b, c) => values.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]))
  return Float32Array.from(values)
}

function moved(triangles: Float32Array<ArrayBuffer>, transform: Transform): Float32Array<ArrayBuffer> {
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
