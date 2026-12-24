import { type Rsc, type Vec3 } from './rsc.ts'

/** Hash de nome do RAGE (joaat): o de assets, em minúsculas. */
export const joaat = (text: string): number => hashOf(text.toLowerCase())

/** O mesmo, com as maiúsculas: o dos nomes de estrutura. */
export function hashOf(text: string): number {
  let hash = 0
  for (const byte of Buffer.from(text)) {
    hash = (hash + byte) >>> 0
    hash = (hash + (hash << 10)) >>> 0
    hash = (hash ^ (hash >>> 6)) >>> 0
  }
  hash = (hash + (hash << 3)) >>> 0
  hash = (hash ^ (hash >>> 11)) >>> 0
  return (hash + (hash << 15)) >>> 0
}

const MLO = hashOf('CMloInstanceDef')
const INTERIOR = hashOf('CMloArchetypeDef')

export interface MapEntity {
  /** Hash do nome do archetype. */
  readonly archetype: number
  readonly position: Vec3
  readonly rotation: readonly [number, number, number, number]
  readonly scaleXY: number
  readonly scaleZ: number
  /** Interior (MLO), cuja colisão é um .ybn com o nome do archetype. */
  readonly mlo: boolean
  /** Até quantos metros ela aparece; sem um número positivo, vale o do modelo. */
  readonly reach: number
  /** Só um desenho simples de longe, no lugar das peças de verdade. */
  readonly distant: boolean
  /** Num interior, os conjuntos de móveis que já vêm ligados. */
  readonly sets: readonly number[]
}

/** Um bloco de dados do META, com o nome da estrutura dele. */
interface Block {
  readonly name: number
  readonly at: number
}

/** A estrutura na raiz de um META (versão 2) e como seguir os ponteiros dela, ou undefined num vazio. */
function metaOf(rsc: Rsc): { root: number; resolve(at: number): Block | undefined } | undefined {
  const blocks = rsc.pointer(0x30)
  const count = rsc.u16(0x4c)
  if (blocks === undefined || count === 0) return undefined
  const block = (n: number): Block | undefined => {
    const at = blocks + (n - 1) * 16
    const data = n >= 1 && n <= count ? rsc.pointer(at + 8) : undefined
    return data === undefined ? undefined : { name: rsc.u32(at), at: data }
  }
  const root = block(rsc.u32(0x1c))
  if (root === undefined) return undefined
  // Ponteiro do META: 12 bits de bloco (a partir de 1) e 20 de deslocamento nele.
  const resolve = (at: number) => {
    const pointer = rsc.u32(at)
    const found = block(pointer & 0xfff)
    return found === undefined ? undefined : { name: found.name, at: found.at + (pointer >>> 12) }
  }
  return { root: root.at, resolve }
}

/** As estruturas de uma lista de ponteiros gravada em `at`. */
function* listed(rsc: Rsc, at: number, resolve: (at: number) => Block | undefined): Generator<Block> {
  const list = resolve(at)
  if (list === undefined) return
  for (let i = 0; i < rsc.u16(at + 8); i++) {
    const item = resolve(list.at + i * 8)
    if (item !== undefined) yield item
  }
}

/** Os níveis de detalhe em que uma peça é a de perto: DEPTH_HD e ORPHANHD. */
const CLOSE = new Set([0, 5])

/** Entidades de um .ymap: um recurso META cuja raiz é um CMapData. */
export function readYmap(rsc: Rsc): MapEntity[] {
  const meta = metaOf(rsc)
  return meta === undefined ? [] : entitiesOf(rsc, meta.root + 96, meta.resolve)
}

function entitiesOf(rsc: Rsc, list: number, resolve: (at: number) => Block | undefined): MapEntity[] {
  return [...listed(rsc, list, resolve)].map(({ name, at }) => {
    const mlo = name === MLO
    const [x, y, z, w] = [rsc.f32(at + 48), rsc.f32(at + 52), rsc.f32(at + 56), rsc.f32(at + 60)]
    const sets = mlo ? resolve(at + 136) : undefined
    return {
      archetype: rsc.u32(at + 8),
      position: rsc.vec3(at + 32),
      // Só as entidades comuns gravam a rotação invertida.
      rotation: mlo ? [x, y, z, w] : [-x, -y, -z, w],
      scaleXY: rsc.f32(at + 64),
      scaleZ: rsc.f32(at + 68),
      mlo,
      reach: rsc.f32(at + 76),
      distant: !CLOSE.has(rsc.u32(at + 84)),
      sets: sets === undefined ? [] : Array.from({ length: rsc.u16(at + 144) }, (_, i) => rsc.u32(sets.at + i * 4)),
    }
  })
}

/** O que um .ytyp diz de um modelo. Os nomes são hashes, 0 quando não há. */
export interface Archetype {
  readonly name: number
  readonly min: Vec3
  readonly max: Vec3
  /** O .ytd com as texturas que não vêm no modelo. */
  readonly textures: number
  /** O .ydd em que o modelo está, se não é um .ydr. */
  readonly dictionary: number
  /** Até quantos metros o modelo aparece. */
  readonly reach: number
  /** Num interior, as peças dele, nos eixos dele: as de sempre e as de cada conjunto de móveis. */
  readonly inside: { readonly always: readonly MapEntity[]; readonly sets: ReadonlyMap<number, readonly MapEntity[]> } | undefined
}

/** Modelos de um .ytyp: um recurso META cuja raiz é um CMapTypes. */
export function readYtyp(rsc: Rsc): Archetype[] {
  const meta = metaOf(rsc)
  if (meta === undefined) return []
  return [...listed(rsc, meta.root + 24, meta.resolve)].map(({ name, at }) => ({
    name: rsc.u32(at + 88),
    min: rsc.vec3(at + 32),
    max: rsc.vec3(at + 48),
    textures: rsc.u32(at + 92),
    dictionary: rsc.u32(at + 100),
    reach: rsc.f32(at + 8),
    inside: name === INTERIOR ? insideOf(rsc, at, meta.resolve) : undefined,
  }))
}

function insideOf(rsc: Rsc, at: number, resolve: (at: number) => Block | undefined): Archetype['inside'] {
  const list = resolve(at + 200)
  const sets = list === undefined ? [] : Array.from({ length: rsc.u16(at + 208) }, (_, i) => list.at + i * 48)
  return { always: entitiesOf(rsc, at + 152, resolve), sets: new Map(sets.map((set) => [rsc.u32(set + 8), entitiesOf(rsc, set + 32, resolve)])) }
}
