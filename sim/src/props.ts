import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { merged, PerFolder } from './folders.ts'
import { cornersOf, type Texture, texturesOf } from './geometry/drawable.ts'
import { type Archetype, joaat, readYtyp } from './geometry/meta.ts'
import { Rsc } from './geometry/rsc.ts'
import type { Box } from './models.ts'
import { attempt, type Modelled, modelIn, type PaintOrder, type ShapeOrder, timeOf } from './shapes.ts'

type Extension = 'ydr' | 'ydd' | 'yft' | 'ytd' | 'ycd'

/** O lado maior de uma imagem que um script põe direto na tela, que é de 1920. */
const ON_SCREEN = 2048

/** Os arquivos da pasta stream das resources, pelo hash do nome, e o que os .ytyp delas dizem dos modelos. */
interface Index {
  readonly files: Readonly<Record<Extension, Map<number, string>>>
  readonly archetypes: Map<number, Archetype>
}

/**
 * Os modelos que as resources trazem para os scripts criarem. De cada um só fica a caixa: a forma e as texturas são lidas
 * quando uma tela as pede, noutra thread (Reader, em sim/src/aside.ts), e quem as guarda é ela.
 */
export class Props {
  /** Muda quando muda o que as resources trazem: a tela larga o que ninguém mais mostra (props.js). */
  stamp = 0
  readonly #folders = new PerFolder(indexOf)
  #index: Index = { files: { ydr: new Map(), ydd: new Map(), yft: new Map(), ytd: new Map(), ycd: new Map() }, archetypes: new Map() }
  readonly #boxes = new Map<number, Box | undefined>()
  readonly #stamps = new Map<number, string>()
  readonly #sizes = new Map<string, readonly [width: number, height: number] | undefined>()

  /** Passa a valer o que as resources destas pastas trazem; do que está em duas vale o da primeira. */
  learn(folders: readonly string[]): void {
    const found = this.#folders.of(folders)
    const files = (extension: Extension) => merged(found.map((index) => index.files[extension]))
    this.#index = { files: { ydr: files('ydr'), ydd: files('ydd'), yft: files('yft'), ytd: files('ytd'), ycd: files('ycd') }, archetypes: merged(found.map(({ archetypes }) => archetypes)) }
    this.stamp++
    this.#boxes.clear()
    this.#stamps.clear()
    this.#sizes.clear()
  }

  /** Os arquivos de uma pasta, ou de todas, mudaram: o próximo learn os procura de novo. */
  forget(folder?: string): void {
    this.#folders.forget(folder)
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
      const { files, archetypes } = this.#index
      const { textures = 0, dictionary = 0 } = archetypes.get(name) ?? {}
      const from = [files.ydr.get(name), files.yft.get(name), files.ydd.get(dictionary), files.ytd.get(textures)]
      const times = from.map((file) => (file === undefined ? 0 : timeOf(file)))
      this.#stamps.set(name, (stamp = Math.max(...times).toString(36)))
    }
    return `${name}-${stamp}`
  }

  /** O que ler para a forma do modelo (readShape, em sim/src/shapes.ts). */
  shapeOrder(model: number): ShapeOrder {
    const name = model >>> 0
    const { files, archetypes } = this.#index
    const { textures = 0, dictionary = 0 } = archetypes.get(name) ?? {}
    const file = files.ytd.get(textures)
    return { ...this.#modelled(name), dicts: [name, textures, dictionary], own: `model-${this.nameOf(model)}`, ytd: file && `ytd-${textures}-${timeOf(file).toString(36)}` }
  }

  /** O que ler para uma textura (readPaint), pelo nome que a forma dá a ela; undefined se ninguém mais a traz. */
  paintOrder(key: string): PaintOrder | undefined {
    const [from, name] = key.split('-', 2) as [string, string]
    const texture = key.slice(key.indexOf('/') + 1)
    if (from === 'model') return { ...this.#modelled(Number(name)), texture }
    const file = this.#index.files.ytd.get(Number(name))
    return file === undefined ? undefined : { file, texture }
  }

  /** O arquivo das animações `dict`, se uma resource o traz. */
  clipsOf(dict: string): string | undefined {
    return this.#index.files.ycd.get(joaat(dict))
  }

  /** Se uma resource traz o .ytd `dict`. */
  brings(dict: string): boolean {
    return this.#index.files.ytd.has(joaat(dict.toLowerCase()))
  }

  /** Uma textura do .ytd `dict` de uma resource, para DrawSprite e afins. */
  textureOf(dict: string, name: string): Texture | undefined {
    const file = this.#index.files.ytd.get(joaat(dict.toLowerCase()))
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
    const found = attempt(() => modelIn(this.#modelled(name), (file) => new Rsc(readFileSync(file))))
    const archetype = this.#index.archetypes.get(name)
    const [min, max] = found !== undefined ? cornersOf(found.rsc, found.at) : archetype !== undefined ? [archetype.min, archetype.max] : []
    if (min === undefined || max === undefined || ![...min, ...max].every(Number.isFinite) || min.some((value, axis) => value > max[axis]!)) return undefined
    return [...min, ...max]
  }

  #modelled(name: number): Modelled {
    const { files, archetypes } = this.#index
    const from = (['ydr', 'yft', 'ydd'] as const).map((extension) => [extension, files[extension].get(extension === 'ydd' ? (archetypes.get(name)?.dictionary ?? 0) : name)] as const)
    return { name, files: from.filter((entry): entry is readonly ['ydr' | 'yft' | 'ydd', string] => entry[1] !== undefined) }
  }
}

export const props = new Props()

/** O que a pasta stream de uma resource traz. */
function indexOf(folder: string): Index {
  const files: Index['files'] = { ydr: new Map(), ydd: new Map(), yft: new Map(), ytd: new Map(), ycd: new Map() }
  const archetypes = new Map<number, Archetype>()
  for (const [file, name, extension] of streamed(join(folder, 'stream'))) {
    // De dois com o mesmo nome vale o primeiro.
    if (extension !== 'ytyp') {
      if (!files[extension].has(joaat(name))) files[extension].set(joaat(name), file)
    } else for (const archetype of attempt(() => readYtyp(new Rsc(readFileSync(file)))) ?? []) if (!archetypes.has(archetype.name)) archetypes.set(archetype.name, archetype)
  }
  return { files, archetypes }
}

function* streamed(folder: string): Generator<[file: string, name: string, extension: Extension | 'ytyp']> {
  for (const entry of attempt(() => readdirSync(folder, { withFileTypes: true })) ?? []) {
    const file = join(folder, entry.name)
    if (entry.isDirectory()) yield* streamed(file)
    const match = /^(.+)\.(ydr|ydd|yft|ytd|ycd|ytyp)$/i.exec(entry.name)
    if (match !== null) yield [file, match[1]!, match[2]!.toLowerCase() as Extension | 'ytyp']
  }
}
