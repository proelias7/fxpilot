import { readFileSync } from 'node:fs'
import { parentPort, Worker, workerData } from 'node:worker_threads'
import { deflateRawSync } from 'node:zlib'

import type { SqliteClient } from '../engine/src/core/db/client.ts'
import type { ViewSchema } from '../engine/src/core/db/compile.ts'
import type { TableSchema } from '../engine/src/core/db/schema.ts'
import { sqliteDatabase } from '../engine/src/core/engine/index.ts'
import { localTimeZone } from '../engine/src/core/scripting/time.ts'
import { type AssetOrder, checkAssets } from './assets.ts'
import { readable } from './database.ts'
import { clipOf, lengthsOf } from './geometry/clips.ts'
import { indexMap, type PlanOrder, readCells, slice, type Source } from './geometry/map.ts'
import { attempt, open, type PaintOrder, readPaint, readShape, readWorn, type ShapeOrder, type WornOrder } from './shapes.ts'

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
  assets: (order: AssetOrder) => checkAssets(order),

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

/** Para uma tela: comprimido aqui, passa pela thread principal e pela conexão com o navegador na metade do tempo. */
const packed = (bytes: Uint8Array | undefined) => bytes && deflateRawSync(bytes, { level: 1 })

/** O que o jogo e as telas pedem a toda hora aos arquivos dos mapas e dos objetos. */
const READS = {
  shape: (order: ShapeOrder) => packed(readShape(order)),
  worn: (order: WornOrder) => packed(readWorn(order)),
  paint: (order: PaintOrder) => packed(readPaint(order)),
  cells: (source: Source) => readCells(source),
  /** Quanto dura cada clipe de um .ycd, e os movimentos de um deles. */
  lengths: (file: string) => attempt(() => lengthsOf(open(file))),
  clip: ({ file, name, bones }: { file: string; name: string; bones: readonly number[] }) => attempt(() => clipOf(open(file), name, new Set(bones))),
  /** A planta já em JSON, como vai para a tela, com o lugar dela. */
  plan: (order: PlanOrder) => packed(Buffer.from(JSON.stringify({ at: order.at, ...slice(order) }))),
}

type Reads = typeof READS

interface Asked {
  readonly read: keyof Reads
  readonly input: unknown
  readonly resolve: (value: never) => void
  readonly reject: (error: Error) => void
}

/** Quantas leituras vão de uma vez para a thread: as outras esperam aqui, onde uma urgente ainda passa na frente. */
const AHEAD = 2
/** Sem nada para ler por este tempo, em ms, a thread sai e devolve a memória. */
const IDLE = 20_000

/** Uma thread que fica à espera do que ler do disco: descomprimir um modelo na principal pararia todos os players. */
export class Reader {
  #worker: Worker | undefined
  #idle: NodeJS.Timeout | undefined
  #waiting: Asked[] = []
  /** Na ordem em que foram: as respostas vêm na mesma. */
  #sent: Asked[] = []

  /** `urgent` passa na frente: a colisão de quem está andando não pode esperar pelas texturas. */
  read<K extends keyof Reads>(read: K, input: Parameters<Reads[K]>[0], urgent = false): Promise<ReturnType<Reads[K]>> {
    return new Promise((resolve, reject) => {
      this.#waiting[urgent ? 'unshift' : 'push']({ read, input, resolve, reject })
      this.#feed()
    })
  }

  #feed(): void {
    clearTimeout(this.#idle)
    while (this.#waiting.length > 0 && this.#sent.length < AHEAD) {
      const next = this.#waiting.shift()!
      this.#sent.push(next)
      this.#thread().postMessage([next.read, next.input])
    }
    if (this.#sent.length === 0) this.#idle = setTimeout(() => this.#close(), IDLE).unref()
  }

  #thread(): Worker {
    if (this.#worker !== undefined) return this.#worker
    const worker = new Worker(new URL(import.meta.url), { workerData: { job: 'reads' } })
    this.#worker = worker
    worker.unref()
    worker.on('message', (value: unknown) => {
      this.#sent.shift()!.resolve(value as never)
      this.#feed()
    })
    const lost = (error: Error) => {
      if (this.#worker !== worker) return
      this.#worker = undefined
      for (const { reject } of this.#sent.splice(0)) reject(error)
      this.#feed()
    }
    worker.once('error', lost)
    worker.once('exit', (code) => lost(new Error(`a thread de leitura saiu com código ${code}`)))
    return worker
  }

  #close(): void {
    const worker = this.#worker
    this.#worker = undefined
    void worker?.terminate()
  }
}

export const reader = new Reader()

/** O lado da thread. */
export async function work(): Promise<void> {
  const { job, input } = workerData as { job: keyof Jobs | 'reads'; input: never }
  if (job !== 'reads') return parentPort!.postMessage(await JOBS[job](input))
  parentPort!.on('message', ([read, input]: [keyof Reads, never]) => {
    const value = READS[read](input)
    // A memória passa para lá, em vez de ser copiada; a mesma vista não pode ir duas vezes.
    const views = value instanceof Uint8Array ? [value] : value !== undefined && 'triangles' in value ? [value.triangles, value.starts, value.items] : []
    parentPort!.postMessage(value, [...new Set(views.map(({ buffer }) => buffer as ArrayBuffer))].filter(({ byteLength }) => byteLength > 8192))
  })
  await new Promise(() => {})
}
