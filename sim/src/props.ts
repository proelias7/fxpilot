import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { cornersOf, drawableIn, embeddedIn, partsOf, type Texture, texturesOf } from './geometry/drawable.ts'
import { type Archetype, joaat, readYtyp } from './geometry/meta.ts'
import { Rsc } from './geometry/rsc.ts'
import type { Box } from './models.ts'

type Extension = 'ydr' | 'ydd' | 'yft' | 'ytd'

/** O lado maior de uma imagem que um script põe direto na tela, que é de 1920. */
const ON_SCREEN = 2048

/** Por quanto tempo, em ms, um .ytd aberto fica à espera de outra textura dele: os dos mapas são grandes, e as peças pedem uma de cada vez. */
const OPENED = 5000

/** Os arquivos da pasta stream das resources, pelo hash do nome, e o que os .ytyp delas dizem dos modelos. */
interface Index {
  readonly files: Readonly<Record<Extension, Map<number, string>>>
  readonly archetypes: Map<number, Archetype>
}

/**
 * Os modelos que as resources trazem para os scripts criarem. De cada um só fica a caixa: a forma e as texturas são lidas
 * quando uma tela as pede, e quem as guarda é ela.
 */
export class Props {
  #folders: () => readonly string[] = () => []
  #index: Index | undefined
  readonly #boxes = new Map<number, Box | undefined>()
  readonly #stamps = new Map<number, string>()
  readonly #sizes = new Map<string, readonly [width: number, height: number] | undefined>()

  /** De onde vêm as pastas das resources, das que mandam mais para as que mandam menos. */
  learn(folders: () => readonly string[]): void {
    this.#folders = folders
    this.forget()
    // Já: procurar no meio do jogo pararia todos os players por um instante.
    this.#files()
  }

  /** Os arquivos ou as resources mudaram: procura tudo de novo quando alguém perguntar. */
  forget(): void {
    this.#index = undefined
    if (this.#opened !== undefined) clearTimeout(this.#opened.timer)
    this.#opened = undefined
    this.#boxes.clear()
    this.#stamps.clear()
    this.#sizes.clear()
  }

  /** A caixa do modelo, ou undefined se ele é do jogo base ou se o arquivo dele não dá para ler. */
  boxOf(model: number): Box | undefined {
    const name = model >>> 0
    if (!this.#boxes.has(name)) this.#boxes.set(name, this.#measure(name))
    return this.#boxes.get(name)
  }

  /** Como a tela pede a forma do modelo: muda quando o arquivo dele ou o das texturas é trocado no disco. */
  nameOf(model: number): string {
    const name = model >>> 0
    let stamp = this.#stamps.get(name)
    if (stamp === undefined) {
      const { files, archetypes } = this.#files()
      const { textures = 0, dictionary = 0 } = archetypes.get(name) ?? {}
      const from = [files.ydr.get(name), files.yft.get(name), files.ydd.get(dictionary), files.ytd.get(textures)]
      const times = from.map((file) => (file === undefined ? 0 : timeOf(file)))
      this.#stamps.set(name, (stamp = Math.max(...times).toString(36)))
    }
    return `${name}-${stamp}`
  }

  /**
   * A forma do modelo para a tela (sim/src/page/props.js): o tamanho de um cabeçalho em JSON, em 4 bytes, ele, e os pontos,
   * os índices e as texturas nos lugares que ele diz. As texturas de um .ytd vão só com o nome por que pedi-las (paintOf):
   * vários modelos dividem as mesmas.
   */
  shapeOf(model: number): Uint8Array | undefined {
    const name = model >>> 0
    const found = attempt(() => this.#open(name))
    if (found === undefined) return undefined
    return attempt(() => {
      const { rsc, at } = found
      const parts = partsOf(rsc, at)
      if (parts.length === 0) return undefined
      const { files, archetypes } = this.#files()
      const { textures = 0, dictionary = 0 } = archetypes.get(name) ?? {}
      const wanted = new Set(parts.flatMap(({ texture }) => texture ?? []))
      const embedded = embeddedIn(rsc, at)
      const own = embedded === undefined ? [] : texturesOf(rsc, embedded, wanted, undefined, true)
      const file = files.ytd.get(textures)
      // As que o jogo base tem ficam sem.
      return pack(parts, own, [name, textures, dictionary], file && `${textures}-${timeOf(file).toString(36)}`)
    })
  }

  /** Uma textura de um .ytd para as peças de um modelo, como shapeOf a chama: o .ytd e o nome dela. */
  paintOf(key: string): Uint8Array | undefined {
    const [dict, name] = [Number.parseInt(key, 10), key.slice(key.indexOf('/') + 1)]
    const file = this.#files().files.ytd.get(dict)
    if (file === undefined) return undefined
    return attempt(() => {
      const found = texturesOf(this.#ytd(file), 0, new Set([name]), undefined, true)
      return found.length === 0 ? undefined : pack([], found, [])
    })
  }

  #opened: { readonly file: string; readonly rsc: Rsc; readonly timer: NodeJS.Timeout } | undefined

  #ytd(file: string): Rsc {
    if (this.#opened !== undefined) clearTimeout(this.#opened.timer)
    const rsc = this.#opened?.file === file ? this.#opened.rsc : new Rsc(readFileSync(file))
    this.#opened = { file, rsc, timer: setTimeout(() => (this.#opened = undefined), OPENED).unref() }
    return rsc
  }

  /** Se uma resource traz o .ytd `dict`. */
  brings(dict: string): boolean {
    return this.#files().files.ytd.has(joaat(dict.toLowerCase()))
  }

  /** Uma textura do .ytd `dict` de uma resource, para DrawSprite e afins. */
  textureOf(dict: string, name: string): Texture | undefined {
    const file = this.#files().files.ytd.get(joaat(dict.toLowerCase()))
    return file === undefined ? undefined : attempt(() => texturesOf(new Rsc(readFileSync(file)), 0, new Set([name.toLowerCase()]), ON_SCREEN))?.[0]
  }

  /** O tamanho dela, guardado: há script que o pergunta a cada quadro, e ler o .ytd toda vez pararia o jogo. */
  sizeOf(dict: string, name: string): readonly [width: number, height: number] | undefined {
    const key = `${dict}/${name}`.toLowerCase()
    if (!this.#sizes.has(key)) {
      const texture = this.textureOf(dict, name)
      this.#sizes.set(key, texture && [texture.width, texture.height])
    }
    return this.#sizes.get(key)
  }

  #measure(name: number): Box | undefined {
    const found = attempt(() => this.#open(name))
    const archetype = this.#files().archetypes.get(name)
    const [min, max] = found !== undefined ? cornersOf(found.rsc, found.at) : archetype !== undefined ? [archetype.min, archetype.max] : []
    if (min === undefined || max === undefined || ![...min, ...max].every(Number.isFinite) || min.some((value, axis) => value > max[axis]!)) return undefined
    return [...min, ...max]
  }

  #open(name: number): { rsc: Rsc; at: number } | undefined {
    const { files, archetypes } = this.#files()
    for (const extension of ['ydr', 'yft', 'ydd'] as const) {
      const file = files[extension].get(extension === 'ydd' ? (archetypes.get(name)?.dictionary ?? 0) : name)
      if (file === undefined) continue
      const rsc = new Rsc(readFileSync(file))
      const at = drawableIn(rsc, extension, name)
      if (at !== undefined) return { rsc, at }
    }
    return undefined
  }

  #files(): Index {
    if (this.#index !== undefined) return this.#index
    const files: Index['files'] = { ydr: new Map(), ydd: new Map(), yft: new Map(), ytd: new Map() }
    const archetypes = new Map<number, Archetype>()
    for (const folder of new Set(this.#folders())) {
      for (const [file, name, extension] of streamed(join(folder, 'stream'))) {
        // De dois com o mesmo nome vale o primeiro.
        if (extension !== 'ytyp') {
          if (!files[extension].has(joaat(name))) files[extension].set(joaat(name), file)
        } else for (const archetype of attempt(() => readYtyp(new Rsc(readFileSync(file)))) ?? []) if (!archetypes.has(archetype.name)) archetypes.set(archetype.name, archetype)
      }
    }
    return (this.#index = { files, archetypes })
  }
}

export const props = new Props()

/** O que `read` dá, ou undefined se o arquivo é um ponteiro do Git LFS, está criptografado ou foge do padrão. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

/** Quando um arquivo foi salvo. */
const timeOf = (file: string): number => attempt(() => Math.round(statSync(file).mtimeMs)) ?? 0

function* streamed(folder: string): Generator<[file: string, name: string, extension: Extension | 'ytyp']> {
  for (const entry of attempt(() => readdirSync(folder, { withFileTypes: true })) ?? []) {
    const file = join(folder, entry.name)
    if (entry.isDirectory()) yield* streamed(file)
    const match = /^(.+)\.(ydr|ydd|yft|ytd|ytyp)$/i.exec(entry.name)
    if (match !== null) yield [file, match[1]!, match[2]!.toLowerCase() as Extension | 'ytyp']
  }
}

/**
 * `dicts` são os .ytd em que o jogo procura as texturas do modelo: por eles e pelo nome, um script as troca. Em `ytd` estão
 * as que não vêm em `textures`.
 */
function pack(parts: ReturnType<typeof partsOf>, textures: readonly Texture[], dicts: readonly number[], ytd?: string): Uint8Array {
  const pieces: Uint8Array[] = []
  let size = 0
  const put = (bytes: Uint8Array) => {
    const from = size
    pieces.push(bytes)
    // A placa de vídeo pede cada um num múltiplo de 4.
    const gap = -bytes.length & 3
    if (gap > 0) pieces.push(new Uint8Array(gap))
    size += bytes.length + gap
    return [from, bytes.length]
  }
  const head = Buffer.from(
    JSON.stringify({
      dicts,
      parts: parts.map(({ points, indices, texture, blend }) => {
        const own = textures.findIndex(({ name }) => name === texture)
        return { name: texture, points: put(points), indices: put(indices), texture: own, ...(own < 0 && texture !== undefined && ytd !== undefined ? { paint: `${ytd}/${texture}` } : {}), blend }
      }),
      textures: textures.map(({ format, width, height, levels, data }) => ({ format, width, height, levels, data: put(data) })),
    }),
  )
  const length = Buffer.alloc(4)
  length.writeUInt32LE(head.length)
  return Buffer.concat([length, head, Buffer.alloc(-head.length & 3), ...pieces])
}
