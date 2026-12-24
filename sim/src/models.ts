import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { hashString } from '../engine/src/core/natives/index.ts'
import vehicles from './vehicles.json'

/** Caixa de um modelo a partir da origem dele: mínimos e máximos de x, y e z, em metros. */
export type Box = readonly [number, number, number, number, number, number]

/** Os veículos do GTA V, com as medidas de https://github.com/DurtyFree/gta-v-data-dumps. */
const SIZES = new Map<number, { name: string; box: Box }>()
for (const [name, box] of Object.entries(vehicles)) SIZES.set(hashString(name), { name, box: box as unknown as Box })

export const vehicleBox = (model: number): Box | undefined => SIZES.get(model >>> 0)?.box

/** Só texto entre aspas ou crases com cara de nome de modelo. */
const NAME = /(["'`])([a-z][\w-]{2,47})\1/gi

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
    return SIZES.get(hash)?.name ?? (this.#names ??= this.#read()).get(hash)
  }

  #read(): Map<number, string> {
    const words = new Set<string>()
    const visit = (folder: string) => {
      let entries
      try {
        entries = readdirSync(folder, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const path = join(folder, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && entry.name !== 'stream' && entry.name !== '.git') visit(path)
        } else if (entry.name.endsWith('.lua')) {
          try {
            for (const [, , word] of readFileSync(path, 'latin1').matchAll(NAME)) words.add(word!.toLowerCase())
          } catch {
            // Arquivo que sumiu no meio: só fica sem nome.
          }
        }
      }
    }
    for (const folder of this.#folders) visit(folder)
    return new Map([...words].map((word) => [hashString(word), word]))
  }
}
