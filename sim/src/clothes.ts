import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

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
  /** As mesmas, por cor de pele: a letra e o tom, como em `a_bla`. */
  readonly skins: Map<string, string>
}
/** As peças de um pacote, por componente e pelo número delas nele. */
type Pack = Map<number, Map<number, Piece>>

/** O que a pasta stream de uma resource traz de roupa, em minúsculas: os pacotes, pelo começo do nome dos arquivos, e os .ymt, que dizem quais deles acrescentam peças. */
export interface Rack {
  readonly packs: Map<string, Pack>
  readonly added: Set<string>
}
export const emptyRack = (): Rack => ({ packs: new Map(), added: new Set() })

const FILE = new RegExp(`^(.+)\\^(${SLOTS.join('|')})_(?:(\\d{3})_[a-z]|diff_(\\d{3})_([a-z])_([a-z]+))$`)

/** Guarda um arquivo no cabide, se ele é de roupa. */
export function hang({ packs, added }: Rack, file: string, name: string, extension: string): void {
  const lower = name.toLowerCase()
  if (extension === 'ymt') return void added.add(lower)
  const match = FILE.exec(lower)
  if (match === null || (extension === 'ydd') === (match[3] === undefined) || !['ydd', 'ytd'].includes(extension)) return
  const [, pack, slot, model, painted, letter, skin] = match as unknown as [string, string, (typeof SLOTS)[number], string | undefined, string | undefined, string | undefined, string | undefined]
  const slots = packs.get(pack) ?? packs.set(pack, new Map()).get(pack)!
  const pieces = slots.get(SLOTS.indexOf(slot)) ?? slots.set(SLOTS.indexOf(slot), new Map()).get(SLOTS.indexOf(slot))!
  const number = Number(model ?? painted)
  const piece = pieces.get(number) ?? pieces.set(number, { model: undefined, textures: new Map(), skins: new Map() }).get(number)!
  // De dois com o mesmo nome, ou da mesma pele em outra cor, vale o primeiro.
  if (model !== undefined) piece.model ??= file
  else {
    const at = letter!.charCodeAt(0) - 97
    if (!piece.textures.has(at)) piece.textures.set(at, file)
    if (!piece.skins.has(`${letter}_${skin}`)) piece.skins.set(`${letter}_${skin}`, file)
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

/** Os corpos do jogo que o usuário exportou para uma pasta do PC dele: as peças de cada um e o esqueleto. */
export interface Bodies {
  readonly rack: Rack
  readonly skeletons: ReadonlyMap<number, string>
}

/**
 * Lê a pasta dos corpos. Vale o jeito de o jogo os guardar, um `mp_m_freemode_01.yft` e uma pasta `mp_m_freemode_01` com
 * `head_000_r.ydd`, e o das resources, `mp_m_freemode_01^head_000_r.ydd`, em qualquer pasta dentro dela.
 */
export function bodiesIn(folder: string | undefined): Bodies {
  const rack = emptyRack()
  const skeletons = new Map<number, string>()
  const read = (from: string) => {
    for (const entry of attempt(() => readdirSync(from, { withFileTypes: true })) ?? []) {
      const file = join(from, entry.name)
      if (entry.isDirectory()) {
        read(file)
        continue
      }
      const [, name, extension] = /^(.+)\.(ydd|ytd|yft)$/i.exec(entry.name) ?? []
      if (name === undefined) continue
      if (extension!.toLowerCase() === 'yft') skeletons.set(joaat(name), file)
      else hang(rack, file, name.includes('^') ? name : `${basename(from)}^${name}`, extension!.toLowerCase())
    }
  }
  if (folder !== undefined) read(folder)
  // Só os dois corpos: o que mais houver na pasta não é de nenhuma resource iniciada.
  for (const pack of rack.packs.keys()) if (!FREEMODE.has(joaat(pack))) rack.packs.delete(pack)
  return { rack, skeletons }
}

/** A cabeça de quem tem duas ou mais misturadas: a que pesa mais dá a forma, e a que pesa mais na pele, a cor. */
function headOf({ headBlend }: PedAppearance): { shape: number; skin: number } | undefined {
  if (headBlend === undefined || headBlend.every((value) => value === 0)) return undefined
  const [shapeFirst, shapeSecond, , skinFirst, skinSecond, , shapeMix, skinMix] = headBlend
  return { shape: shapeMix > 0.5 ? shapeSecond : shapeFirst, skin: skinMix > 0.5 ? skinSecond : skinFirst }
}

const three = (number: number) => String(number).padStart(3, '0')
const lastOf = (numbers: Iterable<number>) => Math.max(-1, ...numbers) + 1

/**
 * As peças mais simples dos dois corpos do jogo. Tomam o lugar da roupa que está em cena e não em arquivo, como a das atualizações do
 * jogo: a tela as pinta de uma cor só, para ninguém as tomar pela roupa. Os braços são os de quem está de camiseta.
 */
const [ARMS, SHIRT, TOP] = [3, 8, 11]
const PLAIN: Readonly<Record<number, number>> = { [ARMS]: 0, 4: 0, 6: 1, [TOP]: 0 }

/** Um número de peça que nenhum ped tem. */
const NOWHERE = -1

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
  /** Os corpos do jogo, que valem sem nenhuma resource. */
  #bodies = bodiesIn(undefined)
  build = 0

  learn(racks: readonly Rack[], fileOf: FileOf): void {
    this.#racks = racks
    this.#fileOf = fileOf
    for (const kept of [this.#added, this.#inside, this.#peds, this.#orders, this.#keys]) kept.clear()
  }

  /** Passa a valer o que há na pasta dos corpos do jogo. */
  learnBodies(folder: string | undefined): void {
    this.#bodies = bodiesIn(folder)
    for (const kept of [this.#orders, this.#keys]) kept.clear()
  }

  /** Se é o ped que os players vestem peça por peça: os outros vêm inteiros nos arquivos deles. */
  isFreemode(model: number): boolean {
    return FREEMODE.has(model >>> 0)
  }

  /** Se há como mostrar o próprio ped: um dos dois que os players vestem ou um que uma resource traz. */
  has(model: number): boolean {
    return this.#pedOf(model) !== undefined
  }

  /** O corpo do jogo que a pasta trouxer, com as roupas simples: o de quem não tem o modelo em arquivo, como o Michael de antes de um script escolher o player. */
  lent(): { slot: number; shape: string; plain?: true }[] {
    const nobody = { components: new Map(Object.keys(PLAIN).map((slot) => [Number(slot), [NOWHERE, 0, 0]])), headBlend: undefined } as unknown as PedAppearance
    for (const model of FREEMODE.keys()) {
      const worn = this.wornBy(model, nobody)
      if (worn.some(({ slot }) => slot === 0)) return worn
    }
    return []
  }

  /** O que um ped veste, por componente, para a tela pedir (`order`): o que as resources e a pasta dos corpos trazem. `plain` é a forma de outra peça (PLAIN). */
  wornBy(model: number, appearance: PedAppearance): { slot: number; shape: string; plain?: true }[] {
    const ped = this.#pedOf(model)
    if (ped === undefined) return []
    const worn: { slot: number; shape: string; plain?: true }[] = []
    const head = ped.startsWith('mp_') ? headOf(appearance) : undefined
    // O tom do corpo é o da cabeça de onde vem a cor da pele.
    const skin = ped.startsWith('mp_') ? this.#find(ped, 0, head?.skin ?? appearance.components.get(0)?.[0] ?? 0)?.piece : undefined
    const wearing = (slot: number) => appearance.components.get(slot) ?? [0, 0]
    const plainOf = (slot: number) => (FREEMODE.has(model >>> 0) && PLAIN[slot] !== undefined ? this.#shapeOf(ped, model >>> 0, slot, PLAIN[slot], 0, skin) : undefined)
    // A camiseta só combina com os braços dela, e tapa o que está por baixo.
    const tee = this.#find(ped, TOP, wearing(TOP)[0]) === undefined && plainOf(TOP) !== undefined
    for (let slot = 0; slot < SLOTS.length; slot++) {
      if (tee && slot === SHIRT) continue
      const [drawable, texture] = tee && slot === ARMS ? [PLAIN[ARMS]!, 0] : wearing(slot)
      const shape =
        slot === 0 && head !== undefined
          ? this.#shapeOf(ped, model >>> 0, 0, head.shape, 0, skin)
          : this.#shapeOf(ped, model >>> 0, slot, drawable, texture, skin)
      const plain = shape === undefined ? plainOf(slot) : undefined
      if (shape !== undefined) worn.push({ slot, shape })
      // Os braços são de pele, e não de roupa.
      else if (plain !== undefined) worn.push(slot === ARMS ? { slot, shape: plain } : { slot, shape: plain, plain: true })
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

  /**
   * De uma peça de um pacote de arquivos (`pack` é o começo do nome deles, no cabide `rack`), o ped que a veste e o número que os
   * scripts usam. Sem `drawable`, o pacote não acrescenta nada (falta o .ymt) ou não se sabe quantas o jogo base tem.
   */
  numberOf(rack: Rack, pack: string, slot: number, local: number): { ped: string; drawable: number | undefined; base: boolean } {
    const ped = [...FREEMODE.values()].find((name) => pack.startsWith(`${name}_`))
    if (ped === undefined) return { ped: pack, drawable: local, base: true }
    const base = this.#baseOf(ped, slot)
    const packs = this.#addedTo(ped)
    const at = packs.indexOf(rack.packs.get(pack)!)
    const before = () => packs.slice(0, at).reduce((sum, some) => sum + lastOf(some.get(slot)?.keys() ?? []), 0)
    return { ped, drawable: base === undefined || at === -1 ? undefined : base + before() + local, base: base !== undefined }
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
    const own = this.#bodies.rack.packs.get(ped)?.get(slot)?.get(drawable)
    if (own?.model !== undefined) return { piece: own, id: `${ped}^${name}`, name }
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

  #shapeOf(ped: string, model: number, slot: number, drawable: number, texture: number, face?: Piece): string | undefined {
    if (ped === '') return this.#single(model, slot, drawable, texture)
    const found = this.#find(ped, slot, drawable)
    if (found === undefined) return undefined
    const { piece, id } = found
    const tone = [...(face?.skins.keys() ?? [])][0]?.slice(2)
    // A cabeça vem com a pele escolhida, que pode ser a de outra.
    const painted = slot === 0 && face !== undefined ? face : piece
    const toned = painted.skins.get(`${String.fromCharCode(97 + texture)}_${tone}`)
    const ytd = toned ?? painted.textures.get(texture) ?? painted.textures.get(0)
    // O jogo só tem o corpo na pele clara, e o tinge com a da cabeça. As peças que mostram pele acabam em _r.
    const skin = slot !== 0 && (toned === undefined || tone === 'whi') && /_r\.ydd$/i.test(piece.model!) ? face?.textures.get(0) : undefined
    const skeleton = this.#fileOf('yft', model) ?? this.#bodies.skeletons.get(model)
    const painting = [ytd, skin].flatMap((file) => (file === undefined ? [] : `:${basename(file)}`)).join('')
    return this.#kept(id + painting, texture, { file: piece.model!, name: 0, slot, ytd, skin, texture: undefined, skeleton })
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
      file, name, slot, ytd: this.#fileOf('ytd', model), texture: `${SLOTS[slot]}_diff_${three(drawable)}_${String.fromCharCode(97 + texture)}_`, skin: undefined, skeleton: this.#fileOf('yft', model),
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
