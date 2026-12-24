import { readFileSync, statSync } from 'node:fs'

import { drawableIn, embeddedIn, partsOf, texturesOf } from './geometry/drawable.ts'
import { Rsc } from './geometry/rsc.ts'

/** Onde está um modelo: os arquivos em que ele pode estar, na ordem em que o jogo procura, e o hash do nome dele. */
export interface Modelled {
  readonly name: number
  readonly files: readonly (readonly [extension: 'ydr' | 'ydd' | 'yft', file: string])[]
}

/** O que falta saber para ler a forma de um modelo (Props.shapeOrder). */
export interface ShapeOrder extends Modelled {
  /** Os .ytd em que o jogo procura as texturas do modelo: por eles e pelo nome, um script as troca. */
  readonly dicts: readonly number[]
  /** Por que nome a tela pede as texturas que vêm no próprio modelo e as do .ytd dele, se a resource o traz. */
  readonly own: string
  readonly ytd: string | undefined
}

/** Uma textura, do .ytd `file` ou do próprio modelo (Props.paintOrder). */
export type PaintOrder = { readonly texture: string } & ({ readonly file: string } | Modelled)

/** O que `read` dá, ou undefined se o arquivo é um ponteiro do Git LFS, está criptografado ou foge do padrão. */
export function attempt<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

/** Quando um arquivo foi salvo. */
export const timeOf = (file: string): number => attempt(() => Math.round(statSync(file).mtimeMs)) ?? 0

/** Quantos arquivos ficam abertos: os .ytd dos mapas são grandes, e as peças pedem uma textura de cada vez. */
const OPENED = 3
const opened = new Map<string, Rsc>()

export function open(file: string): Rsc {
  const key = `${file}|${timeOf(file)}`
  const rsc = opened.get(key) ?? new Rsc(readFileSync(file))
  // O último usado fica no fim da fila.
  opened.delete(key)
  opened.set(key, rsc)
  if (opened.size > OPENED) opened.delete(opened.keys().next().value!)
  return rsc
}

/** O modelo dentro do primeiro arquivo que o tem. */
export function modelIn({ name, files }: Modelled, read = open): { rsc: Rsc; at: number } | undefined {
  for (const [extension, file] of files) {
    const rsc = read(file)
    const at = drawableIn(rsc, extension, name)
    if (at !== undefined) return { rsc, at }
  }
  return undefined
}

/**
 * A forma de um modelo para a tela (sim/src/page/props.js), sem as texturas: de cada parte vai só o nome por que pedir a
 * dela, para a forma chegar primeiro e vários modelos dividirem as mesmas.
 */
export function readShape(order: ShapeOrder): Uint8Array | undefined {
  return attempt(() => {
    const found = modelIn(order)
    const parts = found && partsOf(found.rsc, found.at)
    if (parts === undefined || parts.length === 0) return undefined
    const embedded = embeddedIn(found!.rsc, found!.at)
    const own = embedded === undefined ? [] : texturesOf(found!.rsc, embedded, new Set(parts.flatMap(({ texture }) => texture ?? [])), undefined, true)
    return pack((put) => ({
      dicts: order.dicts,
      parts: parts.map(({ points, indices, texture, blend }) => {
        const mine = own.find(({ name }) => name === texture)
        // As que o jogo base tem ficam sem.
        const from = mine !== undefined ? order.own : order.ytd
        return { name: texture, points: put(points), indices: put(indices), blend, ...(texture !== undefined && from !== undefined ? { paint: `${from}/${texture}`, weight: mine?.data.length } : {}) }
      }),
    }))
  })
}

/** Uma textura de uma forma, como shapeOf a chama. */
export function readPaint(order: PaintOrder): Uint8Array | undefined {
  return attempt(() => {
    const model = 'file' in order ? undefined : modelIn(order)
    const [rsc, at] = 'file' in order ? [open(order.file), 0] : [model?.rsc, model && embeddedIn(model.rsc, model.at)]
    const [texture] = rsc === undefined || at === undefined ? [] : texturesOf(rsc, at, new Set([order.texture]), undefined, true)
    if (texture === undefined) return undefined
    const { format, width, height, levels, data } = texture
    if (format !== 'bgra') return pack((put) => ({ format, width, height, levels, data: put(data) }))
    // O arquivo tem azul, verde e vermelho; a placa espera o contrário.
    const pixels = data.slice(0, width * height * 4)
    for (let i = 0; i < pixels.length; i += 4) [pixels[i], pixels[i + 2]] = [pixels[i + 2]!, pixels[i]!]
    return pack((put) => ({ format: 'rgba', width, height, levels: 1, data: put(pixels) }))
  })
}

/** Junta pedaços de bytes: o tamanho de um cabeçalho em JSON, em 4 bytes, ele, e os pedaços nos lugares que ele diz. */
function pack(describe: (put: (bytes: Uint8Array) => readonly [from: number, size: number]) => unknown): Uint8Array {
  const pieces: Uint8Array[] = []
  let size = 0
  const head = Buffer.from(
    JSON.stringify(
      describe((bytes) => {
        const from = size
        pieces.push(bytes)
        // A placa de vídeo pede cada um num múltiplo de 4.
        const gap = -bytes.length & 3
        if (gap > 0) pieces.push(new Uint8Array(gap))
        size += bytes.length + gap
        return [from, bytes.length]
      }),
    ),
  )
  const length = Buffer.alloc(4)
  length.writeUInt32LE(head.length)
  return Buffer.concat([length, head, Buffer.alloc(-head.length & 3), ...pieces])
}
