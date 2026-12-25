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

/**
 * Os pacotes do jogo na ordem dos números das peças deles: a do `order` do setup2.xml de cada um, que não é a do dlclist.xml. O usuário
 * exporta cada um para uma pasta com o nome dele, porque os arquivos se chamam igual em todos.
 */
const RELEASED = [
  'mpbeach', 'mpchristmas', 'mpvalentines', 'mpbusiness', 'mpbusiness2', 'mphipster', 'mpindependence', 'mppilot', 'mplts', 'mpchristmas2', 'mpheist', 'mpluxe', 'mpluxe2', 'mpreplay',
  'mplowrider', 'mphalloween', 'mpapartment', 'mpxmas_604490', 'mpjanuary2016', 'mpvalentines2', 'mplowrider2', 'mpexecutive', 'mpstunt', 'mpbiker', 'mpimportexport', 'mpspecialraces',
  'mpgunrunning', 'mpairraces', 'mpsmuggler', 'mpchristmas2017', 'mpassault', 'mpbattle', 'mpchristmas2018', 'mpvinewood', 'mpheist3', 'mpsum', 'mpheist4', 'mptuner', 'mpsecurity',
  'mpg9ec', 'mpsum2', 'mpsum2_g9ec', 'mpchristmas3', 'mp2023_01', 'mp2023_02', 'mp2024_01', 'mp2024_02', 'mp2025_01', 'mp2025_02', 'mp2026_01',
]

/** Quantas peças o jogo conta num pacote que traz arquivos a mais, pelo .ymt dele: de todos os pacotes até o mp2023_02, só este. */
const COUNTED: Readonly<Record<string, Readonly<Record<number, number>>>> = { mpg9ec: { 7: 0, 10: 3, 11: 1 } }

/** As peças de um pacote do jogo para um dos dois corpos: uma pasta só delas. São dezenas de milhares de arquivos: guarda-se só quantas há, e os nomes, quando alguém veste uma. */
interface Update {
  readonly folder: string
  readonly name: string
  /** Quantas de cada componente. */
  readonly sizes: readonly number[]
}

/** Os corpos do jogo que o usuário exportou para uma pasta do PC dele: as peças de cada um, o esqueleto e os pacotes, por corpo. */
export interface Bodies {
  readonly rack: Rack
  readonly skeletons: ReadonlyMap<number, string>
  readonly updates: ReadonlyMap<string, readonly Update[]>
  /** As pastas lidas, e quando cada uma mudou. */
  readonly folders: ReadonlyMap<string, number>
}

/** Guarda o que há numa pasta só de peças, na forma `slot_000_u.ydd`, ou com o nome do ped antes. */
function shelve(rack: Rack, folder: string, entries: readonly string[]): void {
  for (const entry of entries) {
    const [, name, extension] = /^(.+)\.(ydd|ytd)$/i.exec(entry) ?? []
    if (name !== undefined) hang(rack, join(folder, entry), name.includes('^') ? name : `${basename(folder)}^${name}`, extension!.toLowerCase())
  }
}

/**
 * Lê a pasta dos corpos. Vale o jeito de o jogo os guardar, um `mp_m_freemode_01.yft` e uma pasta `mp_m_freemode_01` com
 * `head_000_r.ydd`, e o das resources, `mp_m_freemode_01^head_000_r.ydd`, em qualquer pasta dentro dela. As dos pacotes são
 * `mpbeach/mp_m_freemode_01_mp_m_beach`.
 */
export function bodiesIn(folder: string | undefined): Bodies {
  const rack = emptyRack()
  const skeletons = new Map<number, string>()
  const updates = new Map<string, { update: Update; at: number }[]>()
  const folders = new Map<string, number>()
  const read = (from: string, at: number) => {
    folders.set(from, timeOf(from))
    const files: string[] = []
    for (const entry of attempt(() => readdirSync(from, { withFileTypes: true })) ?? []) {
      const release = RELEASED.indexOf(entry.name.toLowerCase().replace(/_(fe)?male(\.rpf)?$/, ''))
      if (entry.isDirectory()) read(join(from, entry.name), release === -1 ? at : release)
      else if (/\.yft$/i.test(entry.name)) skeletons.set(joaat(entry.name.slice(0, -4)), join(from, entry.name))
      else files.push(entry.name)
    }
    const name = basename(from).toLowerCase()
    const ped = [...FREEMODE.values()].find((ped) => name.startsWith(`${ped}_`))
    if (ped === undefined) return shelve(rack, from, files)
    const packed = emptyRack()
    shelve(packed, from, files)
    const pack = packed.packs.get(name)
    // Os chapéus e óculos ficam numa pasta à parte, sem nenhuma peça destas.
    if (pack === undefined) return
    const update = { folder: from, name, sizes: SLOTS.map((_, slot) => COUNTED[RELEASED[at] ?? '']?.[slot] ?? lastOf(pack.get(slot)?.keys() ?? [])) }
    updates.set(ped, [...(updates.get(ped) ?? []), { update, at }])
  }
  if (folder !== undefined) read(folder, RELEASED.length)
  // Só os dois corpos: o que mais houver na pasta não é de nenhuma resource iniciada.
  for (const pack of rack.packs.keys()) if (!FREEMODE.has(joaat(pack))) rack.packs.delete(pack)
  const sorted = [...updates].map(([ped, all]) => [ped, all.sort((a, b) => a.at - b.at || (a.update.name < b.update.name ? -1 : 1)).map(({ update }) => update)] as const)
  return { rack, skeletons, updates: new Map(sorted), folders }
}

/** A cabeça de quem tem duas ou mais misturadas: a que pesa mais dá a forma, e a que pesa mais na pele, a cor. */
function headOf({ headBlend }: PedAppearance): { shape: number; skin: number } | undefined {
  if (headBlend === undefined || headBlend.every((value) => value === 0)) return undefined
  const [shapeFirst, shapeSecond, , skinFirst, skinSecond, , shapeMix, skinMix] = headBlend
  return { shape: shapeMix > 0.5 ? shapeSecond : shapeFirst, skin: skinMix > 0.5 ? skinSecond : skinFirst }
}

const three = (number: number) => String(number).padStart(3, '0')
const lastOf = (numbers: Iterable<number>) => Math.max(-1, ...numbers) + 1

/** As peças com que os dois corpos do jogo começam, quando a que o script pôs não está em arquivo e antes dela não houve outra. */
const [ARMS, SHIRT, TOP] = [3, 8, 11]
const FIRST: Readonly<Record<number, number>> = { [ARMS]: 0, 4: 0, 6: 1, [TOP]: 0 }

/** O que um ped vestiu por último de cada componente, só das peças que há em arquivo: o número e a textura. */
export type Kept = Map<number, readonly [drawable: number, texture: number]>
/** Uma peça de um ped: o nome dela para a tela pedir (`order`) ou, em `lacking`, o número da que não está em arquivo. */
export interface Dressed {
  readonly worn: { slot: number; shape: string }[]
  readonly lacking: { slot: number; drawable: number }[]
}

/** De quantos pacotes do jogo os nomes dos arquivos ficam na memória: os de quem está em cena, com folga. */
const OPEN = 12

/** Onde está uma peça que um ped veste. */
type Found = { readonly piece: Piece; readonly id: string; readonly name: string }

/** O arquivo `name` de uma extensão, entre os das resources iniciadas. */
export type FileOf = (extension: 'ydd' | 'ytd' | 'yft', name: number) => string | undefined

/** Quanto tempo, em ms, uma pasta fica sem mudar antes de a data dela bastar. */
const SETTLED = 1000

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
  /** Quando a pasta dos corpos foi lida. */
  #learnt = 0
  /** Os corpos do jogo, que valem sem nenhuma resource. */
  #bodies = bodiesIn(undefined)
  readonly #open = new Map<string, Pack>()
  /** Um ped veste uma peça que não está em arquivo; uma vez por peça. */
  onLacking = (_ped: string, _slot: number, _drawable: number) => {}
  readonly #told = new Set<string>()
  build = 0

  learn(racks: readonly Rack[], fileOf: FileOf): void {
    this.#racks = racks
    this.#fileOf = fileOf
    for (const kept of [this.#added, this.#inside, this.#peds, this.#orders, this.#keys]) kept.clear()
  }

  /** Passa a valer o que há na pasta dos corpos do jogo. */
  learnBodies(folder: string | undefined): void {
    // Uma pasta muda de data quando um arquivo entra nela ou sai. A que tinha acabado de mudar é lida de novo: o que entrou logo
    // depois pode ter ficado com a mesma data.
    const { folders } = this.#bodies
    if (folder !== undefined && folders.has(folder) && [...folders].every(([path, time]) => timeOf(path) === time && time < this.#learnt - SETTLED)) return
    this.#learnt = Date.now()
    this.#bodies = bodiesIn(folder)
    this.#open.clear()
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

  /** O corpo do jogo que a pasta trouxer, com as peças de número 0: o de quem não tem o modelo em arquivo, como o Michael de antes de um script escolher o player. */
  lent(): Dressed['worn'] {
    for (const model of FREEMODE.keys()) {
      const { worn } = this.wornBy(model, { components: new Map(), headBlend: undefined } as unknown as PedAppearance)
      if (worn.some(({ slot }) => slot === 0)) return worn
    }
    return []
  }

  /**
   * O que um ped veste, por componente: o que as resources e a pasta dos corpos trazem. Com o corpo exportado, a peça que não está em
   * arquivo não troca a de antes (`kept`, que esta conta atualiza); sem ele, o lugar dela fica com o boneco.
   */
  wornBy(model: number, appearance: PedAppearance, kept: Kept = new Map()): Dressed {
    const ped = this.#pedOf(model)
    if (ped === undefined) return { worn: [], lacking: [] }
    const head = ped.startsWith('mp_') ? headOf(appearance) : undefined
    // O tom do corpo é o da cabeça de onde vem a cor da pele.
    const skin = ped.startsWith('mp_') ? this.#find(ped, 0, head?.skin ?? appearance.components.get(0)?.[0] ?? 0)?.piece : undefined
    const asked = (slot: number): readonly [number, number] => {
      if (slot === 0 && head !== undefined) return [head.shape, 0]
      const [drawable, texture] = appearance.components.get(slot) ?? [0, 0]
      return [drawable, texture]
    }
    const has = (slot: number, drawable: number) => ped !== '' && this.#find(ped, slot, drawable) !== undefined
    const whole = has(TOP, FIRST[TOP]!) && this.#bodies.rack.packs.has(ped)
    const still = (slot: number) => {
      const before = kept.get(slot)
      return before !== undefined && (before[0] < 0 || has(slot, before[0])) ? before : undefined
    }
    // Os braços e a camisa de baixo são os da jaqueta: sem a dela, ficam os da anterior.
    const jacket = !whole || asked(TOP)[0] < 0 || has(TOP, asked(TOP)[0])
    const former = still(TOP) !== undefined
    const worn: Dressed['worn'] = []
    const lacking: Dressed['lacking'] = []
    for (let slot = 0; slot < SLOTS.length; slot++) {
      let piece: readonly [number, number] | undefined = asked(slot)
      if (whole) {
        const under = slot === ARMS || slot === SHIRT
        // Um número negativo tira a peça.
        const there = piece[0] < 0 || has(slot, piece[0])
        if (!there) {
          lacking.push({ slot, drawable: piece[0] })
          this.#tell(ped, slot, piece[0])
        }
        if (there && (jacket || !under)) kept.set(slot, piece)
        else {
          const first = FIRST[slot]
          piece = (jacket || !under || former ? still(slot) : undefined) ?? (first === undefined ? undefined : [first, 0])
        }
      }
      const shape = piece === undefined ? undefined : this.#shapeOf(ped, model >>> 0, slot, piece[0], piece[1], skin)
      if (shape !== undefined) worn.push({ slot, shape })
    }
    return { worn, lacking }
  }

  #tell(ped: string, slot: number, drawable: number): void {
    const name = `${ped} ${slot} ${drawable}`
    // A peça 0 é a de quem ainda não vestiu nada.
    if (drawable === 0 || this.#told.has(name)) return
    this.#told.add(name)
    this.onLacking(ped, slot, drawable)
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
    if (base === undefined || drawable < base) return this.#released(ped, slot, drawable)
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

  /** Uma peça dos pacotes do jogo que o usuário exportou: as deles vêm depois das do corpo. */
  #released(ped: string, slot: number, drawable: number): Found | undefined {
    let number = drawable - lastOf(this.#bodies.rack.packs.get(ped)?.get(slot)?.keys() ?? [])
    if (number < 0) return undefined
    for (const update of this.#bodies.updates.get(ped) ?? []) {
      if (number >= update.sizes[slot]!) {
        number -= update.sizes[slot]!
        continue
      }
      const piece = this.#opened(update).get(slot)?.get(number)
      const name = `${SLOTS[slot]}_${three(number)}`
      return piece?.model === undefined ? undefined : { piece, id: `${update.name}^${name}`, name }
    }
    return undefined
  }

  /** Os arquivos de um pacote do jogo: ficam na memória só os dos últimos usados. */
  #opened({ folder, name }: Update): Pack {
    let pack = this.#open.get(folder)
    this.#open.delete(folder)
    if (pack === undefined) {
      const rack = emptyRack()
      shelve(rack, folder, attempt(() => readdirSync(folder)) ?? [])
      pack = rack.packs.get(name) ?? new Map()
      for (const old of [...this.#open.keys()].slice(0, Math.max(0, this.#open.size - OPEN + 1))) this.#open.delete(old)
    }
    this.#open.set(folder, pack)
    return pack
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
