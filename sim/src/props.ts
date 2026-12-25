import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { Clothes, emptyRack, hang, type Rack } from './clothes.ts'
import { merged, PerFolder } from './folders.ts'
import { type Axles, axlesOf, bottomOf, cornersOf, type Texture, texturesOf, wheelsOf } from './geometry/drawable.ts'
import { type Archetype, joaat, readYtyp } from './geometry/meta.ts'
import { Rsc } from './geometry/rsc.ts'
import type { Box } from './models.ts'
import { attempt, type Modelled, modelIn, type PaintOrder, type ShapeOrder, timeOf } from './shapes.ts'

type Extension = 'ydr' | 'ydd' | 'yft' | 'ytd' | 'ycd'
type Files = Readonly<Record<Extension | 'close', Map<number, string>>>

/** O lado maior de uma imagem que um script põe direto na tela, que é de 1920. */
const ON_SCREEN = 2048

/** Os arquivos da pasta stream das resources, pelo hash do nome, e o que os .ytyp delas dizem dos modelos. */
interface Index {
  /** Em `close`, o .yft que o jogo mostra de perto, pelo nome do outro. */
  readonly files: Files
  readonly archetypes: Map<number, Archetype>
  readonly rack: Rack
}

/** Os .ytd dos veículos: o de cada modelo, e em qual procurar o que falta em outro. */
export interface Dictionaries {
  readonly of: ReadonlyMap<number, number>
  readonly parents: ReadonlyMap<number, number>
}
/** Os .ycd de uma pasta e das de dentro dela, pelo hash do nome; de dois com o mesmo nome vale o da pasta que vem depois, como nas atualizações do jogo. */
function clipsIn(folder: string, found = new Map<number, string>()): Map<number, string> {
  for (const entry of (attempt(() => readdirSync(folder, { withFileTypes: true })) ?? []).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const file = join(folder, entry.name)
    if (entry.isDirectory()) clipsIn(file, found)
    else if (/\.ycd$/i.test(entry.name)) found.set(joaat(entry.name.slice(0, -4).toLowerCase()), file)
  }
  return found
}

const NONE: Dictionaries = { of: new Map(), parents: new Map() }

/** Em quantos .ytd, um atrás do outro, se procura a textura de um veículo. */
const CHAIN = 8

const filesFrom = (of: (extension: keyof Files) => Map<number, string>): Files => ({ ydr: of('ydr'), ydd: of('ydd'), yft: of('yft'), close: of('close'), ytd: of('ytd'), ycd: of('ycd') })

/**
 * Os modelos que as resources trazem para os scripts criarem. De cada um só fica a caixa: a forma e as texturas são lidas
 * quando uma tela as pede, noutra thread (Reader, em sim/src/aside.ts), e quem as guarda é ela.
 */
export class Props {
  /** Muda quando muda o que as resources trazem: a tela larga o que ninguém mais mostra (props.js). */
  stamp = 0
  readonly #folders = new PerFolder(indexOf)
  #index: Omit<Index, 'rack'> = { files: filesFrom(() => new Map()), archetypes: new Map() }
  /** As roupas que cada resource traz, na ordem delas (sim/src/clothes.ts). */
  racks: readonly Rack[] = []
  #vehicles = NONE
  /** As animações do jogo que o usuário exportou para uma pasta do PC dele, e essa pasta. */
  #exported: ReadonlyMap<number, string> | undefined
  #exports: string | undefined
  /** De cada modelo, a caixa e, num veículo, a altura em que as rodas tocam o chão. */
  readonly #measures = new Map<number, { readonly box: Box; readonly bottom: number | undefined; readonly axles: Axles | undefined } | undefined>()
  readonly #stamps = new Map<number, string>()
  readonly #sizes = new Map<string, readonly [width: number, height: number] | undefined>()

  /** Passa a valer o que as resources destas pastas trazem; do que está em duas vale o da primeira. */
  learn(folders: readonly string[], vehicles = NONE): void {
    const found = this.#folders.of(folders)
    this.#vehicles = vehicles
    this.#index = { files: filesFrom((extension) => merged(found.map(({ files }) => files[extension]))), archetypes: merged(found.map(({ archetypes }) => archetypes)) }
    this.racks = found.map(({ rack }) => rack)
    this.stamp++
    this.#measures.clear()
    this.#stamps.clear()
    this.#sizes.clear()
  }

  /** Os arquivos de uma pasta, ou de todas, mudaram: o próximo learn os procura de novo. */
  forget(folder?: string): void {
    this.#folders.forget(folder)
  }

  /** A caixa do modelo, ou undefined se ele é do jogo base ou se o arquivo dele não dá para ler. */
  boxOf(model: number): Box | undefined {
    return this.#measureOf(model)?.box
  }

  /** A altura em que as rodas do modelo tocam o chão, a partir da origem dele; undefined se ele não as tem. */
  bottomOf(model: number): number | undefined {
    return this.#measureOf(model)?.bottom
  }

  /** Onde as rodas do modelo ficam, a partir da origem dele: as dos eixos da ponta e a distância até o meio. */
  axlesOf(model: number): Axles | undefined {
    return this.#measureOf(model)?.axles
  }

  #measureOf(model: number) {
    const name = model >>> 0
    if (!this.#measures.has(name)) this.#measures.set(name, this.#measure(name))
    return this.#measures.get(name)
  }

  /** Como a tela pede a forma do modelo: muda quando o arquivo dele ou o das texturas é trocado no disco. */
  nameOf(model: number): string {
    const name = model >>> 0
    let stamp = this.#stamps.get(name)
    if (stamp === undefined) {
      const times = [...this.#modelled(name, true).files.map(([, file]) => file), ...this.#dictsOf(this.#dictOf(name))].map(timeOf)
      this.#stamps.set(name, (stamp = Math.max(0, ...times).toString(36)))
    }
    return `${name}-${stamp}`
  }

  /** O que ler para a forma do modelo (readShape, em sim/src/shapes.ts). */
  shapeOrder(model: number): ShapeOrder {
    const name = model >>> 0
    const textures = this.#dictOf(name)
    const files = this.#dictsOf(textures)
    const time = Math.max(0, ...files.map(timeOf)).toString(36)
    return {
      ...this.#modelled(name, true),
      dicts: [name, textures, this.#index.archetypes.get(name)?.dictionary ?? 0],
      own: `model-${this.nameOf(model)}`,
      ytd: files.length === 0 ? undefined : `${this.#isVehicle(name) ? 'car' : 'ytd'}-${textures}-${time}`,
    }
  }

  /** O que ler para uma textura (readPaint), pelo nome que a forma dá a ela; undefined se ninguém mais a traz. */
  paintOrder(key: string): PaintOrder | undefined {
    const [from, name] = key.split('-', 2) as [string, string]
    const texture = key.slice(key.indexOf('/') + 1)
    if (from === 'model') return { ...this.#modelled(Number(name), true), texture }
    const dicts = this.#dictsOf(Number(name))
    return dicts.length === 0 ? undefined : { dicts, sharp: from === 'car', texture }
  }

  /** O arquivo de nome `name`, em hash, que uma resource traz. */
  fileOf(extension: Extension, name: number): string | undefined {
    return this.#index.files[extension].get(name >>> 0)
  }

  /** O nome de um modelo que uma resource traz, pelo arquivo dele: o que nenhum script escreve por extenso. */
  modelName(model: number): string | undefined {
    const file = (['ydr', 'yft'] as const).map((extension) => this.fileOf(extension, model)).find((path) => path !== undefined)
    return file === undefined ? undefined : basename(file).replace(/\.[^.]+$/, '').toLowerCase()
  }

  /** Onde estão as animações exportadas do jogo. São milhares e não mudam: a pasta só é lida na primeira que alguém pede, e uma vez. */
  learnClips(folder: string | undefined): void {
    if (folder === this.#exports && this.#exported?.size !== 0) return
    this.#exports = folder
    this.#exported = undefined
  }

  /** O arquivo das animações `dict`: o de uma resource, ou o que o usuário exportou do jogo. */
  clipsOf(dict: string | number): string | undefined {
    const name = typeof dict === 'number' ? dict : joaat(dict)
    return this.#index.files.ycd.get(name) ?? (this.#exported ??= this.#exports === undefined ? new Map() : clipsIn(this.#exports)).get(name)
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

  /** Um .yft que não é de um .ytyp é de um veículo, mesmo que sem vehicles.meta: o de um do jogo que a resource troca. */
  #isVehicle(name: number): boolean {
    const { files, archetypes } = this.#index
    return files.yft.has(name) && !archetypes.has(name)
  }

  /** O .ytd de um modelo. O de um veículo tem o nome dele, quando nada diz outro. */
  #dictOf(name: number): number {
    return this.#vehicles.of.get(name) ?? this.#index.archetypes.get(name)?.textures ?? (this.#isVehicle(name) ? name : 0)
  }

  /** Os .ytd em que o jogo procura as texturas de um modelo (sim/src/assets.ts). */
  dictsFor(model: number): string[] {
    return this.#dictsOf(this.#dictOf(model >>> 0))
  }

  /** Os arquivos em que procurar as texturas de um .ytd: ele e aqueles de que ele herda. */
  #dictsOf(dict: number): string[] {
    const found: string[] = []
    for (let next: number | undefined = dict, i = 0; next !== undefined && i < CHAIN; next = this.#vehicles.parents.get(next), i++) {
      const file = this.#index.files.ytd.get(next)
      if (file !== undefined) found.push(file)
    }
    return found
  }

  #measure(name: number): { box: Box; bottom: number | undefined; axles: Axles | undefined } | undefined {
    const found = attempt(() => modelIn(this.#modelled(name), (file) => new Rsc(readFileSync(file))))
    const archetype = this.#index.archetypes.get(name)
    const [min, max] = found !== undefined ? cornersOf(found.rsc, found.at) : archetype !== undefined ? [archetype.min, archetype.max] : []
    if (min === undefined || max === undefined || ![...min, ...max].every(Number.isFinite) || min.some((value, axis) => value > max[axis]!)) return undefined
    const wheels = found?.extension === 'yft' ? (attempt(() => wheelsOf(found.rsc)) ?? []) : []
    return { box: [...min, ...max], bottom: attempt(() => bottomOf(wheels)), axles: axlesOf(wheels) }
  }

  /** Onde o modelo pode estar; com `close`, na versão mais detalhada de um .yft, se ela existe. */
  #modelled(name: number, close = false): Modelled {
    const { files, archetypes } = this.#index
    const near = close ? files.close.get(name) : undefined
    const from = (['ydr', 'yft', 'ydd'] as const).map((extension) => [extension, files[extension].get(extension === 'ydd' ? (archetypes.get(name)?.dictionary ?? 0) : name)] as const)
    const known = from.filter((entry): entry is readonly ['ydr' | 'yft' | 'ydd', string] => entry[1] !== undefined)
    return { name, files: near === undefined ? known : [['yft', near], ...known] }
  }
}

export const props = new Props()
export const clothes = new Clothes()

/** O que a pasta stream de uma resource traz. */
function indexOf(folder: string): Index {
  const files = filesFrom(() => new Map())
  const archetypes = new Map<number, Archetype>()
  const rack = emptyRack()
  for (const [file, name, extension] of streamed(join(folder, 'stream'))) {
    hang(rack, file, name, extension)
    if (extension === 'ymt') continue
    // De dois com o mesmo nome vale o primeiro.
    if (extension !== 'ytyp') {
      if (!files[extension].has(joaat(name))) files[extension].set(joaat(name), file)
      const base = extension === 'yft' ? /^(.+)_hi$/i.exec(name)?.[1] : undefined
      if (base !== undefined && !files.close.has(joaat(base))) files.close.set(joaat(base), file)
    } else for (const archetype of attempt(() => readYtyp(new Rsc(readFileSync(file)))) ?? []) if (!archetypes.has(archetype.name)) archetypes.set(archetype.name, archetype)
  }
  return { files, archetypes, rack }
}

function* streamed(folder: string): Generator<[file: string, name: string, extension: Extension | 'ytyp' | 'ymt']> {
  for (const entry of attempt(() => readdirSync(folder, { withFileTypes: true })) ?? []) {
    const file = join(folder, entry.name)
    if (entry.isDirectory()) yield* streamed(file)
    const match = /^(.+)\.(ydr|ydd|yft|ytd|ycd|ytyp|ymt)$/i.exec(entry.name)
    if (match !== null) yield [file, match[1]!, match[2]!.toLowerCase() as Extension | 'ytyp' | 'ymt']
  }
}
