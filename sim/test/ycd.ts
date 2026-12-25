import { deflateRawSync } from 'node:zlib'

import { joaat } from '../src/geometry/meta.ts'

const VIRTUAL = 0x5000_0000

/** Um eixo de uma trilha: parado, ou um valor por quadro num dos jeitos que o jogo tem de gravar. */
export type Axis = number | { readonly as: 'raw' | 'steps' | 'listed' | 'slopes'; readonly values: readonly number[] }

export interface TrackOf {
  readonly bone: number
  /** 0 é a posição, com 3 eixos, e 5, a do ped inteiro pelo chão; 1 é o giro, com 4, ou com 3 e `missing`, o que sai deles. */
  readonly kind: 0 | 1 | 5
  readonly axes: readonly Axis[]
  readonly missing?: number
}

export interface ClipOf {
  readonly name: string
  readonly frames: number
  readonly seconds: number
  readonly tracks: readonly TrackOf[]
  /** Que trecho da animação o clipe toca, em segundos, e com que pressa. */
  readonly start?: number
  readonly end?: number
  readonly rate?: number
}

/** Bits em sequência, os de menor peso primeiro. */
class Bits {
  readonly all: number[] = []
  put(value: number, count: number): void {
    for (let i = 0; i < count; i++) this.all.push(Math.floor(value / 2 ** i) % 2)
  }
  /** Em bytes, até um múltiplo de `size`. */
  bytes(size: number): Buffer {
    const out = Buffer.alloc(Math.ceil(this.all.length / 8 / size) * size)
    this.all.forEach((bit, i) => (out[i >> 3]! |= bit << (i & 7)))
    return out
  }
}

const words = (...values: number[]) => {
  const out = Buffer.alloc(values.length * 4)
  values.forEach((value, i) => (Number.isInteger(value) && value >= 0 ? out.writeUInt32LE(value, i * 4) : out.writeFloatLE(value, i * 4)))
  return out
}
const floats = (...values: number[]) => {
  const out = Buffer.alloc(values.length * 4)
  values.forEach((value, i) => out.writeFloatLE(value, i * 4))
  return out
}

const TYPES = { still: 2, raw: 3, steps: 4, listed: 5, slopes: 6 }
/** De quanto em quanto os valores são gravados, e quantos quadros tem um pedaço dos que guardam a mudança da subida. */
const [STEP, CHUNK] = [1 / 1024, 8]

/** Um bloco de `frames` quadros a partir de `from`. */
function block(tracks: readonly TrackOf[], from: number, frames: number): Buffer {
  const groups: { item: number; data: Buffer; bits: (out: Bits, frame: number) => void }[][] = Array.from({ length: 9 }, () => [])
  tracks.forEach(({ axes, missing }, track) => {
    axes.forEach((axis, i) => {
      // O eixo que falta não conta na ordem dos outros.
      const item = track * 4 + i
      if (typeof axis === 'number') return void groups[TYPES.still]!.push({ item, data: floats(axis), bits: () => {} })
      const values = Array.from({ length: frames }, (_, k) => axis.values[Math.min(axis.values.length - 1, from + k)]!)
      const low = Math.min(...values)
      const steps = values.map((value) => Math.round((value - low) / STEP))
      const wide = Math.max(1, Math.max(...steps).toString(2).length)
      const add = (data: Buffer, bits: (out: Bits, frame: number) => void) => groups[TYPES[axis.as]]!.push({ item, data, bits })
      if (axis.as === 'raw') add(Buffer.alloc(0), (out, k) => out.put(floats(values[k]!).readUInt32LE(0), 32))
      else if (axis.as === 'steps') add(Buffer.concat([words(wide), floats(STEP, low)]), (out, k) => out.put(steps[k]!, wide))
      else if (axis.as === 'listed') {
        const list = [...new Set(steps)]
        const [index, packed] = [Math.max(1, (list.length - 1).toString(2).length), new Bits()]
        for (const step of list) packed.put(step, wide)
        const data = packed.bytes(4)
        add(Buffer.concat([words(index, wide, data.length / 4), floats(STEP, low), data]), (out, k) => out.put(list.indexOf(steps[k]!), index))
      } else {
        const [starts, offsets, changes] = [[] as number[], [] as number[], new Bits()]
        const small = 2
        for (let first = 0; first < frames; first += CHUNK) {
          starts.push(steps[first]!)
          offsets.push(changes.all.length)
          let slope = 0
          for (let k = first + 1; k < Math.min(frames, first + CHUNK); k++) {
            const delta = steps[k]! - steps[k - 1]! - slope
            slope += delta
            changes.put(Math.abs(delta) % 2 ** small, small)
            for (let high = Math.abs(delta) >> small; high > 0; high--) changes.put(0, 1)
            changes.put(1, 1)
            if (delta !== 0) changes.put(delta < 0 ? 1 : 0, 1)
          }
          // O leitor lê uma mudança a mais no fim de cada pedaço.
          changes.put(0, small)
          changes.put(1, 1)
        }
        const [offset, packed] = [Math.max(1, Math.max(...offsets).toString(2).length), new Bits()]
        for (const value of offsets) packed.put(value, offset)
        for (const value of starts) packed.put(value, wide)
        packed.all.push(...changes.all)
        const data = packed.bytes(4)
        add(Buffer.concat([words(4 + data.length / 4, offset | (wide << 8) | (small << 16)), floats(STEP, low), data]), () => {})
      }
    })
    if (missing !== undefined) groups[7]!.push({ item: track * 4 + missing, data: Buffer.alloc(0), bits: () => {} })
  })
  const rows = Array.from({ length: frames }, (_, k) => {
    const out = new Bits()
    for (const { bits } of groups.flat()) bits(out, k)
    return out.bytes(4)
  })
  const items = groups.flatMap((group) => [...group.map(({ item }) => item), ...Array<number>(-group.length & 3).fill(tracks.length * 4)])
  const shorts = Buffer.alloc((9 + items.length) * 2)
  ;[...groups.map(({ length }) => length), ...items].forEach((value, i) => shorts.writeUInt16LE(value, i * 2))
  const data = Buffer.concat(groups.flat().map((channel) => channel.data))
  const body = Buffer.concat([data, ...rows, shorts])
  const head = Buffer.alloc(0x20)
  head.writeUInt32LE(body.length, 4)
  head.writeUInt32LE(data.length, 0x0c)
  head.writeUInt16LE(frames, 0x16)
  head.writeUInt16LE(rows[0]!.length, 0x18)
  head.writeUInt8(CHUNK, 0x1e)
  return Buffer.concat([head, body])
}

/** Um .ycd mínimo, como o jogo os grava. Um clipe com mais de `limit` quadros vai em vários blocos. */
export function ycd(clips: readonly ClipOf[], limit = 128): Uint8Array {
  const pieces: Buffer[] = [Buffer.alloc(0x100)]
  let end = 0x100
  const place = (data: Buffer) => {
    const at = end
    pieces.push(data, Buffer.alloc(-data.length & 15))
    end += (data.length + 15) & ~15
    return VIRTUAL + at
  }
  const pointers = (all: readonly number[]) => words(...all.flatMap((at) => [at, 0]))
  // Os clipes ficam numa corrente só, do último para o primeiro.
  let next = 0
  for (const { name, frames, seconds, tracks, start = 0, end: stop = seconds, rate = 1 } of clips) {
    const blocks: number[] = []
    for (let from = 0; from === 0 || from < frames - 1; from += limit) blocks.push(place(block(tracks, from, Math.min(limit + 1, frames - from))))
    const animation = Buffer.alloc(0x60)
    animation.writeUInt16LE(frames, 0x14)
    animation.writeUInt16LE(limit, 0x16)
    animation.writeFloatLE(seconds, 0x18)
    animation.writeUInt32LE(place(pointers(blocks)), 0x40)
    animation.writeUInt16LE(blocks.length, 0x48)
    animation.writeUInt32LE(place(words(...tracks.map(({ bone, kind }) => bone + (kind << 16) + kind * 2 ** 24))), 0x50)
    animation.writeUInt16LE(tracks.length, 0x58)
    const clip = Buffer.alloc(0x70)
    clip.writeUInt32LE(1, 0x10)
    clip.writeUInt32LE(place(Buffer.from(`pack:/${name}.clip\0`)), 0x18)
    clip.writeUInt32LE(place(animation), 0x50)
    ;[start, stop, rate].forEach((value, i) => clip.writeFloatLE(value, 0x58 + i * 4))
    next = place(words(joaat(name), 0, place(clip), 0, next, 0))
  }
  const root = pieces[0]!
  root.writeUInt32LE(place(pointers([next])), 0x28)
  root.writeUInt16LE(1, 0x30)
  const data = Buffer.concat(pieces)
  const head = Buffer.alloc(16)
  head.write('RSC7', 'latin1')
  head.writeUInt32LE(46, 4)
  head.writeUInt32LE(1 << 17, 8)
  return Buffer.concat([head, deflateRawSync(data)])
}
