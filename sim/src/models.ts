import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { hashString } from '../engine/src/core/natives/index.ts'
import { merged, PerFolder } from './folders.ts'
import vehicles from './vehicles.json'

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
  /** O texto que GetDisplayNameFromVehicleModel dá, e o que o jogo mostra por ele. */
  readonly label: string
  readonly title: string
}

type Row = [number, number, number, number, number, number, VehicleKind, number, number, number, number, number, string, string]

/** Os veículos do GTA V, com os dados de https://github.com/DurtyFree/gta-v-data-dumps. */
const VEHICLES = new Map<number, VehicleModel>()
for (const [name, row] of Object.entries(vehicles as unknown as Record<string, Row>)) {
  const [x0, y0, z0, x1, y1, z1, kind, type, seats, speed, acceleration, braking, label, title] = row
  VEHICLES.set(hashString(name), { name, box: [x0, y0, z0, x1, y1, z1], kind, type, seats, speed, acceleration, braking, label, title })
}
/** O nome que o jogo mostra por cada texto de veículo. */
const TITLES = new Map([...VEHICLES.values()].map(({ label, title }) => [hashString(label), title]))

/** Os que as resources iniciadas acrescentam. */
let added: ReadonlyMap<number, VehicleModel> = new Map()

export const vehicleModel = (model: number): VehicleModel | undefined => VEHICLES.get(model >>> 0) ?? added.get(model >>> 0)
export const vehicleBox = (model: number): Box | undefined => vehicleModel(model)?.box
export const vehicleModels = (): string[] => [...VEHICLES.values(), ...added.values()].map(({ name }) => name)
export const vehicleTitle = (label: string): string | undefined => TITLES.get(hashString(label)) || undefined

/** As classes na ordem dos números que GetVehicleClass dá. */
const CLASSES = [
  'COMPACT', 'SEDAN', 'SUV', 'COUPE', 'MUSCLE', 'SPORT_CLASSIC', 'SPORT', 'SUPER', 'MOTORCYCLE', 'OFF_ROAD', 'INDUSTRIAL', 'UTILITY',
  'VAN', 'CYCLE', 'BOAT', 'HELICOPTER', 'PLANE', 'SERVICE', 'EMERGENCY', 'MILITARY', 'COMMERCIAL', 'RAIL', 'OPEN_WHEEL',
]

/** Os veículos dos vehicles.meta de uma resource. */
export const vehicleMetas = new PerFolder((folder) => {
  const found = new Map<number, VehicleModel>()
  walk(folder, (path, name) => {
    if (!/vehicles?[^/\\]*\.meta$/i.test(name)) return
    // Cada veículo começa no modelName dele e vai até o do próximo.
    for (const item of readFileSync(path, 'latin1').split(/<modelName>/i).slice(1)) {
      const tag = (key: string) => new RegExp(`<${key}>\\s*([^<\\s]+)`, 'i').exec(item)?.[1]
      const model = /^\s*([^<\s]+)/.exec(item)?.[1]?.toLowerCase()
      if (model === undefined || VEHICLES.has(hashString(model)) || found.has(hashString(model))) continue
      const kind = (tag('type')?.replace(/^VEHICLE_TYPE_/i, '').toUpperCase() ?? 'CAR') as VehicleKind
      const type = CLASSES.indexOf(tag('vehicleClass')?.replace(/^VC_/i, '').toUpperCase() ?? '')
      const label = tag('gameName') ?? model
      const two = kind === 'BIKE' || kind === 'QUADBIKE'
      found.set(hashString(model), {
        name: model, box: undefined, kind, type: Math.max(0, type), seats: two ? 2 : kind === 'BICYCLE' ? 1 : 4,
        // A do handling.meta não é lida: a de um esportivo do jogo serve de medida.
        speed: 50, acceleration: 0.3, braking: 0.9, label, title: '',
      })
    }
  })
  return found
})

/** Os veículos que o jogo tem a mais passam a ser os das resources destas pastas. */
export function learnVehicles(folders: readonly string[]): void {
  added = merged(vehicleMetas.of(folders))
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
