import { joaat } from './meta.ts'
import type { Rsc } from './rsc.ts'

/** O que um canal guarda, na ordem em que os grupos deles vêm num bloco. */
const [STILL_TURN, STILL_POINT, STILL, RAW, STEPS, LISTED, SLOPES, MISSING, WHOLE] = [0, 1, 2, 3, 4, 5, 6, 7, 8]
/** O que uma trilha move: a posição ou o giro de um osso. */
export const [PLACE, TURN] = [0, 1]
/** A trilha que leva o ped inteiro pelo chão. */
const MOVER = 5
/** Um .ycd com mais quadros que isto está corrompido. */
const ENDLESS = 60_000
/** Um palmo, em metros. */
const SPAN = 0.2

/** Os valores de um osso, quadro a quadro: 4 por quadro num giro (x, y, z, w), 3 numa posição. Um só quadro vale para todos. */
export interface Track {
  readonly bone: number
  readonly kind: typeof PLACE | typeof TURN | typeof MOVER
  readonly values: Float32Array
}

/** Um pedaço de uma animação gravada: de `start` a `end` segundos dela, `rate` vezes mais rápido. */
export interface Layer {
  readonly start: number
  readonly end: number
  readonly rate: number
  /** Quantos quadros tem a animação inteira, e quantos segundos eles levam. */
  readonly frames: number
  readonly seconds: number
  /** O quadro dela em que as trilhas começam: só vem o trecho do clipe. */
  readonly first: number
  readonly tracks: readonly Track[]
}

/** Um clipe pronto para tocar: camadas que tocam juntas, como o corpo e o rosto. */
export interface Clip {
  readonly seconds: number
  /** Quantos metros o ped anda enquanto o clipe toca uma vez, nos de andar e de correr. */
  readonly travel: number
  /** Em que segundo falta menos de um palmo do caminho dele: daí em diante quem para só se ajeita. */
  readonly rest: number
  readonly layers: readonly Layer[]
}

/** Os itens de uma tabela de hash do arquivo: o hash do nome e onde está cada um. */
function* entriesOf(rsc: Rsc, buckets: number | undefined, count: number): Generator<[name: number, at: number]> {
  if (buckets === undefined) return
  const seen = new Set<number>()
  for (let i = 0; i < count; i++) {
    for (let entry = rsc.pointer(buckets + i * 8); entry !== undefined && !seen.has(entry); entry = rsc.pointer(entry + 16)) {
      seen.add(entry)
      const at = rsc.pointer(entry + 8)
      if (at !== undefined) yield [rsc.u32(entry), at]
    }
  }
}

/** As partes de um clipe: qual animação, e que trecho dela. */
function partsOf(rsc: Rsc, at: number): { animation: number; start: number; end: number; rate: number }[] {
  const part = (pointer: number, times: number) => {
    const animation = rsc.pointer(pointer)
    return animation === undefined ? [] : [{ animation, start: rsc.f32(times), end: rsc.f32(times + 4), rate: rsc.f32(times + 8) || 1 }]
  }
  // O tipo 1 é uma animação só; o 2, uma lista delas.
  if (rsc.u32(at + 0x10) === 1) return part(at + 0x50, at + 0x58)
  const list = rsc.u32(at + 0x10) === 2 ? rsc.pointer(at + 0x50) : undefined
  return list === undefined ? [] : Array.from({ length: rsc.u16(at + 0x58) }, (_, i) => part(list + i * 24 + 16, list + i * 24)).flat()
}

const lasting = ({ start, end, rate }: { start: number; end: number; rate: number }) => Math.max(0, (end - start) / Math.abs(rate))

/** Quantos segundos dura cada clipe de um .ycd, pelo hash do nome dele. */
export function lengthsOf(rsc: Rsc): Map<number, number> {
  const lengths = new Map<number, number>()
  for (const [name, at] of entriesOf(rsc, rsc.pointer(0x28), rsc.u16(0x30))) {
    const seconds = Math.max(0, ...partsOf(rsc, at).map(lasting))
    if (Number.isFinite(seconds)) lengths.set(name, seconds)
  }
  return lengths
}

/** Os clipes de um .ycd: quantos são e o nome dos que o arquivo traz escrito. */
export function clipNamesIn(rsc: Rsc): { count: number; names: string[] } {
  let count = 0
  const names: string[] = []
  for (const [key, at] of entriesOf(rsc, rsc.pointer(0x28), rsc.u16(0x30))) {
    count++
    const text = rsc.pointer(at + 0x18)
    const name = text === undefined ? '' : rsc.text(text).replace(/^pack:\//i, '').replace(/\.clip$/i, '').toLowerCase()
    // Só vale o texto que dá o hash do clipe.
    if (name !== '' && joaat(name) === key) names.push(name)
  }
  return { count, names: names.sort() }
}

/** O clipe `name` de um .ycd, só com as trilhas dos ossos de `bones`; undefined se ele não existe. */
export function clipOf(rsc: Rsc, name: string, bones: ReadonlySet<number>): Clip | undefined {
  const hash = joaat(name)
  for (const [key, at] of entriesOf(rsc, rsc.pointer(0x28), rsc.u16(0x30))) {
    if (key !== hash) continue
    const parts = partsOf(rsc, at)
    let [travel, rest] = [0, 0]
    const layers = parts.map(({ animation, ...times }) => {
      const [frames, seconds] = [rsc.u16(animation + 0x14), rsc.f32(animation + 0x18)]
      // Muitos clipes são pedaços de uma mesma animação comprida.
      const frame = (time: number) => (seconds > 0 ? Math.max(0, Math.min(1, time / seconds)) * (frames - 1) : 0)
      const [first, last] = [Math.floor(frame(times.start) + 1e-3), Math.ceil(frame(times.end) - 1e-3)]
      const path = tracksOf(rsc, animation, new Set([0]), first, last, [MOVER])[0]?.values
      if (path !== undefined) {
        const left = (at: number) => Math.hypot(...[0, 1].map((axis) => path.at(axis - 3)! - path[at * 3 + axis]!))
        travel = Math.max(travel, left(0))
        let at = path.length / 3 - 1
        while (at > 0 && left(at - 1) < SPAN) at--
        rest = Math.max(rest, (at / Math.max(1, frames - 1)) * (seconds / Math.abs(times.rate)))
      }
      return { ...times, frames, seconds, first, tracks: tracksOf(rsc, animation, bones, first, last) }
    })
    // A lista de um clipe pode ter só o rosto numa das partes.
    return { seconds: Math.max(0, ...parts.map(lasting)), travel, rest, layers: layers.filter(({ tracks }) => tracks.length > 0) }
  }
  return undefined
}

/** As trilhas de uma animação, do quadro `first` ao `last`. */
function tracksOf(rsc: Rsc, animation: number, bones: ReadonlySet<number>, first: number, last: number, kinds: readonly number[] = [PLACE, TURN]): Track[] {
  const [frames, limit] = [rsc.u16(animation + 0x14), Math.max(1, rsc.u16(animation + 0x16))]
  const [blocks, ids] = [rsc.pointer(animation + 0x40), rsc.pointer(animation + 0x50)]
  if (blocks === undefined || ids === undefined || frames === 0 || frames > ENDLESS || !(first <= last)) return []
  const wanted = new Map<number, { bone: number; kind: Track['kind']; size: number; blocks: Float32Array[] }>()
  for (let i = 0; i < rsc.u16(animation + 0x58); i++) {
    const [bone, kind] = [rsc.u16(ids + i * 4), rsc.u8(ids + i * 4 + 3)]
    if (kinds.includes(kind) && bones.has(bone)) wanted.set(i, { bone, kind: kind as Track['kind'], size: kind === TURN ? 4 : 3, blocks: [] })
  }
  if (wanted.size === 0) return []
  // Um bloco tem `limit` quadros e, no fim, o primeiro do próximo; o último vai até o fim.
  const end = rsc.u16(animation + 0x48) - 1
  const blockOf = (frame: number) => Math.min(end, Math.floor(frame / limit))
  for (let i = blockOf(first); i <= blockOf(last); i++) {
    const block = rsc.pointer(blocks + i * 8)
    const values = block === undefined ? undefined : new Block(rsc, block).read(new Set(wanted.keys()))
    for (const [index, track] of wanted) track.blocks.push(values?.get(index)?.(track.kind === TURN) ?? new Float32Array(0))
  }
  return [...wanted.values()].flatMap(({ bone, kind, size, blocks: read }) => {
    if (read.length === 0 || read.some(({ length }) => length === 0)) return []
    const start = read[0]!
    const still = read.every((block) => block.length === size && block.every((value, k) => value === start[k]))
    if (still) return [{ bone, kind, values: start }]
    const values = new Float32Array((last - first + 1) * size)
    for (let frame = first; frame <= last; frame++) {
      const which = blockOf(frame)
      const block = read[which - blockOf(first)]!
      const at = Math.min(block.length / size - 1, frame - which * limit) * size
      values.set(block.subarray(at, at + size), (frame - first) * size)
    }
    return [{ bone, kind, values }]
  })
}

/** Como ler o valor de um eixo num quadro. */
type Read = (frame: number) => number
/** Junta os canais de uma trilha nos valores dela, quadro a quadro. */
type Join = (turn: boolean) => Float32Array

/** Um bloco de quadros de uma animação: canais, um por eixo de cada trilha, gravados com o mínimo de bits que cada um precisa. */
class Block {
  readonly #rsc: Rsc
  readonly #data: number
  readonly #frames: number
  readonly #chunk: number
  readonly #frameStart: number
  readonly #frameSize: number

  constructor(rsc: Rsc, at: number) {
    this.#rsc = rsc
    this.#data = at + 0x20
    this.#frameStart = this.#data + rsc.u32(at + 0x0c)
    this.#frames = rsc.u16(at + 0x16)
    this.#frameSize = rsc.u16(at + 0x18)
    this.#chunk = Math.max(1, rsc.u8(at + 0x1e))
  }

  read(wanted: ReadonlySet<number>): Map<number, Join> {
    const rsc = this.#rsc
    const counts = this.#frameStart + this.#frameSize * this.#frames
    let [next, at, bit] = [counts + 9 * 2, this.#data, 0]
    const found = new Map<number, { order: number; reads: Read[]; still: boolean }[]>()
    const rebuilt = new Map<number, number>()
    for (let type = STILL_TURN; type <= WHOLE; type++) {
      const count = rsc.u16(counts + type * 2)
      for (let i = 0; i < count; i++, next += 2) {
        const packed = rsc.u16(next)
        const [track, order] = [packed >> 2, packed & 3]
        const channel = this.#channel(type, at, bit)
        at += channel.size
        bit += channel.bits
        if (!wanted.has(track)) continue
        if (type === MISSING || type === WHOLE) rebuilt.set(track, order)
        else found.set(track, [...(found.get(track) ?? []), { order, reads: channel.reads(), still: type <= STILL }])
      }
      // Os itens de cada grupo vão de 4 em 4.
      next += (-count & 3) * 2
    }
    return new Map(
      [...found].map(([track, channels]) => {
        const reads = channels.sort((a, b) => a.order - b.order).flatMap((channel) => channel.reads)
        const frames = channels.every(({ still }) => still) ? 1 : this.#frames
        return [track, (turn) => (turn ? turns(reads, frames, rebuilt.get(track)) : places(reads, frames))]
      }),
    )
  }

  /** O canal em `at`: quantos bytes ele ocupa ali, quantos bits em cada quadro, e como ler os valores dele. */
  #channel(type: number, at: number, bit: number): { size: number; bits: number; reads: () => Read[] } {
    const { u32, f32 } = this.#rsc
    const always = (value: number): Read => () => value
    const moving = (frame: number, bits: number) => this.#bits(this.#frameStart + this.#frameSize * frame, bit, bits)
    switch (type) {
      case STILL_TURN:
        return {
          size: 12,
          bits: 0,
          reads: () => {
            const [x, y, z] = this.#rsc.vec3(at)
            return [x, y, z, Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z))].map(always)
          },
        }
      case STILL_POINT:
        return { size: 12, bits: 0, reads: () => this.#rsc.vec3(at).map(always) }
      case STILL:
        return { size: 4, bits: 0, reads: () => [always(f32(at))] }
      case RAW: {
        const word = new DataView(new ArrayBuffer(4))
        return {
          size: 0,
          bits: 32,
          reads: () => [
            (frame) => {
              word.setUint32(0, moving(frame, 32))
              return word.getFloat32(0)
            },
          ],
        }
      }
      case STEPS: {
        const [bits, step, from] = [u32(at), f32(at + 4), f32(at + 8)]
        return { size: 12, bits, reads: () => [(frame) => moving(frame, bits) * step + from] }
      }
      case LISTED: {
        const [bits, wide, words, step, from] = [u32(at), u32(at + 4), u32(at + 8), f32(at + 12), f32(at + 16)]
        return {
          size: 20 + words * 4,
          bits,
          reads: () => [
            (frame) => {
              const index = moving(frame, bits)
              return (index + 1) * wide > words * 32 ? from : this.#bits(at + 20, index * wide, wide) * step + from
            },
          ],
        }
      }
      case SLOPES:
        return {
          size: u32(at) * 4,
          bits: 0,
          reads: () => {
            const values = this.#slopes(at)
            return [(frame) => values[Math.min(frame, values.length - 1)]!]
          },
        }
      default:
        return { size: 0, bits: 0, reads: () => [] }
    }
  }

  /** De um valor ao outro muda a subida: de cada pedaço vão o primeiro valor e quanto ela muda a cada quadro. */
  #slopes(at: number): Float32Array {
    const { u32, f32 } = this.#rsc
    const [widths, step, from] = [u32(at + 4), f32(at + 8), f32(at + 12)]
    const [offset, first, change] = [widths & 255, (widths >> 8) & 255, (widths >> 16) & 255]
    const chunks = Math.ceil(this.#frames / this.#chunk)
    const data = at + 16
    const end = (this.#rsc.view.byteLength - data) * 8
    const values = new Float32Array(this.#frames)
    for (let chunk = 0; chunk < chunks; chunk++) {
      let bit = chunks * (offset + first) + this.#bits(data, chunk * offset, offset)
      let value = this.#bits(data, chunks * offset + chunk * first, first)
      let slope = 0
      for (let frame = chunk * this.#chunk; frame < Math.min(this.#frames, (chunk + 1) * this.#chunk); frame++) {
        values[frame] = value * step + from
        // Rice: os bits de baixo, e quantos zeros vêm antes do 1 dizem os de cima. O sinal só vem se há mudança.
        let delta = this.#bits(data, bit, change)
        bit += change
        let high = 0
        while (bit < end && this.#bits(data, bit++, 1) === 0) high++
        delta += high * 2 ** change
        if (delta !== 0 && this.#bits(data, bit++, 1) === 1) delta = -delta
        slope += delta
        value += slope
      }
    }
    return values
  }

  /** `count` bits, até 32, a partir do bit `bit` depois de `at`, com os de menor peso primeiro. */
  #bits(at: number, bit: number, count: number): number {
    const { view } = this.#rsc
    let [value, have, byte] = [0, 0, at + (bit >>> 3)]
    let skip = bit & 7
    while (have < count) {
      const take = Math.min(8 - skip, count - have)
      const bits = byte < view.byteLength ? (view.getUint8(byte) >> skip) & ((1 << take) - 1) : 0
      value += bits * 2 ** have
      have += take
      skip = 0
      byte++
    }
    return value
  }
}

function places(reads: readonly Read[], frames: number): Float32Array {
  const values = new Float32Array(frames * 3)
  for (let frame = 0; frame < frames; frame++) for (let axis = 0; axis < 3; axis++) values[frame * 3 + axis] = reads[axis]?.(frame) ?? 0
  return values
}

/** Um giro de tamanho 1 não precisa dos 4 números: o de `missing` sai dos outros três. */
function turns(reads: readonly Read[], frames: number, missing: number | undefined): Float32Array {
  const values = new Float32Array(frames * 4)
  for (let frame = 0; frame < frames; frame++) {
    const turn = reads.slice(0, 4).map((read) => read(frame))
    if (turn.length === 3) turn.splice(missing ?? 3, 0, Math.sqrt(Math.max(0, 1 - turn.reduce((sum, value) => sum + value * value, 0))))
    const length = Math.hypot(...turn) || 1
    for (let axis = 0; axis < 4; axis++) values[frame * 4 + axis] = (turn[axis] ?? 0) / length
  }
  return values
}
