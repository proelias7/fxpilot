import { readFileSync } from 'node:fs'

import { reader } from './aside.ts'
import { type Clip, lengthsOf } from './geometry/clips.ts'
import { joaat } from './geometry/meta.ts'
import { Rsc } from './geometry/rsc.ts'
import { props } from './props.ts'
import { attempt } from './shapes.ts'
import { TRACKED } from './skeleton.ts'

/** Quanto os clipes guardados ocupam, em bytes: passou disso, saem os que ninguém toca há mais tempo. */
const ROOM = 16 << 20
/** Mesmo cabendo, um que ninguém toca há `UNUSED` ms sai; a cada `SORTING` se procura, só enquanto há clipe guardado. */
const [UNUSED, SORTING] = [60_000, 10_000]

const sizeOf = (clip: Clip | undefined): number => clip?.layers.reduce((sum, { tracks }) => sum + tracks.reduce((all, { values }) => all + values.byteLength, 0), 0) ?? 0

/**
 * As animações que as resources trazem (.ycd). De cada dict que um script pede só fica quanto dura cada clipe; os
 * movimentos de um são lidos quando alguém o toca, noutra thread, e valem para todos os players.
 */
class Clips {
  /** Quanto dura cada clipe dos dicts já lidos, em segundos; undefined se o arquivo não dá para ler. */
  readonly #lengths = new Map<string | number, ReadonlyMap<number, number> | undefined>()
  readonly #asked = new Set<string | number>()
  /** Os tocados por último ficam no fim. Um que ainda está sendo lido, ou que não existe, é undefined. */
  readonly #clips = new Map<string, { clip: Clip | undefined; used: number }>()
  #room = 0
  #sorting: NodeJS.Timeout | undefined
  /** Muda quando os arquivos mudam: o que ainda estava sendo lido não vale mais. */
  #turn = 0

  /** Os arquivos ou as resources mudaram. */
  forget(): void {
    this.#turn++
    this.#lengths.clear()
    this.#asked.clear()
    this.#clips.clear()
    this.#room = 0
  }

  /** Um script pediu o dict: ele é aberto sem parar o jogo. */
  request(dict: string | number): void {
    const file = props.clipsOf(dict)
    if (file === undefined || this.#lengths.has(dict) || this.#asked.has(dict)) return
    const turn = this.#turn
    this.#asked.add(dict)
    const done = (lengths: ReadonlyMap<number, number> | undefined) => {
      if (turn !== this.#turn) return
      this.#asked.delete(dict)
      this.#lengths.set(dict, lengths)
    }
    reader.read('lengths', file).then(done, () => done(undefined))
  }

  /** Se um dict já pedido abriu. O do jogo base, que ninguém lê, abre na hora. */
  ready(dict: string | number): boolean {
    return !this.#asked.has(dict)
  }

  /** Quanto dura um clipe, em ms; undefined se ele é do jogo base ou se o arquivo dele não dá para ler. */
  lengthOf(dict: string | number, name: string): number | undefined {
    if (!this.#lengths.has(dict)) {
      const file = props.clipsOf(dict)
      if (file === undefined) return undefined
      // Quem não esperou o dict abrir recebe a resposta certa mesmo assim.
      this.#asked.delete(dict)
      this.#lengths.set(dict, attempt(() => lengthsOf(new Rsc(readFileSync(file)))))
    }
    const seconds = this.#lengths.get(dict)?.get(joaat(name))
    return seconds === undefined || seconds === 0 ? undefined : seconds * 1000
  }

  /** Se um dict traz o clipe, sem parar o jogo para o abrir: enquanto isso, não. */
  has(dict: string | number, name: string): boolean {
    this.request(dict)
    return this.#lengths.get(dict)?.has(joaat(name)) === true
  }

  /** Os movimentos de um clipe; undefined enquanto ele não chega, ou se não dá para ler. */
  of(dict: string | number, name: string): Clip | undefined {
    const file = props.clipsOf(dict)
    if (file === undefined) return undefined
    const key = `${dict}/${name}`
    const kept = this.#clips.get(key)
    if (kept !== undefined) {
      kept.used = performance.now()
      this.#clips.delete(key)
      this.#clips.set(key, kept)
      return kept.clip
    }
    const turn = this.#turn
    this.#clips.set(key, { clip: undefined, used: performance.now() })
    // Na frente dos modelos dos mapas: o ped já está tocando.
    reader.read('clip', { file, name, bones: TRACKED }, true).then(
      (clip) => {
        if (turn === this.#turn) this.#keep(key, clip)
      },
      () => {},
    )
    return undefined
  }

  #keep(key: string, clip: Clip | undefined): void {
    // Um que saiu enquanto era lido pode ter sido pedido de novo.
    this.#room += sizeOf(clip) - sizeOf(this.#clips.get(key)?.clip)
    this.#clips.delete(key)
    this.#clips.set(key, { clip, used: performance.now() })
    this.#drop(() => this.#room > ROOM, key)
    this.#sort()
  }

  /** Solta os clipes, dos tocados há mais tempo aos de agora, até `still` dizer que chega ou até o clipe `last`. */
  #drop(still: (used: number) => boolean, last?: string): void {
    for (const [key, { clip, used }] of this.#clips) {
      if (key === last || !still(used)) return
      this.#clips.delete(key)
      this.#room -= sizeOf(clip)
    }
  }

  #sort(): void {
    this.#sorting ??= setTimeout(() => {
      this.#sorting = undefined
      const since = performance.now() - UNUSED
      this.#drop((used) => used < since)
      if (this.#clips.size > 0) this.#sort()
    }, SORTING).unref()
  }
}

export const clips = new Clips()
