import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Rsc } from './rsc.ts'

/** A transparência de uma textura, de 0 a 255, uma por ponto. */
export interface Mask {
  /** Para quem já tem a máscara não a pedir de novo. */
  readonly id: string
  readonly width: number
  readonly height: number
  readonly alpha: Uint8Array
}

/** Início da seção física do recurso, em que ficam os pontos das texturas. */
const PHYSICAL = 0x6000_0000

/** Bytes de uma seção, pelas flags dela no cabeçalho do recurso. */
export function sectionSize(flags: number): number {
  const count = (shift: number, bits: number) => (flags >>> shift) & ((1 << bits) - 1)
  const pages = count(4, 1) * 16 + count(5, 2) * 8 + count(7, 4) * 4 + count(11, 6) * 2 + count(17, 7) + count(24, 1) / 2 + count(25, 1) / 4 + count(26, 1) / 8 + count(27, 1) / 16
  return (0x2000 << (flags & 0xf)) * pages
}

/**
 * A transparência de uma textura de um .ytd. Os formatos são os que as máscaras do radar usam: DXT5, DXT3 e os sem
 * compressão. Um sem transparência vale pelo brilho.
 */
export function readMask(bytes: Uint8Array, name: string): Mask | undefined {
  const rsc = new Rsc(bytes)
  const base = sectionSize(new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true))
  const list = rsc.pointer(0x30)
  if (list === undefined) return undefined
  for (let i = 0; i < rsc.u16(0x38); i++) {
    const texture = rsc.pointer(list + i * 8)
    const title = texture === undefined ? undefined : rsc.pointer(texture + 0x28)
    if (texture === undefined || title === undefined || textAt(rsc, title).toLowerCase() !== name.toLowerCase()) continue
    const [width, height, stride, format] = [rsc.u16(texture + 0x50), rsc.u16(texture + 0x52), rsc.u16(texture + 0x56), rsc.u32(texture + 0x58)]
    const { view } = rsc
    const start = base + rsc.u32(texture + 0x70) - PHYSICAL
    if (start < 0 || start >= view.byteLength) return undefined
    const pixels = new Uint8Array(view.buffer, view.byteOffset + start, view.byteLength - start)
    const alpha = alphaOf(pixels, format, width, height, stride)
    return alpha && { id: `${name}-${width}x${height}`, width, height, alpha }
  }
  return undefined
}

function textAt(rsc: Rsc, at: number): string {
  let text = ''
  for (let c = rsc.u8(at); c !== 0 && text.length < 128; c = rsc.u8(++at)) text += String.fromCharCode(c)
  return text
}

const code = (text: string) => Buffer.from(text, 'latin1').readUInt32LE(0)
const [DXT3, DXT5, A8, L8, A8R8G8B8] = [code('DXT3'), code('DXT5'), 28, 50, 21]

function alphaOf(pixels: Uint8Array, format: number, width: number, height: number, stride: number): Uint8Array | undefined {
  const alpha = new Uint8Array(width * height)
  if (format === A8 || format === L8 || format === A8R8G8B8) {
    const [step, first] = format === A8R8G8B8 ? [4, 3] : [1, 0]
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) alpha[y * width + x] = pixels[y * stride + x * step + first] ?? 0
    return alpha
  }
  if (format !== DXT5 && format !== DXT3) return undefined
  // Blocos de 4 x 4 pontos, com 16 bytes: os 8 primeiros são da transparência.
  const across = Math.max(1, (width + 3) >> 2)
  for (let block = 0; block < across * Math.max(1, (height + 3) >> 2); block++) {
    const at = block * 16
    const [left, top] = [(block % across) * 4, Math.floor(block / across) * 4]
    const [a, b] = [pixels[at] ?? 0, pixels[at + 1] ?? 0]
    const steps = a > b ? 7 : 5
    const levels = [a, b, ...Array.from({ length: steps - 1 }, (_, i) => ((steps - 1 - i) * a + (i + 1) * b) / steps), ...(a > b ? [] : [0, 255])]
    for (let i = 0; i < 16; i++) {
      const [x, y] = [left + (i & 3), top + (i >> 2)]
      if (x >= width || y >= height) continue
      if (format === DXT3) alpha[y * width + x] = (((pixels[at + (i >> 1)] ?? 0) >> ((i & 1) * 4)) & 15) * 17
      else {
        // Três bits por ponto, que podem cair em dois bytes.
        const bit = i * 3
        const byte = at + 2 + (bit >> 3)
        const pair = (pixels[byte] ?? 0) | ((bit >> 3 < 5 ? (pixels[byte + 1] ?? 0) : 0) << 8)
        alpha[y * width + x] = levels[(pair >> (bit & 7)) & 7]!
      }
    }
  }
  return alpha
}

/** A máscara `name` do .ytd `dict` de uma das pastas; undefined se nenhuma o traz ou se não dá para lê-lo. */
export function findMask(folders: readonly string[], dict: string, name: string): Mask | undefined {
  const file = find(folders.map((folder) => join(folder, 'stream')), `${dict}.ytd`.toLowerCase())
  if (file === undefined) return undefined
  try {
    return readMask(readFileSync(file), name)
  } catch {
    // Criptografado, ponteiro do Git LFS ou outro formato: fica o recorte do jogo.
    return undefined
  }
}

function find(folders: readonly string[], wanted: string): string | undefined {
  for (const folder of folders) {
    let entries
    try {
      entries = readdirSync(folder, { withFileTypes: true })
    } catch {
      continue
    }
    const file = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === wanted)
    if (file !== undefined) return join(folder, file.name)
    const inside = find(entries.filter((entry) => entry.isDirectory()).map(({ name }) => join(folder, name)), wanted)
    if (inside !== undefined) return inside
  }
  return undefined
}
