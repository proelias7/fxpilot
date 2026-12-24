import { readFileSync } from 'node:fs'

import type { PedAppearance } from '../engine/src/core/engine/world/appearance.ts'
import { joaat } from './geometry/meta.ts'
import { Rsc } from './geometry/rsc.ts'
import { attempt, type PaintOrder, timeOf, type WornOrder } from './shapes.ts'

/** Os componentes de um ped, na ordem do número por que os scripts os chamam. */
export const SLOTS = ['head', 'berd', 'hair', 'uppr', 'lowr', 'hand', 'feet', 'teef', 'accs', 'task', 'decl', 'jbib'] as const

/** Uma peça: o arquivo do modelo e, de cada textura, na ordem das letras, o .ytd dela. */
interface Piece {
  model: string | undefined
  readonly textures: Map<number, string>
}
/** As peças de um pacote, por componente e pelo número delas nele. */
type Pack = Map<number, Map<number, Piece>>

/** O que a pasta stream de uma resource traz de roupa, em minúsculas: os pacotes, pelo começo do nome dos arquivos, e os .ymt, que dizem quais deles acrescentam peças. */
export interface Rack {
  readonly packs: Map<string, Pack>
  readonly added: Set<string>
}
export const emptyRack = (): Rack => ({ packs: new Map(), added: new Set() })

const FILE = new RegExp(`^(.+)\\^(${SLOTS.join('|')})_(?:(\\d{3})_[a-z]|diff_(\\d{3})_([a-z])_[a-z]+)$`)

/** Guarda um arquivo no cabide, se ele é de roupa. */
export function hang({ packs, added }: Rack, file: string, name: string, extension: string): void {
  const lower = name.toLowerCase()
  if (extension === 'ymt') return void added.add(lower)
  const match = FILE.exec(lower)
  if (match === null || (extension === 'ydd') === (match[3] === undefined) || !['ydd', 'ytd'].includes(extension)) return
  const [, pack, slot, model, painted, letter] = match as unknown as [string, string, (typeof SLOTS)[number], string | undefined, string | undefined, string | undefined]
  const slots = packs.get(pack) ?? packs.set(pack, new Map()).get(pack)!
  const pieces = slots.get(SLOTS.indexOf(slot)) ?? slots.set(SLOTS.indexOf(slot), new Map()).get(SLOTS.indexOf(slot))!
  const number = Number(model ?? painted)
  const piece = pieces.get(number) ?? pieces.set(number, { model: undefined, textures: new Map() }).get(number)!
  // De dois com o mesmo nome, ou da mesma pele em outra cor, vale o primeiro.
  if (model !== undefined) piece.model ??= file
  else {
    const at = letter!.charCodeAt(0) - 97
    if (!piece.textures.has(at)) piece.textures.set(at, file)
  }
}

const FREEMODE = new Map(['mp_m_freemode_01', 'mp_f_freemode_01'].map((name) => [joaat(name), name]))
/**
 * Quantas peças de cada componente o jogo base tem, do masculino e do feminino: as dos pacotes são numeradas depois delas. De
 * cada build, só as que os rótulos do jogo dizem (https://github.com/root-cause/v-clothingnames, onde a atualização seguinte começa).
 */
const BASE: Readonly<Record<number, Readonly<Record<string, Readonly<Record<number, number>>>>>> = {
  2944: { mp_m_freemode_01: { 4: 180, 6: 137, 11: 504 }, mp_f_freemode_01: { 4: 194, 6: 144, 11: 544 } },
  3095: { mp_m_freemode_01: { 4: 196, 6: 147, 7: 178, 11: 533 }, mp_f_freemode_01: { 4: 210, 6: 156, 7: 148, 11: 575 } },
  3258: { mp_m_freemode_01: { 4: 205, 7: 192, 11: 553 }, mp_f_freemode_01: { 4: 220, 7: 162, 11: 598 } },
  3407: { mp_m_freemode_01: { 4: 219, 11: 584 }, mp_f_freemode_01: { 4: 232, 11: 628 } },
  3570: { mp_m_freemode_01: { 4: 225, 11: 598 }, mp_f_freemode_01: { 4: 238, 11: 642 } },
}

const three = (number: number) => String(number).padStart(3, '0')
const lastOf = (numbers: Iterable<number>) => Math.max(-1, ...numbers) + 1

/** Onde está uma peça que um ped veste. */
type Found = { readonly piece: Piece; readonly id: string; readonly name: string }

/** O arquivo `name` de uma extensão, entre os das resources iniciadas. */
export type FileOf = (extension: 'ydd' | 'ytd' | 'yft', name: number) => string | undefined

/**
 * As roupas que as resources iniciadas trazem, e qual delas é cada número que um script põe num ped. Dos peds do jogo só se
 * conhecem as dos pacotes: as peças do jogo base não estão nas resources, e no lugar delas fica o boneco.
 */
export class Clothes {
  /** Os pacotes de todas as resources, na ordem em que elas começaram. */
  #racks: readonly Rack[] = []
  /** De cada ped, quais pacotes acrescentam peças a ele, na ordem em que o jogo os numera. */
  readonly #added = new Map<string, readonly Pack[]>()
  /** Os nomes de peças que um .ydd de ped único traz. */
  readonly #inside = new Map<string, ReadonlySet<number>>()
  readonly #peds = new Map<number, string | undefined>()
  readonly #orders = new Map<string, WornOrder>()
  /** O nome que cada peça, com a textura dela, tem para a tela. */
  readonly #keys = new Map<string, string>()
  #fileOf: FileOf = () => undefined
  build = 0

  learn(racks: readonly Rack[], fileOf: FileOf): void {
    this.#racks = racks
    this.#fileOf = fileOf
    for (const kept of [this.#added, this.#inside, this.#peds, this.#orders, this.#keys]) kept.clear()
  }

  /** Se é o ped que os players vestem peça por peça: os outros vêm inteiros nos arquivos deles. */
  isFreemode(model: number): boolean {
    return FREEMODE.has(model >>> 0)
  }

  /** O que um ped veste, por componente, para a tela pedir (`order`): só o que as resources trazem. */
  wornBy(model: number, { components }: PedAppearance): { slot: number; shape: string }[] {
    const ped = this.#pedOf(model)
    if (ped === undefined) return []
    const worn: { slot: number; shape: string }[] = []
    for (let slot = 0; slot < SLOTS.length; slot++) {
      const [drawable, texture] = components.get(slot) ?? [0, 0]
      const shape = this.#shapeOf(ped, model >>> 0, slot, drawable, texture)
      if (shape !== undefined) worn.push({ slot, shape })
    }
    return worn
  }

  /** Quantas peças um componente do ped tem, com as do jogo base; undefined se não dá para saber. */
  drawablesOf(model: number, slot: number): number | undefined {
    const ped = this.#pedOf(model)
    const base = ped === undefined ? undefined : this.#baseOf(ped, slot)
    return base === undefined ? undefined : base + this.#addedTo(ped!).reduce((sum, pack) => sum + lastOf(pack.get(slot)?.keys() ?? []), 0)
  }

  /** Quantas texturas uma peça de uma resource tem; undefined se ela não é de nenhuma. */
  texturesOf(model: number, slot: number, drawable: number): number | undefined {
    const ped = this.#pedOf(model)
    const textures = ped === undefined ? undefined : this.#find(ped, slot, drawable)?.piece.textures
    return textures === undefined ? undefined : lastOf(textures.keys())
  }

  /** O que ler para uma peça, pelo nome que `wornBy` deu a ela. */
  order(shape: string): WornOrder | undefined {
    return this.#orders.get(shape)
  }

  /** O que ler para uma textura dela, pelo nome que a forma lhe dá. */
  paintOrder(key: string): PaintOrder | undefined {
    const at = key.lastIndexOf('/')
    const order = this.#orders.get(key.slice(0, at))
    if (order === undefined) return undefined
    const texture = key.slice(at + 1)
    return order.ytd === undefined ? { name: order.name, files: [['ydd', order.file]], texture } : { dicts: [order.ytd], sharp: false, texture }
  }

  /** O nome de um ped que uma resource veste, ou undefined. */
  #pedOf(model: number): string | undefined {
    const name = model >>> 0
    if (!this.#peds.has(name)) this.#peds.set(name, this.#named(name))
    return this.#peds.get(name)
  }

  #named(name: number): string | undefined {
    const freemode = FREEMODE.get(name)
    if (freemode !== undefined) return freemode
    for (const { packs } of this.#racks) for (const pack of packs.keys()) if (joaat(pack) === name) return pack
    // Um ped único tem todas as peças num arquivo só.
    return this.#fileOf('ydd', name) !== undefined && this.#fileOf('yft', name) !== undefined ? '' : undefined
  }

  /** Um ped de uma resource não tem peças do jogo base. */
  #baseOf(ped: string, slot: number): number | undefined {
    if (!ped.startsWith('mp_')) return lastOf(this.#racks.flatMap(({ packs }) => [...(packs.get(ped)?.get(slot)?.keys() ?? [])]))
    return BASE[this.build]?.[ped]?.[slot]
  }

  /** Um pacote sem .ymt só troca peças que o jogo já tem. */
  #addedTo(ped: string): readonly Pack[] {
    let packs = this.#added.get(ped)
    if (packs === undefined) {
      packs = ped.startsWith('mp_') ? this.#racks.flatMap((rack) => [...rack.packs].filter(([name]) => name.startsWith(`${ped}_`) && rack.added.has(name)).map(([, pack]) => pack)) : []
      this.#added.set(ped, packs)
    }
    return packs
  }

  #find(ped: string, slot: number, drawable: number): Found | undefined {
    const name = `${SLOTS[slot]}_${three(drawable)}`
    // As do próprio ped, ou as que uma resource pôs no lugar das primeiras do jogo.
    for (const { packs } of this.#racks) {
      const piece = packs.get(ped)?.get(slot)?.get(drawable)
      if (piece?.model !== undefined) return { piece, id: `${ped}^${name}`, name }
    }
    const base = this.#baseOf(ped, slot)
    if (base === undefined || drawable < base) return undefined
    let number = drawable - base
    for (const [i, pack] of this.#addedTo(ped).entries()) {
      const size = lastOf(pack.get(slot)?.keys() ?? [])
      if (number < size) {
        const piece = pack.get(slot)!.get(number)
        return piece?.model === undefined ? undefined : { piece, id: `${ped}+${i}^${SLOTS[slot]}_${three(number)}`, name }
      }
      number -= size
    }
    return undefined
  }

  #shapeOf(ped: string, model: number, slot: number, drawable: number, texture: number): string | undefined {
    if (ped === '') return this.#single(model, slot, drawable, texture)
    const found = this.#find(ped, slot, drawable)
    if (found === undefined) return undefined
    const { piece, id } = found
    const ytd = piece.textures.get(texture) ?? piece.textures.get(0)
    return this.#kept(id, texture, { file: piece.model!, name: 0, slot, ytd, texture: undefined, skeleton: this.#fileOf('yft', model) })
  }

  /** A peça de um ped que tem todas no mesmo arquivo. */
  #single(model: number, slot: number, drawable: number, texture: number): string | undefined {
    const file = this.#fileOf('ydd', model)!
    let inside = this.#inside.get(file)
    if (inside === undefined) this.#inside.set(file, (inside = attempt(() => namesIn(new Rsc(readFileSync(file)))) ?? new Set()))
    const piece = `${SLOTS[slot]}_${three(drawable)}`
    const name = ['u', 'r', 'm'].map((kind) => joaat(`${piece}_${kind}`)).find((hash) => inside.has(hash))
    if (name === undefined) return undefined
    return this.#kept(`${model}^${piece}`, texture, {
      file, name, slot, ytd: this.#fileOf('ytd', model), texture: `${SLOTS[slot]}_diff_${three(drawable)}_${String.fromCharCode(97 + texture)}_`, skeleton: this.#fileOf('yft', model),
    })
  }

  #kept(id: string, texture: number, order: Omit<WornOrder, 'key'>): string {
    // A data só é lida na primeira vez: esta conta roda a cada quadro.
    const known = this.#keys.get(`${id}/${texture}`)
    if (known !== undefined) return known
    const stamp = Math.max(timeOf(order.file), order.ytd === undefined ? 0 : timeOf(order.ytd)).toString(36)
    const key = `wear/${id}/${texture}-${stamp}`
    this.#keys.set(`${id}/${texture}`, key)
    this.#orders.set(key, { ...order, key })
    return key
  }
}

/** Os nomes, em hash, dos modelos de um .ydd. */
function namesIn(rsc: Rsc): Set<number> {
  const hashes = rsc.pointer(0x20)
  return new Set(hashes === undefined ? [] : Array.from({ length: rsc.u16(0x28) }, (_, i) => rsc.u32(hashes + i * 4)))
}
