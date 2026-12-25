import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { hashString } from '../engine/src/core/natives/index.ts'
import { merged, PerFolder } from './folders.ts'
import { completed, type Handling, HEAVY, readHandlings, topSpeedOf } from './handling.ts'
import { joaat } from './geometry/meta.ts'
import { type Dictionaries, props } from './props.ts'
import vehicles from './vehicles.json' with { type: 'json' }

/** Caixa de um modelo a partir da origem dele: mínimos e máximos de x, y e z, em metros. */
export type Box = readonly [number, number, number, number, number, number]

/** Tipo de um veículo, como o vehicles.meta o dá, sem o VEHICLE_TYPE_ da frente. */
export type VehicleKind =
  | 'CAR' | 'BIKE' | 'BICYCLE' | 'QUADBIKE' | 'BOAT' | 'HELI' | 'PLANE' | 'TRAILER' | 'TRAIN' | 'SUBMARINE' | 'SUBMARINECAR'
  | 'AMPHIBIOUS_AUTOMOBILE' | 'AMPHIBIOUS_QUADBIKE' | 'BLIMP'

export interface VehicleModel {
  readonly name: string
  /** Só dos veículos do jogo: o tamanho dos que uma resource traz está no modelo, que não é lido. */
  readonly box: Box | undefined
  readonly kind: VehicleKind
  /** A classe que GetVehicleClass dá: 7 é super, 8 é moto, 18 é emergência. */
  readonly type: number
  readonly seats: number
  /** Em metros por segundo. */
  readonly speed: number
  readonly acceleration: number
  readonly braking: number
  readonly traction: number
  /** O nome do handling dele no handling.meta, em minúsculas. */
  readonly handling: string
  /** O texto que GetDisplayNameFromVehicleModel dá, e o que o jogo mostra por ele. */
  readonly label: string
  readonly title: string
}

type Row = [number, number, number, number, number, number, VehicleKind, number, number, number, number, number, string, string, number, string]

/** Os veículos do GTA V, com os dados de https://github.com/DurtyFree/gta-v-data-dumps. */
const VEHICLES = new Map<number, VehicleModel>()
for (const [name, row] of Object.entries(vehicles as unknown as Record<string, Row>)) {
  const [x0, y0, z0, x1, y1, z1, kind, type, seats, speed, acceleration, braking, label, title, traction, handling] = row
  VEHICLES.set(hashString(name), { name, box: [x0, y0, z0, x1, y1, z1], kind, type, seats, speed, acceleration, braking, traction, handling: handling || name, label, title })
}
/** O nome que o jogo mostra por cada texto de veículo. */
const TITLES = new Map([...VEHICLES.values()].map(({ label, title }) => [hashString(label), title]))

/** Os que as resources iniciadas acrescentam. */
let added: ReadonlyMap<number, VehicleModel> = new Map()
/** E as cores com que os veículos nascem, segundo elas. */
let born: ReadonlyMap<number, readonly number[]> = new Map()

/** Os handlings que elas trazem, para veículos delas ou do jogo: os arquivos só são lidos quando alguém dirige ou pergunta. */
let handlings: () => ReadonlyMap<string, Handling> = () => new Map()
/** Muda quando elas mudam: quem guardou um handling precisa refazê-lo. */
export let handlingStamp = 0

export const vehicleModel = (model: number): VehicleModel | undefined => VEHICLES.get(model >>> 0) ?? added.get(model >>> 0)
/** As cores com que um veículo nasce: a primária, a secundária, o perolado, a das rodas, a do interior e a do painel. O jogo sorteia uma lista; aqui vale a primeira. */
export const coatsOf = (model: number): readonly number[] => born.get(model >>> 0) ?? []
/** A do modelo que uma resource traz ou, sem ele, a do jogo. */
export const vehicleBox = (model: number): Box | undefined => props.boxOf(model) ?? vehicleModel(model)?.box
/** A que altura da origem do modelo o veículo toca o chão: a das rodas, que no modelo de uma resource ficam fora da caixa. */
export const vehicleBase = (model: number): number | undefined => props.bottomOf(model) ?? vehicleBox(model)?.[2]
export const vehicleModels = (): string[] => [...VEHICLES.values(), ...added.values()].map(({ name }) => name)
export const vehicleTitle = (label: string): string | undefined => TITLES.get(hashString(label)) || undefined

/** As classes na ordem dos números que GetVehicleClass dá. */
export const CLASSES = [
  'COMPACT', 'SEDAN', 'SUV', 'COUPE', 'MUSCLE', 'SPORT_CLASSIC', 'SPORT', 'SUPER', 'MOTORCYCLE', 'OFF_ROAD', 'INDUSTRIAL', 'UTILITY',
  'VAN', 'CYCLE', 'BOAT', 'HELICOPTER', 'PLANE', 'SERVICE', 'EMERGENCY', 'MILITARY', 'COMMERCIAL', 'RAIL', 'OPEN_WHEEL',
]

/** O que os vehicles.meta e carvariations.meta de uma resource dizem: os veículos dela, o .ytd de cada um, em qual procurar o que falta em outro, e as cores com que eles nascem. */
export const vehicleMetas = new PerFolder((folder) => {
  const found = new Map<number, VehicleModel>()
  const [dicts, parents] = [new Map<number, number>(), new Map<number, number>()]
  const coats = new Map<number, readonly number[]>()
  const files: string[] = []
  walk(folder, (path, name) => {
    if (/variations?[^/\\]*\.meta$/i.test(name)) {
      for (const item of readFileSync(path, 'latin1').split(/<modelName>/i).slice(1)) {
        const [model, indices] = [/^\s*([^<\s]+)/.exec(item)?.[1], /<indices[^>]*>([\d\s]+)</i.exec(item)?.[1]]
        if (model !== undefined && indices !== undefined) coats.set(joaat(model), indices.trim().split(/\s+/).map(Number))
      }
      return
    }
    if (/handling[^/\\]*\.meta$/i.test(name)) return void files.push(path)
    if (!/vehicles?[^/\\]*\.meta$/i.test(name)) return
    const text = readFileSync(path, 'latin1')
    for (const [, item] of text.matchAll(/<Item>((?:(?!<\/?Item>)[^])*<parent>(?:(?!<\/?Item>)[^])*)<\/Item>/gi)) {
      const [parent, child] = ['parent', 'child'].map((key) => new RegExp(`<${key}>\\s*([^<\\s]+)`, 'i').exec(item!)?.[1])
      if (parent !== undefined && child !== undefined) parents.set(joaat(child), joaat(parent))
    }
    // Cada veículo começa no modelName dele e vai até o do próximo.
    for (const item of text.split(/<modelName>/i).slice(1)) {
      const tag = (key: string) => new RegExp(`<${key}>\\s*([^<\\s]+)`, 'i').exec(item)?.[1]
      const model = /^\s*([^<\s]+)/.exec(item)?.[1]?.toLowerCase()
      const dict = tag('txdName')
      if (model !== undefined && dict !== undefined) dicts.set(joaat(model), joaat(dict))
      if (model === undefined || VEHICLES.has(hashString(model)) || found.has(hashString(model))) continue
      const kind = (tag('type')?.replace(/^VEHICLE_TYPE_/i, '').toUpperCase() ?? 'CAR') as VehicleKind
      const type = CLASSES.indexOf(tag('vehicleClass')?.replace(/^VC_/i, '').toUpperCase() ?? '')
      const label = tag('gameName') ?? model
      const two = kind === 'BIKE' || kind === 'QUADBIKE'
      found.set(hashString(model), {
        name: model, box: undefined, kind, type: Math.max(0, type), seats: two ? 2 : kind === 'BICYCLE' ? 1 : 4,
        // Sem handling.meta, a de um esportivo do jogo serve de medida.
        speed: 50, acceleration: 0.3, braking: 0.9, traction: 2.2, handling: (tag('handlingId') ?? model).toLowerCase(), label, title: '',
      })
    }
  })
  let read: ReadonlyMap<string, Handling> | undefined
  const handlings = () => (read ??= merged(files.map((path) => readHandlings(textOf(path)))))
  return { models: found, dicts, parents, coats, handlings }
})

/** Os veículos que o jogo tem a mais passam a ser os das resources destas pastas. */
export function learnVehicles(folders: readonly string[]): Dictionaries {
  const found = vehicleMetas.of(folders)
  added = merged(found.map(({ models }) => models))
  born = merged(found.map(({ coats }) => coats))
  let all: ReadonlyMap<string, Handling> | undefined
  handlings = () => (all ??= merged(found.map(({ handlings }) => handlings())))
  handlingStamp++
  return { of: merged(found.map(({ dicts }) => dicts)), parents: merged(found.map(({ parents }) => parents)) }
}

/** O texto de um arquivo, ou nenhum se ele sumiu. */
const textOf = (path: string) => {
  try {
    return readFileSync(path, 'latin1')
  } catch {
    return ''
  }
}

/** Onde ficam as rodas de um veículo e quanto ele tem de altura acima delas. */
export function axlesOf(model: number) {
  const [x0, y0, z0, x1, y1, z1] = vehicleBox(model) ?? ([-1, -2.3, -0.6, 1, 2.3, 0.9] as const)
  const [w, l] = [x1 - x0, y1 - y0]
  const base = vehicleBase(model) ?? z0
  return { front: y0 + l * 0.8, rear: y0 + l * 0.2, side: w * 0.42, ...props.axlesOf(model), base, tall: z1 - base }
}

/** O handling de um veículo: o do handling.meta de uma resource ou, sem ele, o que se sabe do jogo; `own` diz se é o primeiro. */
export function handlingOf(model: number): { fields: Handling; own: boolean } {
  const known = vehicleModel(model)
  const own = known && handlings().get(known.handling)
  const { side, tall } = axlesOf(model)
  const rest = { kind: 'CAR' as const, type: 1, speed: -1, acceleration: -1, braking: -1, traction: -1, ...known, heavy: tall * HEAVY, side }
  return { fields: completed(own, rest), own: own !== undefined }
}

/** O que os scripts leem de um modelo: com handling.meta, o que ele dá. */
export function specOf(model: number): { speed: number; acceleration: number; braking: number; traction: number } | undefined {
  const known = vehicleModel(model)
  if (known === undefined || handlings().get(known.handling) === undefined) return known
  const { fields } = handlingOf(model)
  const get = (name: string) => fields.get(name) as number
  return { speed: topSpeedOf(fields), acceleration: get('fInitialDriveForce'), braking: get('fBrakeForce'), traction: get('fTractionCurveMax') }
}

/** Passa pelos arquivos de uma pasta, menos os modelos e as dependências do JavaScript. */
export function walk(folder: string, visit: (path: string, name: string) => void): void {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const path = join(folder, entry.name)
    if (!entry.isDirectory()) {
      try {
        visit(path, entry.name)
      } catch {
        // Arquivo que sumiu no meio: fica de fora.
      }
    } else if (entry.name !== 'node_modules' && entry.name !== 'stream' && entry.name !== '.git') walk(path, visit)
  }
}

/** Só texto entre aspas ou crases com cara de nome de modelo. */
const NAME = /(["'`])([a-z][\w-]{2,47})\1/gi

/** Tudo o que tem cara de nome de modelo nos scripts de uma resource. */
export const scriptWords = new PerFolder((folder) => {
  const words = new Set<string>()
  walk(folder, (path, name) => {
    if (!name.endsWith('.lua')) return
    for (const [, , word] of readFileSync(path, 'latin1').matchAll(NAME)) words.add(word!.toLowerCase())
  })
  return new Map([...words].map((word) => [hashString(word), word]))
})

/**
 * Nome dos modelos que os scripts citam. O jogo só guarda o hash; quem cria o objeto tem o nome no código,
 * então a primeira pergunta lê os .lua das resources.
 */
export class ModelNames {
  readonly #folders: readonly string[]
  #names: Map<number, string> | undefined

  constructor(folders: readonly string[]) {
    this.#folders = folders
  }

  of(model: number): string | undefined {
    const hash = model >>> 0
    return vehicleModel(hash)?.name ?? (this.#names ??= this.#read()).get(hash)
  }

  #read(): Map<number, string> {
    return merged(scriptWords.of(this.#folders))
  }
}
