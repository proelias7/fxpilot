import { inflateRawSync } from 'node:zlib'

/** Magic dos recursos do RAGE ("RSC7"). */
const RSC7 = 0x37435352
/** Início da seção virtual, das estruturas, e da física, dos pontos das texturas: um ponteiro é um endereço numa delas. */
const [VIRTUAL, PHYSICAL] = [0x5000_0000, 0x6000_0000]

/** O tamanho que uma seção tem descomprimida, em páginas somadas nos bits de `flags`. */
function sizeOf(flags: number): number {
  const bits = (from: number, count: number) => (flags >>> from) & ((1 << count) - 1)
  const pages = bits(27, 1) + bits(26, 1) * 2 + bits(25, 1) * 4 + bits(24, 1) * 8 + bits(17, 7) * 16 + bits(11, 6) * 32 + bits(7, 4) * 64 + bits(5, 2) * 128 + bits(4, 1) * 256
  return (0x200 << bits(0, 4)) * pages
}

export class UnreadableResource extends Error {}

/** Um recurso RSC7 já descomprimido, lido pelos endereços virtuais que ele usa. */
export class Rsc {
  readonly view: DataView
  readonly version: number
  /** Onde a seção física começa: logo depois da virtual. */
  readonly #physical: number

  constructor(bytes: Uint8Array) {
    const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.length < 16 || head.getUint32(0, true) !== RSC7) {
      const magic = Buffer.from(bytes.subarray(0, 4)).toString('latin1')
      // O escrow do Cfx troca o arquivo inteiro por um cifrado, com este começo.
      if (magic === 'FXAP') throw new UnreadableResource('criptografado pelo escrow (FXAP)')
      // Sem o `git lfs pull`, o repositório só tem um texto de 130 bytes no lugar do mapa; nem o jogo o carrega.
      if (magic === 'vers') throw new UnreadableResource('ponteiro do Git LFS: rode `git lfs pull`')
      throw new UnreadableResource('não é um recurso RSC7')
    }
    this.version = head.getUint32(4, true)
    this.#physical = sizeOf(head.getUint32(8, true))
    let data: Buffer
    try {
      data = inflateRawSync(bytes.subarray(16))
    } catch {
      throw new UnreadableResource('conteúdo criptografado ou corrompido')
    }
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  }

  /** Deslocamento no arquivo de um ponteiro gravado em `at`, ou undefined se nulo ou fora das seções. */
  pointer(at: number): number | undefined {
    const address = this.view.getUint32(at, true)
    const offset = address >= PHYSICAL ? address - PHYSICAL + this.#physical : address - VIRTUAL
    return address === 0 || offset < 0 || offset >= this.view.byteLength ? undefined : offset
  }

  u8 = (at: number): number => this.view.getUint8(at)
  u16 = (at: number): number => this.view.getUint16(at, true)
  i16 = (at: number): number => this.view.getInt16(at, true)
  u32 = (at: number): number => this.view.getUint32(at, true)
  f32 = (at: number): number => this.view.getFloat32(at, true)
  /** Um pedaço do arquivo, sem copiar; undefined se passa do fim. */
  bytes = (at: number, length: number): Uint8Array | undefined =>
    at + length > this.view.byteLength ? undefined : new Uint8Array(this.view.buffer, this.view.byteOffset + at, length)
  /** Um texto terminado em zero. */
  text(at: number): string {
    let end = at
    while (end < this.view.byteLength && this.u8(end) !== 0) end++
    return Buffer.from(this.view.buffer, this.view.byteOffset + at, end - at).toString('latin1')
  }
  vec3 = (at: number): Vec3 => [this.f32(at), this.f32(at + 4), this.f32(at + 8)]
}

export type Vec3 = [number, number, number]

/** Matriz 3x4 por linhas de base: x' = p.x*m[0..2] + p.y*m[3..5] + p.z*m[6..8] + m[9..11]. */
export type Transform = readonly number[]

export const IDENTITY: Transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

export function apply(m: Transform, x: number, y: number, z: number): Vec3 {
  return [
    x * m[0]! + y * m[3]! + z * m[6]! + m[9]!,
    x * m[1]! + y * m[4]! + z * m[7]! + m[10]!,
    x * m[2]! + y * m[5]! + z * m[8]! + m[11]!,
  ]
}

/** A transformação que aplica `inner` e depois `outer`. */
export function compose(outer: Transform, inner: Transform): Transform {
  if (outer === IDENTITY) return inner
  if (inner === IDENTITY) return outer
  const out: number[] = []
  for (let row = 0; row < 3; row++) {
    const [x, y, z] = [inner[row * 3]!, inner[row * 3 + 1]!, inner[row * 3 + 2]!]
    for (let k = 0; k < 3; k++) out.push(x * outer[k]! + y * outer[3 + k]! + z * outer[6 + k]!)
  }
  out.push(...apply(outer, inner[9]!, inner[10]!, inner[11]!))
  return out
}

/** Quaternion (x, y, z, w), posição e escala como matriz. */
export function fromQuaternion([x, y, z, w]: readonly number[], position: Vec3, scale: Vec3 = [1, 1, 1]): Transform {
  const [a, b, c, d] = [x!, y!, z!, w!]
  const m = [
    1 - 2 * (b * b + c * c), 2 * (a * b + c * d), 2 * (a * c - b * d),
    2 * (a * b - c * d), 1 - 2 * (a * a + c * c), 2 * (b * c + a * d),
    2 * (a * c + b * d), 2 * (b * c - a * d), 1 - 2 * (a * a + b * b),
  ]
  return [...m.map((v, i) => v * scale[Math.floor(i / 3)]!), ...position]
}
