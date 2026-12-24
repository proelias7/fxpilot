import { readFileSync } from 'node:fs'
import { parentPort, Worker, workerData } from 'node:worker_threads'

import type { SqliteClient } from '../engine/src/core/db/client.ts'
import type { ViewSchema } from '../engine/src/core/db/compile.ts'
import type { TableSchema } from '../engine/src/core/db/schema.ts'
import { sqliteDatabase } from '../engine/src/core/engine/index.ts'
import { localTimeZone } from '../engine/src/core/scripting/time.ts'
import { readable } from './database.ts'
import { indexMap } from './geometry/map.ts'

/** Um banco inteiro, como passa de uma thread à outra. */
export interface Image {
  readonly bytes: Uint8Array
  readonly tables: readonly TableSchema[]
  readonly views: readonly ViewSchema[]
}

/** O que build.mjs acrescenta ao cliente do banco do motor. */
export interface Portable {
  image(): Image
  /** Troca o banco, ainda vazio, pelo da imagem. */
  adopt(image: Image): void
}

/** O que não precisa do motor: feito noutra thread, enquanto os scripts ocupam a principal. */
const JOBS = {
  map: ({ resources, root }: { resources: readonly { name: string; path: string }[]; root: string }) => indexMap(resources, root),

  /** O dump do banco já importado, com os comandos que não entraram. */
  async database({ sqlite, path }: { sqlite: WebAssembly.Module; path: string }): Promise<Image & { errors: string[] }> {
    const client = await sqliteDatabase(sqlite)({ connectionString: '', zone: localTimeZone(), clock: Date.now })
    const errors = client.seed([{ path: 'seed', sql: readable(readFileSync(path, 'utf8')) }])
    return { ...(client as SqliteClient & Portable).image(), errors }
  },
}

type Jobs = typeof JOBS

export function aside<K extends keyof Jobs>(job: K, input: Parameters<Jobs[K]>[0]): Promise<Awaited<ReturnType<Jobs[K]>>> {
  return new Promise((resolve, reject) => {
    // O pacote é um arquivo só: a thread abre o mesmo (main.ts).
    const worker = new Worker(new URL(import.meta.url), { workerData: { job, input } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) => reject(new Error(`a thread de ${job} saiu com código ${code}`)))
  })
}

/** O lado da thread. */
export async function work(): Promise<void> {
  const { job, input } = workerData as { job: keyof Jobs; input: never }
  parentPort!.postMessage(await JOBS[job](input))
}
