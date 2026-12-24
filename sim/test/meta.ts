import { deflateRawSync } from 'node:zlib'

import { hashOf, joaat } from '../src/geometry/meta.ts'

const VIRTUAL = 0x5000_0000
/** Bytes de cada recurso daqui: uma página só. */
const SIZE = 0x4000

export interface Placed {
  readonly model: string
  readonly at: readonly [number, number, number]
  /** Graus em volta de z, como em SetEntityHeading. */
  readonly heading?: number
  readonly reach?: number
  /** O nível de detalhe: 0 é o de perto. */
  readonly level?: number
  /** Um interior, com os conjuntos de móveis ligados. */
  readonly sets?: readonly string[]
}

function rsc7(data: Buffer, version: number): Uint8Array {
  const head = Buffer.alloc(16)
  head.write('RSC7', 0, 'latin1')
  head.writeUInt32LE(version, 4)
  head.writeUInt32LE((1 << 27) | 5, 8)
  return Buffer.concat([head, deflateRawSync(data)])
}

/** Um META com os blocos em ordem, o primeiro na raiz. `fill` grava as estruturas; os ponteiros são de `to`. */
class Meta {
  readonly data = Buffer.alloc(SIZE)
  #end = 0x400
  #count = 0

  constructor() {
    this.data.writeUInt32LE(1, 0x1c)
    this.data.writeUInt32LE(VIRTUAL + 0x100, 0x30)
  }

  /** Reserva um bloco de estruturas `name`: onde ele começa e o ponteiro para o que está `offset` bytes depois. */
  block(name: string, size: number) {
    const from = this.#end
    this.#end += (size + 15) & ~15
    const number = ++this.#count
    const entry = 0x100 + (number - 1) * 16
    this.data.writeUInt32LE(hashOf(name), entry)
    this.data.writeUInt32LE(size, entry + 4)
    this.data.writeUInt32LE(VIRTUAL + from, entry + 8)
    this.data.writeUInt16LE(number, 0x4c)
    return { from, to: (offset: number) => (number | (offset << 12)) >>> 0 }
  }

  /** Uma lista em `at`: o ponteiro para ela e quantos itens tem. */
  list(at: number, pointer: number, count: number) {
    this.data.writeUInt32LE(pointer, at)
    this.data.writeUInt16LE(count, at + 8)
    this.data.writeUInt16LE(count, at + 10)
  }

  /** A lista de ponteiros para entidades que fica em `at`. */
  entities(at: number, placed: readonly Placed[]) {
    if (placed.length === 0) return
    const pointers = this.block('', placed.length * 8)
    this.list(at, pointers.to(0), placed.length)
    placed.forEach(({ model, at: [x, y, z], heading = 0, reach = 0, level = 0, sets }, i) => {
      const { from, to } = this.block(sets === undefined ? 'CEntityDef' : 'CMloInstanceDef', sets === undefined ? 128 : 160)
      this.data.writeUInt32LE(to(0), pointers.from + i * 8)
      this.data.writeUInt32LE(joaat(model), from + 8)
      // Só as entidades comuns gravam a rotação invertida.
      const half = (heading * Math.PI) / 360
      const turn = [0, 0, sets === undefined ? -Math.sin(half) : Math.sin(half), Math.cos(half)]
      ;[x, y, z, 0, ...turn, 1, 1].forEach((value, k) => this.data.writeFloatLE(value, from + 32 + k * 4))
      this.data.writeFloatLE(reach, from + 76)
      this.data.writeUInt32LE(level, from + 84)
      if (!sets?.length) return
      const names = this.block('', sets.length * 4)
      sets.forEach((set, k) => this.data.writeUInt32LE(joaat(set), names.from + k * 4))
      this.list(from + 136, names.to(0), sets.length)
    })
  }
}

/** Um .ymap com estas peças. */
export function ymap(placed: readonly Placed[]): Uint8Array {
  const meta = new Meta()
  meta.entities(meta.block('CMapData', 512).from + 96, placed)
  return rsc7(meta.data, 2)
}

/** Um .ytyp com um interior: as peças de sempre e as de cada conjunto de móveis. */
export function interior(name: string, always: readonly Placed[], sets: Readonly<Record<string, readonly Placed[]>> = {}): Uint8Array {
  const meta = new Meta()
  const root = meta.block('CMapTypes', 80)
  const pointers = meta.block('', 8)
  meta.list(root.from + 24, pointers.to(0), 1)
  const { from, to } = meta.block('CMloArchetypeDef', 240)
  meta.data.writeUInt32LE(to(0), pointers.from)
  meta.data.writeUInt32LE(joaat(name), from + 88)
  meta.entities(from + 152, always)
  const names = Object.keys(sets)
  if (names.length > 0) {
    const list = meta.block('CMloEntitySet', names.length * 48)
    meta.list(from + 200, list.to(0), names.length)
    names.forEach((set, i) => {
      meta.data.writeUInt32LE(joaat(set), list.from + i * 48 + 8)
      meta.entities(list.from + i * 48 + 32, sets[set]!)
    })
  }
  return rsc7(meta.data, 2)
}

/** Um .ybn que é uma caixa só. */
export function boxYbn(min: readonly number[], max: readonly number[]): Uint8Array {
  const data = Buffer.alloc(SIZE)
  data.writeUInt8(3, 0x10)
  max.forEach((value, axis) => data.writeFloatLE(value, 0x20 + axis * 4))
  min.forEach((value, axis) => data.writeFloatLE(value, 0x30 + axis * 4))
  return rsc7(data, 43)
}
