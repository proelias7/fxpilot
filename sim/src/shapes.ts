import { readFileSync, statSync } from 'node:fs'

import { drawableIn, embeddedIn, partsOf, textureNamesIn, texturesOf, wheelsOf } from './geometry/drawable.ts'
import { Rsc } from './geometry/rsc.ts'
import { bonesOf, wornOf } from './geometry/worn.ts'

/** Onde está um modelo: os arquivos em que ele pode estar, na ordem em que o jogo procura, e o hash do nome dele. */
export interface Modelled {
  readonly name: number
  readonly files: readonly (readonly [extension: 'ydr' | 'ydd' | 'yft', file: string])[]
}

/** O lado maior das texturas de um .yft, em pontos: num veículo elas trazem letreiros, que se leem de perto. */
const SHARP = 1024

/** O que falta saber para ler a forma de um modelo (Props.shapeOrder). */
export interface ShapeOrder extends Modelled {
  /** Os .ytd em que o jogo procura as texturas do modelo: por eles e pelo nome, um script as troca. */
  readonly dicts: readonly number[]
  /** Por que nome a tela pede as texturas que vêm no próprio modelo e as do .ytd dele, se a resource o traz. */
  readonly own: string
  readonly ytd: string | undefined
}

/** O que ler para uma peça de roupa (Clothes.order). */
export interface WornOrder {
  /** Por que nome a tela a pede, e as texturas dela. */
  readonly key: string
  readonly file: string
  /** O nome dela no arquivo, em hash; 0 se ele só tem uma. */
  readonly name: number
  readonly slot: number
  /** O .ytd da textura que o ped veste, e com o que o nome dela começa, se o arquivo tem as de outras peças. */
  readonly ytd: string | undefined
  readonly texture: string | undefined
  /** O .ytd da cabeça que dá a cor à pele que a peça mostra, se ela só veio na clara. */
  readonly skin: string | undefined
  /** O .yft do ped, se uma resource o traz. */
  readonly skeleton: string | undefined
}

/** Uma textura, do primeiro dos .ytd `dicts` que a tem ou do próprio modelo (Props.paintOrder); com `sharp`, a de um veículo. */
export type PaintOrder = { readonly texture: string } & ({ readonly dicts: readonly string[]; readonly sharp: boolean } | Modelled)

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
export function modelIn({ name, files }: Modelled, read = open): { rsc: Rsc; at: number; extension: string } | undefined {
  for (const [extension, file] of files) {
    // Um que não dá para ler pode ter outro no lugar.
    const rsc = attempt(() => read(file))
    const at = rsc && drawableIn(rsc, extension, name)
    if (at !== undefined) return { rsc: rsc!, at, extension }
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
    const vehicle = found!.extension === 'yft'
    if (vehicle) parts.push(...wheelsOf(found!.rsc))
    const embedded = embeddedIn(found!.rsc, found!.at)
    const own = embedded === undefined ? [] : texturesOf(found!.rsc, embedded, new Set(parts.flatMap(({ texture }) => texture ?? [])), vehicle ? SHARP : undefined, true)
    return pack((put) => ({
      dicts: order.dicts,
      parts: parts.map(({ points, indices, texture, places, ...look }) => {
        const mine = own.find(({ name }) => name === texture)
        // As que o jogo base tem ficam sem.
        const from = mine !== undefined ? order.own : order.ytd
        return { name: texture, points: put(points), indices: put(indices), ...look, places: places?.map(forScreen), ...(texture !== undefined && from !== undefined ? { paint: `${from}/${texture}`, weight: mine?.data.length } : {}) }
      }),
    }))
  })
}

/** Uma peça de roupa para a tela: a forma, como a de um modelo, com os ossos que levam cada ponto. */
export function readWorn({ key, file, name, slot, ytd, texture, skin, skeleton }: WornOrder): Uint8Array | undefined {
  return attempt(() => {
    const rsc = open(file)
    const at = drawableIn(rsc, 'ydd', name)
    if (at === undefined) return undefined
    const { parts, rest, sleeves, sole } = wornOf(rsc, at, skeleton === undefined ? [] : (attempt(() => bonesOf(open(skeleton))) ?? []))
    if (parts.length === 0) return undefined
    // O jogo troca a textura de cor da peça pela que o ped veste, seja qual for o nome que o modelo lhe dá.
    const named = ytd === undefined ? undefined : attempt(() => textureNamesIn(open(ytd)))?.find((own) => texture === undefined || own.startsWith(texture))
    const embedded = embeddedIn(rsc, at)
    const own = named !== undefined || embedded === undefined ? [] : texturesOf(rsc, embedded, new Set(parts.flatMap(({ texture }) => texture ?? [])), undefined, true)
    return pack((put) => ({
      dicts: [], rest, sleeves, sole, slot, skin: skin && attempt(() => skinOf(skin)),
      parts: parts.map(({ points, indices, texture, bones, ...look }) => {
        const painted = named ?? own.find(({ name }) => name === texture)?.name
        return { name: painted, points: put(points), indices: put(indices), bones: put(bones!), ...look, ...(painted === undefined ? {} : { paint: `${key}/${painted}` }) }
      }),
    }))
  })
}

/** A pele clara com que o jogo guarda os corpos, em média. */
const FAIR = [172, 133, 116]

/** Por quanto multiplicar a pele clara para ela ficar como a de uma cabeça: a testa e o pescoço são o alto da textura. */
function skinOf(file: string): number[] | undefined {
  const rsc = open(file)
  const [texture] = texturesOf(rsc, 0, new Set(textureNamesIn(rsc)), undefined, true)
  if (texture === undefined || !texture.format.startsWith('dxt')) return undefined
  const size = texture.format === 'dxt1' ? 8 : 16
  const [wide, tall] = [Math.max(1, texture.width >> 2), Math.max(1, texture.height >> 4)]
  const sums = [0, 0, 0]
  for (let block = 0; block < wide * tall; block++) {
    // As duas cores de cada bloco, sem os pontos dele, bastam para a média.
    for (const from of [8, 6]) {
      const at = (block + 1) * size - from
      const color = texture.data[at]! | (texture.data[at + 1]! << 8)
      for (const [i, part] of [(color >> 11) / 31, ((color >> 5) & 63) / 63, (color & 31) / 31].entries()) sums[i]! += part
    }
  }
  return sums.map((sum, i) => (sum * 255) / (wide * tall * 2) / FAIR[i]!)
}

/** A rotação por linhas, como a das entidades, e o lugar. */
const forScreen = ([a, b, c, d, e, f, g, h, i, ...place]: readonly number[]) => [a, d, g, b, e, h, c, f, i, ...place]

function fromDicts(files: readonly string[], texture: string, sharp: boolean) {
  for (const file of files) {
    // Um deles pode ser um ponteiro do Git LFS.
    const found = attempt(() => texturesOf(open(file), 0, new Set([texture]), sharp ? SHARP : undefined, true)) ?? []
    if (found.length > 0) return found
  }
  return []
}

function fromModel(order: Modelled, texture: string) {
  const model = modelIn(order)
  const at = model && embeddedIn(model.rsc, model.at)
  return at === undefined ? [] : texturesOf(model!.rsc, at, new Set([texture]), model!.extension === 'yft' ? SHARP : undefined, true)
}

/** Uma textura de uma forma, como shapeOf a chama. */
export function readPaint(order: PaintOrder): Uint8Array | undefined {
  return attempt(() => {
    const [texture] = 'dicts' in order ? fromDicts(order.dicts, order.texture, order.sharp) : fromModel(order, order.texture)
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
