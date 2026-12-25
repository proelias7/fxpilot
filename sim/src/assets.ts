import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { Clothes, emptyRack, hang, SLOTS } from './clothes.ts'
import { weaponMetas, weaponOf } from './game/arsenal.ts'
import { clipNamesIn } from './geometry/clips.ts'
import { cornersOf, embeddedIn } from './geometry/drawable.ts'
import { joaat, type MapEntity, readYmap, readYtyp } from './geometry/meta.ts'
import { Rsc, UnreadableResource, type Vec3 } from './geometry/rsc.ts'
import { sectionSize } from './geometry/textures.ts'
import { CLASSES, learnVehicles, vehicleMetas, vehicleModel, type VehicleModel, walk } from './models.ts'
import { Props } from './props.ts'

/**
 * O que há de errado nos arquivos de um mod, e o que cada um é (tool asset_check). Roda numa thread própria (aside.ts), que sai
 * no fim: nada fica na memória, e quem joga não espera.
 */
export interface AssetOrder {
  readonly resource: string
  readonly started: boolean
  /** As resources iniciadas, na ordem em que o Emulator as usa; a pedida, se parada, vai no fim. */
  readonly folders: readonly { readonly name: string; readonly path: string }[]
  /** As entradas do fxmanifest dela, como o servidor as leu. */
  readonly metadata: readonly (readonly [key: string, value: string, where?: unknown])[]
  readonly build: number
  readonly file: string | undefined
  readonly all: boolean
}

export interface Problem {
  readonly severity: 'error' | 'warning'
  readonly file: string
  readonly why: string
  readonly fix: string
}

/** Uma textura de um .ytd ou do dicionário de um modelo. */
interface Tex {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly format: string
  readonly mips: number
  /** 0 se o formato é desconhecido. */
  readonly bytes: number
}

interface Model {
  readonly hash: number
  readonly size: Vec3
  readonly lods: readonly { level: string; triangles: number; vertices: number; distance: number | undefined }[]
  readonly collision: boolean
  /** Os nomes das texturas que os materiais pedem. */
  readonly wants: readonly string[]
  readonly embedded: readonly Tex[]
  readonly bones: readonly string[]
}

/** O que se tira do conteúdo de um arquivo; só o que é pequeno fica. */
interface Content {
  readonly textures?: readonly Tex[]
  readonly models?: readonly Model[]
  readonly entities?: readonly MapEntity[]
  readonly archetypes?: number
  readonly clips?: { count: number; names: string[] }
  readonly broken?: string
}

interface Asset {
  /** Caminho dentro da resource, com /. */
  readonly path: string
  readonly file: string
  /** Nome sem a extensão, e ela, em minúsculas. */
  readonly name: string
  readonly extension: string
  readonly disk: number
  /** Numa resource do stream, o que ela ocupa descomprimida, pelo cabeçalho. */
  readonly virtual: number
  readonly physical: number
  /** Por que não dá para ler. */
  readonly unreadable: string | undefined
  content?: Content
}

const MIB = 1024 * 1024
/** Do que o FXServer avisa "Oversized assets", e o dobro do dobro. */
const [OVERSIZED, HUGE] = [16 * MIB, 64 * MIB]
/** Acima disto não se descomprime: um arquivo torto não derruba o relatório por falta de memória. */
const TOO_BIG = 512 * MIB
/** Indícios de modelo pesado, em triângulos da carroceria (as rodas não entram): conservadores. */
const [HEAVY, HEAVY_HI, NO_LODS] = [150_000, 300_000, 50_000]
/** Um prop deste tamanho sem colisão é atravessado. */
const BIG = 4
const LIMIT = 30

/** Os tipos de recurso RSC7 que dá para abrir. */
const RESOURCES = new Set(['ydr', 'ydd', 'yft', 'ytd', 'ybn', 'ymap', 'ytyp', 'ycd'])
const MODELS = new Set(['ydr', 'ydd', 'yft'])
/** As que o jogo põe em stream pelo nome: de duas iguais vale uma só. */
const BY_NAME = new Set([...RESOURCES, 'ymt', 'ynv', 'ypt', 'awc', 'yld', 'ysc', 'ywr', 'yvr', 'ymf', 'yed', 'gfx'])

const mb = (bytes: number) => Math.round((bytes / MIB) * 100) / 100
const round = (value: number) => Math.round(value * 100) / 100
const reasonOf = (error: unknown) => (error instanceof UnreadableResource ? error.message : 'formato inesperado')
const some = (names: readonly string[], most = 3) => `${names.slice(0, most).join(', ')}${names.length > most ? ` (+${names.length - most})` : ''}`

/** Os primeiros bytes de um arquivo: o bastante para saber o que ele é e quanto ocupa, sem descomprimir. */
function headOf(file: string): Buffer {
  const head = Buffer.alloc(16)
  const opened = openSync(file, 'r')
  try {
    return head.subarray(0, readSync(opened, head, 0, 16, 0))
  } finally {
    closeSync(opened)
  }
}

function assetOf(folder: string, file: string): Asset {
  const path = relative(folder, file).replaceAll('\\', '/')
  const [, name, extension] = /^(.*?)(?:\.([^.]*))?$/.exec(path.slice(path.lastIndexOf('/') + 1).toLowerCase())!
  const found = { path, file, name: name!, extension: extension ?? '', disk: 0, virtual: 0, physical: 0, unreadable: undefined as string | undefined }
  try {
    found.disk = statSync(file).size
    const streamed = /^stream\//i.test(path)
    if (!streamed && found.extension !== 'meta') return found
    const head = headOf(file)
    const magic = head.toString('latin1', 0, 4)
    if (found.disk === 0) found.unreadable = 'arquivo vazio'
    else if (magic === 'vers' && head.toString('latin1', 0, 12) === 'version http') found.unreadable = 'ponteiro do Git LFS: rode `git lfs pull`'
    else if (magic === 'FXAP') found.unreadable = 'criptografado pelo escrow (FXAP)'
    else if (streamed && magic === 'RSC7' && head.length === 16) {
      found.virtual = sectionSize(head.readUInt32LE(8))
      found.physical = sectionSize(head.readUInt32LE(12))
    } else if (streamed && RESOURCES.has(found.extension)) found.unreadable = 'não é um recurso RSC7'
  } catch {
    found.unreadable = 'não deu para abrir'
  }
  return found
}

/** Os arquivos de uma resource, na ordem em que o Emulator passa por eles (sim/src/props.ts). */
function* listed(folder: string): Generator<string> {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const file = join(folder, entry.name)
    if (!entry.isDirectory()) yield file
    else if (entry.name !== 'node_modules' && entry.name !== '.git') yield* listed(file)
  }
}

const FORMATS: Readonly<Record<number, readonly [name: string, bytesPerPoint: number]>> = {
  0x31545844: ['DXT1', 0.5], 0x33545844: ['DXT3', 1], 0x35545844: ['DXT5', 1], 0x31495441: ['ATI1', 0.5], 0x32495441: ['ATI2', 1], 0x20374342: ['BC7', 1],
  21: ['A8R8G8B8', 4], 32: ['A8B8G8R8', 4], 25: ['A1R5G5B5', 2], 28: ['A8', 1], 50: ['L8', 1],
}
const COMPRESSED = /^(DXT|ATI|BC)/

/** O nome de uma textura pedida ou guardada em `at`. */
function nameAt(rsc: Rsc, at: number): string {
  const name = rsc.pointer(at + 0x28)
  return name === undefined ? '' : rsc.text(name).toLowerCase()
}

/** As texturas do dicionário que começa em `at`: o de um .ytd é 0, o de um modelo é `embeddedIn`. */
function texturesAt(rsc: Rsc, at: number): Tex[] {
  const list = rsc.pointer(at + 0x30)
  const found: Tex[] = []
  for (let i = 0; list !== undefined && i < rsc.u16(at + 0x38); i++) {
    const texture = rsc.pointer(list + i * 8)
    if (texture === undefined) continue
    const [width, height, mips, code] = [rsc.u16(texture + 0x50), rsc.u16(texture + 0x52), rsc.u8(texture + 0x5d), rsc.u32(texture + 0x58)]
    const [format, per] = FORMATS[code] ?? [String(code), 0]
    let bytes = 0
    for (let level = 0; level < Math.max(1, mips); level++) {
      let [w, h] = [Math.max(1, width >> level), Math.max(1, height >> level)]
      // Os comprimidos vão em blocos de 4 x 4.
      if (COMPRESSED.test(format)) [w, h] = [Math.ceil(w / 4) * 4, Math.ceil(h / 4) * 4]
      bytes += w * h * per
    }
    found.push({ name: nameAt(rsc, texture), width, height, format, mips, bytes })
  }
  return found
}

const LEVELS = ['high', 'medium', 'low', 'very_low']

/** O modelo que começa em `at`: medidas, faces por versão, materiais e ossos, sem montar os pontos. */
function modelAt(rsc: Rsc, at: number, hash: number): Model {
  const [min, max] = cornersOf(rsc, at)
  const lods = LEVELS.flatMap((level, l) => {
    const list = rsc.pointer(at + 0x50 + l * 8)
    const models = list === undefined ? undefined : rsc.pointer(list)
    let [triangles, vertices] = [0, 0]
    for (let i = 0; models !== undefined && i < rsc.u16(list! + 8); i++) {
      const model = rsc.pointer(models + i * 8)
      const geometries = model === undefined ? undefined : rsc.pointer(model + 8)
      for (let k = 0; geometries !== undefined && k < rsc.u16(model! + 0x10); k++) {
        const geometry = rsc.pointer(geometries + k * 8)
        if (geometry === undefined) continue
        const [points, indices] = [rsc.pointer(geometry + 0x18), rsc.pointer(geometry + 0x38)]
        vertices += points === undefined ? 0 : rsc.u32(points + 0x18)
        triangles += indices === undefined ? 0 : Math.floor(rsc.u32(indices + 8) / 3)
      }
    }
    const distance = rsc.f32(at + 0x70 + l * 4)
    return triangles === 0 ? [] : [{ level, triangles, vertices, distance: distance > 0 ? round(distance) : undefined }]
  })

  const wants = new Set<string>()
  const group = rsc.pointer(at + 0x10)
  const shaders = group === undefined ? undefined : rsc.pointer(group + 0x10)
  for (let i = 0; shaders !== undefined && i < rsc.u16(group! + 0x18); i++) {
    const shader = rsc.pointer(shaders + i * 8)
    const parameters = shader === undefined ? undefined : rsc.pointer(shader)
    for (let p = 0; parameters !== undefined && p < rsc.u8(shader! + 0x10); p++) {
      // Tipo 0 é textura.
      const texture = rsc.u8(parameters + p * 16) === 0 ? rsc.pointer(parameters + p * 16 + 8) : undefined
      const name = texture === undefined ? '' : nameAt(rsc, texture)
      if (name !== '') wants.add(name)
    }
  }

  const skeleton = rsc.pointer(at + 0x18)
  const bones = skeleton === undefined ? undefined : rsc.pointer(skeleton + 0x20)
  const embedded = embeddedIn(rsc, at)
  return {
    hash,
    size: max.map((value, axis) => round(value - min[axis]!)) as Vec3,
    lods,
    collision: rsc.pointer(at + 0xc8) !== undefined,
    wants: [...wants],
    embedded: embedded === undefined ? [] : texturesAt(rsc, embedded),
    bones: bones === undefined ? [] : Array.from({ length: rsc.u16(skeleton! + 0x5e) }, (_, i) => {
      const name = rsc.pointer(bones + i * 80 + 0x38)
      return name === undefined ? '' : rsc.text(name).toLowerCase()
    }),
  }
}

function contentOf(asset: Asset): Content {
  const { extension, file } = asset
  if (asset.unreadable !== undefined || !RESOURCES.has(extension) || extension === 'ybn') return {}
  if (asset.virtual + asset.physical > TOO_BIG) return { broken: 'grande demais para abrir' }
  try {
    const rsc = new Rsc(readFileSync(file))
    if (extension === 'ytd') return { textures: texturesAt(rsc, 0) }
    if (extension === 'ymap') return { entities: readYmap(rsc) }
    if (extension === 'ytyp') return { archetypes: readYtyp(rsc).length }
    if (extension === 'ycd') return { clips: clipNamesIn(rsc) }
    if (extension === 'ydr') return { models: [modelAt(rsc, 0, joaat(asset.name))] }
    if (extension === 'yft') {
      const at = rsc.pointer(0x30)
      return at === undefined ? { broken: 'sem modelo dentro' } : { models: [modelAt(rsc, at, joaat(asset.name))] }
    }
    const [hashes, list] = [rsc.pointer(0x20), rsc.pointer(0x30)]
    const models: Model[] = []
    for (let i = 0; hashes !== undefined && list !== undefined && i < rsc.u16(0x28); i++) {
      const at = rsc.pointer(list + i * 8)
      if (at !== undefined) models.push(modelAt(rsc, at, rsc.u32(hashes + i * 4)))
    }
    return { models }
  } catch (error) {
    return { broken: reasonOf(error) }
  }
}

const read = (asset: Asset): Content => (asset.content ??= contentOf(asset))

/** O curinga de um manifest, como o FiveM o lê. */
const globOf = (pattern: string) =>
  new RegExp(
    `^${pattern
      .replace(/^\.?\//, '')
      .split(/(\*\*\/|\*\*|\*|\?)/)
      .map((part) => (part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part === '?' ? '[^/]' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
      .join('')}$`,
    'i',
  )

/** O tipo de data_file de cada meta, pelo que há dentro dele. */
const METAS: readonly (readonly [RegExp, string])[] = [
  [/<CVehicleModelInfo__InitDataList/, 'VEHICLE_METADATA_FILE'],
  [/<CVehicleModelInfoVarGlobal/, 'CARCOLS_FILE'],
  [/<CVehicleModelInfoVariation/, 'VEHICLE_VARIATION_FILE'],
  [/<CHandlingDataMgr/, 'HANDLING_FILE'],
  [/<CVehicleMetadataMgr/, 'VEHICLE_LAYOUTS_FILE'],
  [/<CWeaponModelInfo__InitDataList/, 'WEAPON_METADATA_FILE'],
  [/<CWeaponAnimationsSets/, 'WEAPON_ANIMATIONS_FILE'],
  [/type="CWeaponComponent\w*Info"/, 'WEAPONCOMPONENTSINFO_FILE'],
  [/type="CWeaponInfo"/, 'WEAPONINFO_FILE'],
  [/<ShopPedApparel/, 'SHOP_PED_APPAREL_META_FILE'],
  [/<CPedModelInfo__InitDataList/, 'PED_METADATA_FILE'],
]

/** Ossos de um veículo que se contam no detalhe. */
const [WHEELS, DOORS] = [/^wheel_[lr][fmr]\d*$/, /^(door_[dp]side_[fr]|boot|bonnet)$/]

export function checkAssets(order: AssetOrder) {
  const mine = order.folders.findIndex(({ name }) => name === order.resource)
  const folder = order.folders[mine]!.path
  const assets = [...listed(folder)].map((file) => assetOf(folder, file))
  const streamed = assets.filter(({ path }) => /^stream\//i.test(path))
  // Das outras só interessam os nomes.
  const others = order.folders.map((each, i) => (i === mine ? streamed : [...listed(join(each.path, 'stream'))].map((file) => assetOf(each.path, file))))

  const paths = order.folders.map(({ path }) => path)
  const props = new Props()
  props.learn(paths, learnVehicles(paths))
  const clothes = new Clothes()
  clothes.build = order.build
  clothes.learn(props.racks, (extension, name) => props.fileOf(extension, name))
  const metas = vehicleMetas.of(paths)
  const own = metas[mine]!
  const rack = props.racks[mine] ?? emptyRack()

  const inStream = new Set(streamed)
  const keyOf = ({ name, extension }: Asset) => `${name}.${extension}`
  const keys = others.map((list) => new Set(list.map(keyOf)))
  const everywhere = (name: string, extension: string) => keys.some((set) => set.has(`${name}.${extension}`))

  const problems: (Problem & { rank: number })[] = []
  const problem = (rank: number, severity: Problem['severity'], file: string, why: string, fix: string) => problems.push({ rank, severity, file, why, fix })

  // Arquivos que não dão para ler.
  for (const asset of assets) {
    const reason = asset.unreadable ?? (inStream.has(asset) ? read(asset).broken : undefined)
    if (reason === undefined) continue
    if (/FXAP/.test(reason)) problem(1, 'warning', asset.path, `${reason}: não dá para conferir; no jogo, só abre em servidor com a licença`, 'confira a licença do asset')
    else problem(0, 'error', asset.path, reason, /LFS/.test(reason) ? 'git lfs pull' : 'exporte o arquivo de novo')
  }

  // Manifest: o que ele aponta, e o que falta ele apontar.
  const declared: { type: string; path: string }[] = []
  let type: string | undefined
  for (const [key, value] of order.metadata) {
    if (key === 'data_file') type = value
    else if (key === 'data_file_extra' && type !== undefined) {
      try {
        const path: unknown = JSON.parse(value)
        if (typeof path === 'string') declared.push({ type: type.toUpperCase(), path })
      } catch {
        // Um manifest escrito de outro jeito.
      }
      type = undefined
    }
  }
  const files = order.metadata.flatMap(([key, value]) => (key === 'file' && !value.startsWith('@') ? [{ value, glob: globOf(value) }] : []))
  for (const { value, glob } of files) {
    if (!assets.some(({ path }) => glob.test(path))) problem(2, value.includes('*') ? 'warning' : 'error', 'fxmanifest.lua', `files '${value}' não acha nenhum arquivo`, 'corrija o caminho ou tire a linha')
  }
  const ityps: RegExp[] = []
  const typesOf = new Map<Asset, string[]>()
  for (const { type, path } of declared) {
    // Os de áudio vão sem a extensão do arquivo.
    if (path.startsWith('@') || type.startsWith('AUDIO_')) continue
    const glob = globOf(path)
    let found = assets.filter((asset) => glob.test(asset.path))
    // O pedido de um .ytyp é pelo nome, esteja onde estiver no stream.
    if (type === 'DLC_ITYP_REQUEST') {
      const name = globOf(path.slice(path.lastIndexOf('/') + 1))
      if (found.length === 0) found = streamed.filter((asset) => name.test(asset.path.slice(asset.path.lastIndexOf('/') + 1)))
      ityps.push(glob, ...found.map((asset) => globOf(asset.path)))
    }
    if (found.length === 0) problem(2, path.includes('*') ? 'warning' : 'error', 'fxmanifest.lua', `data_file '${type}' '${path}' não acha nenhum arquivo`, 'corrija o caminho ou tire a linha')
    for (const asset of found) typesOf.set(asset, [...(typesOf.get(asset) ?? []), type])
  }
  for (const asset of assets) {
    if (asset.extension !== 'meta' || asset.unreadable !== undefined || asset.disk > 20 * MIB) continue
    const text = readFileSync(asset.file, 'latin1')
    const wanted = METAS.find(([tag]) => tag.test(text))?.[1]
    if (wanted === undefined) continue
    const types = typesOf.get(asset) ?? []
    if (types.length === 0) problem(3, 'error', asset.path, 'não está em nenhum data_file: o jogo não o carrega', `data_file '${wanted}' '${asset.path}'`)
    else if (!types.some((type) => type.startsWith(wanted))) problem(3, 'error', asset.path, `é um ${wanted}, declarado como ${types.join(', ')}`, `data_file '${wanted}' '${asset.path}'`)
    if (types.length > 0 && !files.some(({ glob }) => glob.test(asset.path))) problem(3, 'error', asset.path, 'não está em files: o client não o baixa', `ponha '${asset.path}' em files`)
  }
  for (const asset of streamed) {
    if (asset.extension === 'ytyp' && !ityps.some((glob) => glob.test(asset.path))) {
      problem(3, 'error', asset.path, "sem data_file 'DLC_ITYP_REQUEST': os props dele não nascem com CreateObject", `data_file 'DLC_ITYP_REQUEST' '${asset.path}' (e em files)`)
    }
  }

  // Memória: os dois números do cabeçalho.
  for (const asset of streamed) {
    const most = Math.max(asset.virtual, asset.physical)
    if (most <= OVERSIZED) continue
    const textures = [...(read(asset).textures ?? []), ...(read(asset).models?.flatMap(({ embedded }) => embedded) ?? [])].sort((a, b) => b.bytes - a.bytes)
    const heaviest = textures.length === 0 ? '' : `; maiores: ${some(textures.map((t) => `${t.name} ${t.width}x${t.height} ${t.format} ${mb(t.bytes)} MB`))}`
    const which = asset.physical >= asset.virtual ? 'física (texturas)' : 'virtual (geometria)'
    problem(4, most > HUGE ? 'error' : 'warning', asset.path, `${mb(most)} MB de memória ${which}, acima de 16: o streaming falha (texturas somem, chão atravessável)${heaviest}`, textures.length > 0 ? 'reduza ou comprima as texturas (DXT, com mips)' : 'reduza os polígonos ou divida o modelo')
  }

  // Texturas com problema, num aviso por arquivo e motivo.
  const FAULTS: readonly (readonly [why: string, fix: string, bad: (t: Tex) => boolean])[] = [
    ['lado que não é potência de 2', 'redimensione para 256, 512, 1024...', (t) => [t.width, t.height].some((side) => side === 0 || (side & (side - 1)) !== 0)],
    ['maior que 4096', 'reduza para 2048 ou menos', (t) => Math.max(t.width, t.height) > 4096],
    ['sem mipmaps', 'exporte com mipmaps', (t) => t.mips <= 1 && Math.max(t.width, t.height) > 256],
    ['sem compressão', 'use DXT1, DXT5 ou BC7', (t) => /^A8[RB]8/.test(t.format) && Math.max(t.width, t.height) >= 512],
  ]
  for (const asset of streamed) {
    if (asset.extension !== 'ytd' && !MODELS.has(asset.extension)) continue
    const textures = read(asset).textures ?? read(asset).models?.flatMap(({ embedded }) => embedded) ?? []
    for (const [why, fix, bad] of FAULTS) {
      const found = textures.filter(bad)
      if (found.length > 0) problem(7, 'warning', asset.path, `textura ${why}: ${some(found.map((t) => `${t.name} ${t.width}x${t.height} ${t.format}`))}`, fix)
    }
  }

  // O que os modelos pedem e de onde vem.
  const byPath = new Map(others.flat().map((asset) => [asset.file, asset]))
  const myDicts = streamed.filter(({ extension }) => extension === 'ytd')
  const namesOf = (asset: Asset) => new Set((read(asset).textures ?? []).map(({ name }) => name))
  const baseOf = ({ name, extension }: Asset) => (extension === 'yft' ? name.replace(/_hi$/, '') : name)
  const dictsOf = (asset: Asset) => {
    const chain = props.dictsFor(joaat(baseOf(asset))).flatMap((file) => byPath.get(file) ?? [])
    const named = myDicts.filter(({ name }) => name === baseOf(asset) && !chain.some((dict) => dict.name === name))
    return [...chain, ...named]
  }
  /** O .ytd de fora do modelo que traz uma textura dele. */
  const dictWith = (asset: Asset, texture: string) => dictsOf(asset).find((each) => namesOf(each).has(texture)) ?? myDicts.find((each) => namesOf(each).has(texture))
  const pathOf = (asset: Asset) => {
    const i = others.findIndex((list) => list.includes(asset))
    return i === mine ? asset.path : `${order.folders[i]!.name}/${asset.path}`
  }

  const words = new Set(streamed.filter(({ extension }) => extension === 'ydd').map(({ name }) => name))
  const clothing = (name: string) => name.includes('^') || /^mp_[mf]_freemode_01/.test(name)
  for (const asset of streamed) {
    if (!MODELS.has(asset.extension) || clothing(asset.name) || (asset.extension === 'ydd' && keys[mine]!.has(`${asset.name}.yft`))) continue
    // As de vehshare.ytd são do jogo.
    const missing = [...new Set((read(asset).models ?? []).flatMap((model) => model.wants.filter((texture) => !texture.startsWith('vehicle_generic') && !model.embedded.some(({ name }) => name === texture) && dictWith(asset, texture) === undefined)))]
    if (missing.length > 0) problem(8, 'warning', asset.path, `textura que não está nele nem em .ytd da resource (pode ser do jogo base): ${some(missing, 5)}`, `ponha no ${baseOf(asset)}.ytd`)
  }

  // Veículos.
  const titles = new Map<string, string>()
  walk(folder, (path, name) => {
    if (!name.endsWith('.lua')) return
    for (const [, label, title] of readFileSync(path, 'latin1').matchAll(/AddTextEntry\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]/g)) titles.set(label!.toLowerCase(), title!)
  })
  const describe = ({ name, label, title, type }: VehicleModel) => [name, titles.get(label.toLowerCase()) || title || label, CLASSES[type] ?? String(type)]
  const added = [...own.models.values()]
  const isAdded = (name: string) => metas.some(({ models }) => models.has(joaat(name)))
  // Um .yft com o nome de um veículo do jogo o substitui.
  const replaced = streamed.flatMap((asset) => {
    const game = asset.extension === 'yft' && !isAdded(asset.name) ? vehicleModel(joaat(asset.name)) : undefined
    return game === undefined ? [] : [game]
  })
  const vehicles = [...added.map(describe), ...replaced.map((game) => [...describe(game), 'replaces'])]
  const metaFile = assets.find((asset) => asset.extension === 'meta' && /vehicles?[^/]*\.meta$/i.test(asset.path))?.path ?? 'vehicles.meta'
  for (const { name } of added) {
    if (!everywhere(name, 'yft')) problem(5, 'error', metaFile, `cita o modelo ${name}, que não é do jogo e não tem .yft nas resources: CreateVehicle falha`, `ponha stream/${name}.yft ou tire o item`)
    else if (props.dictsFor(joaat(name)).length === 0 && streamed.some((asset) => asset.name === name && asset.extension === 'yft' && read(asset).models?.[0]?.embedded.length === 0)) {
      problem(5, 'warning', `${name}.yft`, 'veículo sem .ytd: pode nascer sem textura', `ponha stream/${name}.ytd`)
    }
  }
  const stated = new Set(metas.flatMap(({ dicts }) => [...dicts.keys()]))
  for (const asset of streamed) {
    if (asset.extension !== 'yft') continue
    const name = baseOf(asset)
    const model = read(asset).models?.[0]
    const hi = asset.name !== name
    const ped = clothing(asset.name) || words.has(asset.name)
    const vehicle = isAdded(name) || vehicleModel(joaat(name)) !== undefined || (model?.bones.some((bone) => WHEELS.test(bone)) ?? false)
    // Um fragmento sem rodas, fora dos metas, é um prop que quebra: não se diz nada.
    if (ped || model === undefined || !vehicle) continue
    if (!hi && !isAdded(name) && !stated.has(joaat(name)) && vehicleModel(joaat(name)) === undefined) {
      problem(5, 'warning', asset.path, 'não está em nenhum vehicles.meta nem troca um veículo do jogo: CreateVehicle não o acha', `declare ${name} no vehicles.meta`)
    }
    const [high] = model.lods
    if (high === undefined) continue
    const most = hi ? HEAVY_HI : HEAVY
    if (high.triangles > most) problem(9, 'warning', asset.path, `${high.triangles} triângulos no LOD alto (indício: acima de ${most} custa FPS com vários na tela)`, 'simplifique a malha')
    else if (!hi && model.lods.length === 1 && high.triangles > NO_LODS) problem(9, 'warning', asset.path, `${high.triangles} triângulos e só o LOD alto: de longe custa o mesmo que de perto`, 'gere LODs médio e baixo')
  }

  // Kits de modificação: os citados e os que existem.
  const kits = new Map<string, string>()
  const ids = new Map<string, string>()
  order.folders.forEach((each, i) => {
    for (const file of listed(each.path)) {
      if (!/carcols[^/\\]*\.meta$/i.test(file)) continue
      for (const [, kit, id] of readFileSync(file, 'latin1').matchAll(/<kitName>\s*([^<\s]+)\s*<\/kitName>\s*<id value="(\d+)"/gi)) {
        const other = ids.get(id!)
        if (other !== undefined && other !== kit!.toLowerCase() && i === mine) problem(9, 'warning', relative(each.path, file), `id de kit ${id} repetido (${other} e ${kit}): um sobrepõe o outro`, 'troque o id')
        ids.set(id!, kit!.toLowerCase())
        kits.set(kit!.toLowerCase(), id!)
      }
    }
  })
  for (const asset of assets) {
    if (asset.extension !== 'meta' || !/variations?[^/]*\.meta$/i.test(asset.path) || asset.unreadable !== undefined) continue
    const cited = [...readFileSync(asset.file, 'latin1').matchAll(/<kits>([^]*?)<\/kits>/gi)].flatMap(([, list]) => [...list!.matchAll(/<Item>\s*([^<\s]+)/gi)].map(([, kit]) => kit!))
    const lost = [...new Set(cited.filter((kit) => kit.toLowerCase() !== '0_default_modkit' && !kits.has(kit.toLowerCase())))]
    if (lost.length > 0 && added.length > 0) problem(9, 'warning', asset.path, `kit que nenhum carcols.meta traz (pode ser do jogo): ${some(lost)}`, 'declare o kitName no carcols.meta')
  }

  // O mesmo nome em dois lugares.
  const seen = new Map<string, Asset>()
  for (const asset of streamed) {
    if (!BY_NAME.has(asset.extension)) continue
    const key = keyOf(asset)
    const first = seen.get(key)
    if (first === undefined) seen.set(key, asset)
    else problem(6, 'warning', asset.path, `mesmo nome de ${first.path}: vale o ${first.path}`, 'apague ou renomeie um')
  }
  others.forEach((list, i) => {
    if (i === mine) return
    for (const [key, asset] of seen) {
      if (keys[i]!.has(key)) problem(6, 'warning', asset.path, `a resource ${order.folders[i]!.name} também traz ${key}: vale o de ${order.folders[Math.min(i, mine)]!.name}`, 'renomeie ou pare uma das duas')
    }
    for (const { name } of added) {
      if (metas[i]!.models.has(joaat(name))) problem(6, 'warning', metaFile, `modelName ${name} também está na resource ${order.folders[i]!.name}: vale o de ${order.folders[Math.min(i, mine)]!.name}`, 'troque o modelName')
    }
  })

  // Roupas.
  const pieces: { ped: string; component: number; slot: string; drawable: number | undefined; local: number | undefined; textures: number; file: string }[] = []
  let unnumbered = false
  const byFile = new Map(streamed.map((asset) => [asset.file, asset.path]))
  for (const [pack, slots] of rack.packs) {
    const adds = /^mp_[mf]_freemode_01_/.test(pack)
    if (adds && !rack.added.has(pack)) problem(5, 'error', `stream (${pack}^...)`, 'pacote que acrescenta peças sem .ymt: o jogo não as numera', `gere stream/${pack}.ymt`)
    for (const [slot, found] of slots) {
      const locals = [...found.keys()].sort((a, b) => a - b)
      if (adds) {
        const gaps = Array.from({ length: locals.at(-1)! + 1 }, (_, i) => i).filter((i) => !found.has(i))
        if (gaps.length > 0) problem(9, 'warning', `stream (${pack}^${SLOTS[slot]}_*)`, `buraco na numeração: faltam ${some(gaps.map((gap) => String(gap).padStart(3, '0')))}`, 'numere em sequência a partir de 000')
      }
      for (const local of locals) {
        const { model, textures } = found.get(local)!
        const file = byFile.get(model ?? [...textures.values()][0]!)!
        if (model === undefined) {
          problem(9, 'warning', file, 'textura de roupa sem o .ydd da peça (só troca textura de uma do jogo)', 'ponha o .ydd ou tire o .ytd')
          continue
        }
        if (textures.size === 0) problem(5, adds ? 'error' : 'warning', file, 'peça sem .ytd de textura', `ponha ${pack}^${SLOTS[slot]}_diff_${String(local).padStart(3, '0')}_a_uni.ytd`)
        const { ped, drawable, base } = clothes.numberOf(rack, pack, slot, local)
        unnumbered ||= !base
        pieces.push({ ped, component: slot, slot: SLOTS[slot]!, drawable, local: drawable === undefined ? local : undefined, textures: textures.size, file })
      }
    }
  }
  const piece = new RegExp(`^(${SLOTS.join('|')})_(\\d{3}|diff_)`)
  for (const asset of streamed) {
    if (asset.extension !== 'ydd' && asset.extension !== 'ytd') continue
    const prefixed = asset.name.includes('^')
    // Os props de ped (p_head...) são outra coisa.
    if (prefixed ? /\^p_/.test(asset.name) : !piece.test(asset.name)) continue
    const tried = emptyRack()
    hang(tried, asset.file, asset.name, asset.extension)
    if (tried.packs.size === 0) problem(5, 'error', asset.path, 'nome de roupa fora do padrão: o jogo não a liga a um componente', 'ped^slot_000_u.ydd e ped^slot_diff_000_a_uni.ytd')
  }

  // Props, mapas, armas e animações.
  const archetypes = new Set<number>()
  for (const list of others) for (const asset of list) if (asset.extension === 'ytyp' && asset.unreadable === undefined) {
    try {
      for (const { name } of readYtyp(new Rsc(readFileSync(asset.file)))) archetypes.add(name)
    } catch {
      // Já está nos problemas de quem o traz.
    }
  }
  const brought = new Set(others.flat().flatMap((asset) => (asset.extension === 'ydr' || asset.extension === 'yft' ? [joaat(asset.name)] : [])))
  const weapons = weaponMetas.of([folder])[0]!.weapons
  const drawables = streamed.filter((asset) => asset.extension === 'ydr' && !(asset.name.startsWith('w_') && !archetypes.has(joaat(asset.name))))
  const loose = drawables.filter(({ name }) => !archetypes.has(joaat(name)))
  if (loose.length > 0) {
    problem(8, 'warning', loose.length === 1 ? loose[0]!.path : 'stream', `.ydr sem archetype em .ytyp: ${some(loose.map(({ name }) => name), 5)}; CreateObject só o acha se substituir um do jogo`, 'crie o .ytyp e declare DLC_ITYP_REQUEST')
  }

  const placed = new Set<number>()
  const maps = streamed.flatMap((asset) => {
    const entities = asset.extension === 'ymap' ? read(asset).entities : undefined
    if (entities === undefined) return []
    for (const { archetype } of entities) placed.add(archetype)
    const unknown = entities.filter(({ archetype, mlo }) => !mlo && !brought.has(archetype) && !archetypes.has(archetype)).length
    if (unknown > 0) problem(8, 'warning', asset.path, `${unknown} de ${entities.length} entidades usam modelo que nenhuma resource traz (podem ser do jogo base)`, 'confira no jogo ou inclua os modelos')
    const center = entities.length === 0 ? undefined : [0, 1, 2].map((axis) => {
      const values = entities.map(({ position }) => position[axis]!)
      return round((values.reduce((a, b) => Math.min(a, b)) + values.reduce((a, b) => Math.max(a, b))) / 2)
    })
    return [{ file: asset.path, center, entities: entities.length }]
  })
  const hasBounds = streamed.some(({ extension }) => extension === 'ybn')
  for (const asset of drawables) {
    const model = read(asset).models?.[0]
    if (model === undefined || model.collision || Math.max(...model.size) < BIG || everywhere(asset.name, 'ybn') || (hasBounds && placed.has(model.hash))) continue
    problem(8, 'warning', asset.path, `prop de ${model.size.join(' x ')} m sem colisão: passa-se por dentro`, 'embuta a colisão ou ponha um .ybn')
  }

  const guns = new Map<string, boolean>()
  for (const asset of assets) {
    if (asset.extension !== 'meta' || asset.unreadable !== undefined) continue
    for (const [, name] of readFileSync(asset.file, 'latin1').matchAll(/<Name>\s*((?:WEAPON|GADGET)_\w+)/gi)) {
      const id = joaat(name!)
      if (weapons.some(([weapon]) => weapon === id)) guns.set(name!.toUpperCase(), weaponOf(id) !== undefined)
    }
  }
  const animations = streamed.flatMap((asset) => {
    const clips = asset.extension === 'ycd' ? read(asset).clips : undefined
    if (clips === undefined) return []
    return [clips.names.length === clips.count ? { dict: asset.name, clips: clips.names } : { dict: asset.name, count: clips.count, ...(clips.names.length > 0 ? { clips: clips.names } : {}) }]
  })
  const peds = streamed.filter((asset) => asset.extension === 'yft' && words.has(asset.name) && !clothing(asset.name)).map(({ name }) => name)

  pieces.sort((a, b) => a.ped.localeCompare(b.ped) || a.component - b.component || (a.drawable ?? a.local!) - (b.drawable ?? b.local!))
  problems.sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning') || a.rank - b.rank)
  const limit = order.all ? Infinity : LIMIT
  const note = [
    order.started ? '' : 'resource parada: números de roupa e qual arquivo vence calculados como se ela subisse por último',
    unnumbered ? `sem drawable: não se sabe quantas peças o jogo base tem no build ${order.build} (sv_enforceGameBuild no server.cfg: 2944, 3095, 3258, 3407 ou 3570)` : '',
  ].filter(Boolean).join('. ')
  const head = { resource: order.resource, state: order.started ? 'started' : 'stopped', ...(note === '' ? {} : { note }) }
  /** O mesmo problema em vários arquivos é um item só, com quantos são e alguns nomes: senão ele esconde os outros. */
  const report = (list: readonly (Problem & { rank: number })[]) => {
    const groups = new Map<string, (Problem & { rank: number })[]>()
    list.forEach((each, i) => {
      const key = order.all ? String(i) : `${each.severity}|${each.why}|${each.fix}`
      const group = groups.get(key)
      if (group === undefined) groups.set(key, [each])
      else group.push(each)
    })
    const items = [...groups.values()].map((group) => {
      const { rank, ...first } = group[0]!
      return group.length === 1 ? first : { ...first, times: group.length, also: group.slice(1, 4).map(({ file }) => file) }
    })
    return { problems: items.slice(0, limit), ...(items.length > limit ? { omitted_problems: items.length - limit } : {}) }
  }

  if (order.file !== undefined) {
    const wanted = order.file.replaceAll('\\', '/').toLowerCase()
    const match = (test: (asset: Asset) => boolean) => assets.filter(test)
    let found = match(({ path }) => path.toLowerCase() === wanted)
    if (found.length === 0) found = match(({ path }) => path.toLowerCase().endsWith(`/${wanted}`))
    if (found.length === 0) found = match(({ name }) => name === wanted)
    if (found.length !== 1) {
      throw new Error(found.length === 0 ? `não há o arquivo ${order.file} em ${order.resource}: passe o caminho dentro dela ou o nome` : `há ${found.length} com esse nome, passe o caminho: ${some(found.map(({ path }) => path), 8)}`)
    }
    const asset = found[0]!
    const content = read(asset)
    const textures = [
      ...(content.textures ?? []).map((texture) => ({ ...texture, from: undefined as string | undefined })),
      ...(content.models ?? []).flatMap((model) => [
        ...model.embedded.map((texture) => ({ ...texture, from: 'model' })),
        ...model.wants.filter((name) => !model.embedded.some((each) => each.name === name)).map((name) => {
          const dict = dictWith(asset, name)
          const known = dict && read(dict).textures?.find((each) => each.name === name)
          return { name, width: known?.width, height: known?.height, format: known?.format, mips: known?.mips, bytes: known?.bytes, from: dict ? pathOf(dict) : 'not_found' }
        }),
      ]),
    ].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
    const unique = [...new Map(textures.map((texture) => [`${texture.name}|${texture.from}`, texture])).values()]
    const modelOf = (model: Model) => ({
      size_m: model.size,
      lods: model.lods,
      ...(asset.extension === 'ydr' ? { collision: model.collision } : {}),
      ...(model.bones.length > 0 ? { bones: model.bones.length } : {}),
      ...(asset.extension === 'yft' && model.bones.some((bone) => WHEELS.test(bone))
        ? { wheels: model.bones.filter((bone) => WHEELS.test(bone)), ...(model.bones.some((bone) => DOORS.test(bone)) ? { doors: model.bones.filter((bone) => DOORS.test(bone)) } : {}), hi: everywhere(`${baseOf(asset)}_hi`, 'yft') }
        : {}),
    })
    const models = content.models ?? []
    const single = models.length === 1 ? models[0] : undefined
    const center = maps.find((map) => map.file === asset.path)
    return {
      ...head,
      file: asset.path,
      disk_mb: mb(asset.disk),
      ...(asset.virtual + asset.physical > 0 ? { virtual_mb: mb(asset.virtual), physical_mb: mb(asset.physical) } : {}),
      ...(single ? modelOf(single) : {}),
      ...(models.length > 1 ? { models: models.slice(0, limit).map(modelOf), ...(models.length > limit ? { omitted_models: models.length - limit } : {}) } : {}),
      ...(unique.length > 0 ? { textures: unique.slice(0, limit).map(({ bytes, ...texture }) => ({ ...texture, mb: bytes === undefined || bytes === 0 ? undefined : mb(bytes) })) } : {}),
      ...(unique.length > limit ? { omitted_textures: unique.length - limit } : {}),
      ...(center ? { center: center.center, entities: center.entities } : {}),
      ...(content.archetypes === undefined ? {} : { archetypes: content.archetypes }),
      ...(content.clips === undefined ? {} : { clips: content.clips.count, ...(content.clips.names.length > 0 ? { names: content.clips.names.slice(0, limit) } : {}) }),
      ...(typesOf.has(asset) ? { data_file: typesOf.get(asset)!.join(', ') } : {}),
      ...report(problems.filter((each) => each.file === asset.path || each.file === `${asset.name}.${asset.extension}`)),
    }
  }

  const counts: Record<string, number> = {}
  for (const { extension } of assets) if (BY_NAME.has(extension) || extension === 'meta') counts[extension] = (counts[extension] ?? 0) + 1
  const lists = {
    vehicles,
    props: drawables.map(({ name }) => name),
    peds,
    clothes: pieces,
    weapons: [...guns].map(([name, game]) => (game ? `${name} (replaces)` : name)),
    maps,
    animations,
  }
  const omitted = Object.fromEntries(Object.entries(lists).flatMap(([key, list]) => (list.length > limit ? [[key, list.length - limit]] : [])))
  const sum = (of: (asset: Asset) => number) => mb(assets.reduce((total, asset) => total + of(asset), 0))
  return {
    ...head,
    summary: {
      files: counts,
      disk_mb: sum(({ disk }) => disk),
      virtual_mb: sum(({ virtual }) => virtual),
      physical_mb: sum(({ physical }) => physical),
      ...Object.fromEntries(Object.entries(lists).flatMap(([key, list]) => (list.length > 0 ? [[key, list.slice(0, limit)]] : []))),
      ...(Object.keys(omitted).length > 0 ? { omitted } : {}),
    },
    ...report(problems),
  }
}
