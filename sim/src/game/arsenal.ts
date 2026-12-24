import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import type { PedWeapon } from '../../engine/src/core/engine/world/weapons.ts'
import { hashString } from '../../engine/src/core/natives/index.ts'
import clips from '../clips.json'
import { walk } from '../models.ts'
import table from '../weapons.json'

export const hash = (name: string) => (name === '' ? 0 : hashString(name) >>> 0)

/** Como uma arma acerta: bala, golpe, o que voa e explode, ou um jato que aqui não faz nada. */
type Fire = 'hit' | 'melee' | 'throw' | 'spray' | ''

/** Os números de combate de uma arma, os do weapons.meta. */
export interface Stats {
  readonly damage: number
  /** Milissegundos entre um tiro e outro, metros que ele alcança e quantas balas saem de cada vez. */
  readonly pause: number
  readonly range: number
  readonly bullets: number
  readonly fire: Fire
  /** Quantas vezes mais dói na cabeça: a de um player e a de um NPC, e até que distância. */
  readonly head: number
  readonly npcHead: number
  readonly headRange: number
  /** O mesmo para braços e pernas. */
  readonly limb: number
  /** De perto o dano é inteiro; de `near` a `far` metros ele cai até `fade` do que era. */
  readonly near: number
  readonly far: number
  readonly fade: number
  /** Meio ângulo do cone das balas que saem juntas, em radianos. */
  readonly spread: number
  /** O campo de visão da câmera com ela apontada, em graus. */
  readonly fov: number
}

export interface Weapon extends Stats {
  readonly group: string
  readonly model: string
  /** O tipo de munição dela, ou vazio para as que não usam. */
  readonly ammo: string
  readonly kind: string
  readonly clip: number
  readonly most: number
  readonly components: readonly string[]
}

type Row = [group: string, model: string, ammo: string, kind: string, clip: number, most: number, components: string[], stats?: [number, number, number, number, Fire, number, number, number, number, number, number, number, number, number]]

const NOTHING: Stats = { damage: 0, pause: 0, range: 0, bullets: 1, fire: '', head: 1, npcHead: 18, headRange: 40, limb: 0.8, near: 0, far: 0, fade: 1, spread: 0, fov: 45 }

/** As armas do GTA V, com os dados de https://github.com/DurtyFree/gta-v-data-dumps e dos weapons.meta do jogo. */
const WEAPONS = new Map<number, Weapon>()
for (const [name, row] of Object.entries(table as unknown as Record<string, Row>)) {
  const [group, model, ammo, kind, clip, most, components, stats] = row
  const [damage, pause, range, bullets, fire, head, npcHead, headRange, limb, near, far, fade, spread, fov] = stats ?? []
  const known = stats && ({ damage, pause, range, bullets, fire, head, npcHead, headRange, limb, near, far, fade, spread, fov } as Stats)
  WEAPONS.set(hash(name), { ...NOTHING, ...known, group, model, ammo, kind, clip, most, components })
}

/** Quantas balas cabem em cada componente que é um pente. */
const CLIPS = new Map(Object.entries(clips).map(([name, size]) => [hash(name), size]))

/** As armas das resources paradas, que só se leem quando alguém as usa: o arquivo e o pedaço dele em que cada uma está. */
const SHELF = new Map<number, readonly [path: string, from: number, to: number | undefined]>()

export function weaponOf(weapon: number): Weapon | undefined {
  const id = weapon >>> 0
  const stored = SHELF.get(id)
  if (stored !== undefined) {
    SHELF.delete(id)
    const [path, from, to] = stored
    learnWeapon(readFileSync(path, 'latin1').slice(from, to), false)
  }
  return WEAPONS.get(id)
}
export const clipOfComponent = (component: number): number => CLIPS.get(component >>> 0) ?? 0

const FIRES: Record<string, Fire> = { INSTANT_HIT: 'hit', DELAYED_HIT: 'hit', MELEE: 'melee', PROJECTILE: 'throw', VOLUMETRIC_PARTICLE: 'spray' }
/** Os números que um meta pode trocar, e o nome de cada um lá. */
const FIELDS: Partial<Record<keyof Stats, string>> = {
  damage: 'Damage', range: 'WeaponRange', bullets: 'BulletsInBatch', head: 'NetworkHeadShotPlayerDamageModifier', npcHead: 'HeadShotDamageModifierPlayer', headRange: 'MaxHeadShotDistancePlayer',
  limb: 'NetworkHitLimbsDamageModifier', near: 'DamageFallOffRangeMin', far: 'DamageFallOffRangeMax', fade: 'DamageFallOffModifier', spread: 'BatchSpread', fov: 'CameraFov',
}

const manifestOf = (folder: string): string => {
  try {
    return readFileSync(join(folder, 'fxmanifest.lua'), 'latin1')
  } catch {
    // Uma resource antiga, com __resource.lua.
    return ''
  }
}

/** Lê dos metas que as resources declaram as armas que elas acrescentam, e os números que elas trocam nas do jogo. */
export function learnWeapons(folders: readonly string[], stopped: readonly string[] = []): void {
  for (const folder of folders) {
    // Sem declarar, valem só as armas novas dela.
    const declared = /WEAPON(INFO_FILE|COMPONENTSINFO)/.test(manifestOf(folder))
    walk(folder, (path, file) => {
      if (!/weapon[^/\\]*\.meta$/i.test(file)) return
      const meta = readFileSync(path, 'latin1')
      learnClips(meta)
      for (const item of meta.split(/<Item type="CWeaponInfo">/i).slice(1)) learnWeapon(item, declared)
    })
  }
  SHELF.clear()
  for (const folder of stopped) shelve(folder)
}

/**
 * Guarda onde estão as armas novas de uma resource parada. O servidor de testes costuma deixar de fora o pacote de armas,
 * que é pesado, e os scripts dão as armas dele mesmo assim. São dezenas de MB: só o que o manifest declara, e só o nome.
 */
function shelve(folder: string): void {
  for (const [, kind, file] of manifestOf(folder).matchAll(/^\s*data_file\s*\(?\s*['"](WEAPONINFO_FILE\w*|WEAPONCOMPONENTSINFO_FILE)['"][\s()]*['"]([^'"]+)['"]/gim)) {
    for (const path of declaredFiles(folder, file!)) {
      let meta: string
      try {
        meta = readFileSync(path, 'latin1')
      } catch {
        continue
      }
      if (/COMPONENTS/i.test(kind!)) {
        learnClips(meta)
        continue
      }
      const items = [...meta.matchAll(/<Item type="CWeaponInfo">\s*<Name>\s*(\w+)/gi)]
      for (const [i, item] of items.entries()) {
        const id = hash(item[1]!.toUpperCase())
        if (!WEAPONS.has(id)) SHELF.set(id, [path, item.index, items[i + 1]?.index])
      }
    }
  }
}

/** Os arquivos de um caminho do manifest, que pode ter curingas. */
function declaredFiles(folder: string, file: string): string[] {
  if (!file.includes('*')) return [join(folder, file)]
  const parts = file.split(/(\*\*\/|\*)/).map((part) => (part === '**/' ? '(?:.*/)?' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
  const glob = new RegExp(`^${parts.join('')}$`, 'i')
  const found: string[] = []
  walk(folder, (path) => {
    if (glob.test(relative(folder, path).replaceAll('\\', '/'))) found.push(path)
  })
  return found
}

function learnClips(meta: string): void {
  for (const item of meta.split(/<Item type="CWeaponComponentClipInfo">/i).slice(1)) {
    const name = /<Name>\s*(\w+)/i.exec(item)?.[1]
    const size = Number(/<ClipSize value="(\d+)/i.exec(item)?.[1] ?? 0)
    if (name !== undefined && size > 0) CLIPS.set(hash(name), size)
  }
}

function learnWeapon(item: string, declared: boolean): void {
  const text = (key: string) => new RegExp(`<${key}\\b[^>]*?(?:ref="([^"]*)"|>\\s*([^<\\s]*))`, 'i').exec(item)?.slice(1).find(Boolean)
  const number = (key: string) => {
    const value = new RegExp(`<${key} value="([^"]+)`, 'i').exec(item)?.[1]
    return value === undefined || !Number.isFinite(Number(value)) ? undefined : Number(value)
  }
  const name = text('Name')?.toUpperCase() ?? ''
  if (!/^(WEAPON|GADGET)_/.test(name)) return
  const old = WEAPONS.get(hash(name))
  if (old !== undefined && !declared) return
  const stats = Object.fromEntries(Object.entries(FIELDS).flatMap(([key, field]) => (number(field) === undefined ? [] : [[key, number(field)]])))
  const pause = number('TimeBetweenShots')
  const components = [...item.matchAll(/<Name>\s*(COMPONENT_\w+)/gi)].map(([, component]) => component!)
  WEAPONS.set(hash(name), {
    ...NOTHING,
    most: 250,
    ...old,
    ...stats,
    ...(pause === undefined ? {} : { pause: Math.round(pause * 1000) }),
    fire: FIRES[text('FireType')?.toUpperCase() ?? ''] ?? old?.fire ?? '',
    group: text('Group') ?? old?.group ?? '',
    model: text('Model') ?? old?.model ?? '',
    ammo: (text('AmmoInfo') ?? old?.ammo ?? '').replace(/^NULL$/i, ''),
    kind: text('DamageType')?.toUpperCase() ?? old?.kind ?? '',
    clip: number('ClipSize') ?? old?.clip ?? 0,
    components: components.length > 0 ? components : (old?.components ?? []),
  })
}

/** Quantas balas há no pente de cada arma de um ped; sem valor, ele está cheio. */
const LOADED = new WeakMap<PedWeapon, number>()

/** Quantas balas cabem no pente de uma arma de um ped, com os componentes que ela tem. */
export function clipOf(held: PedWeapon | undefined, weapon: number): number {
  let size = 0
  for (const component of held?.components ?? []) size = Math.max(size, clipOfComponent(component))
  return size || (weaponOf(weapon)?.clip ?? 0)
}

/** Quantas balas há no pente de uma arma: as que não estão nele são o resto da munição, que com `endless` não acaba. */
export function loaded(held: PedWeapon | undefined, weapon: number, endless = false): number {
  if (held === undefined) return 0
  return Math.max(0, Math.min(LOADED.get(held) ?? Infinity, clipOf(held, weapon) || Infinity, endless ? Infinity : held.ammo))
}

/** Põe `count` balas no pente, ou o enche. */
export function load(held: PedWeapon, count?: number): void {
  if (count === undefined) LOADED.delete(held)
  else LOADED.set(held, Math.max(0, count))
}

/** As armas de um ped que usam o mesmo tipo de munição: ela é uma só para todas. */
export function sharing(ped: ClientEntity | undefined, ammo: number): PedWeapon[] {
  return ammo === 0 ? [] : [...(ped?.weapons ?? [])].filter(([weapon]) => hash(weaponOf(weapon)?.ammo ?? '') === ammo >>> 0).map(([, held]) => held)
}

/** Gasta uma bala da arma de um ped. */
export function spend(ped: ClientEntity, weapon: number, held: PedWeapon, keepAmmo: boolean, keepClip: boolean): void {
  if (!keepClip) load(held, loaded(held, weapon, keepAmmo) - 1)
  if (keepAmmo || keepClip) return
  const same = sharing(ped, hash(weaponOf(weapon)?.ammo ?? ''))
  for (const other of same.length === 0 ? [held] : same) other.ammo = Math.max(0, other.ammo - 1)
}
