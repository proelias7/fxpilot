import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import type { PedWeapon } from '../../engine/src/core/engine/world/weapons.ts'
import { hashString } from '../../engine/src/core/natives/index.ts'
import clips from '../clips.json' with { type: 'json' }
import { PerFolder } from '../folders.ts'
import { walk } from '../models.ts'
import table from '../weapons.json' with { type: 'json' }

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

/** As do jogo com o que as resources iniciadas acrescentam e trocam. */
let arsenal: ReadonlyMap<number, Weapon> = WEAPONS
let sizes: ReadonlyMap<number, number> = CLIPS

export const weaponOf = (weapon: number): Weapon | undefined => arsenal.get(weapon >>> 0)
export const clipOfComponent = (component: number): number => sizes.get(component >>> 0) ?? 0

const FIRES: Record<string, Fire> = { INSTANT_HIT: 'hit', DELAYED_HIT: 'hit', MELEE: 'melee', PROJECTILE: 'throw', VOLUMETRIC_PARTICLE: 'spray' }
/** Os números que um meta pode trocar, e o nome de cada um lá. */
const FIELDS: Partial<Record<keyof Weapon, string>> = {
  damage: 'Damage', range: 'WeaponRange', bullets: 'BulletsInBatch', head: 'NetworkHeadShotPlayerDamageModifier', npcHead: 'HeadShotDamageModifierPlayer', headRange: 'MaxHeadShotDistancePlayer',
  limb: 'NetworkHitLimbsDamageModifier', near: 'DamageFallOffRangeMin', far: 'DamageFallOffRangeMax', fade: 'DamageFallOffModifier', spread: 'BatchSpread', fov: 'CameraFov', clip: 'ClipSize',
}

/** O que os metas de uma resource dizem: de cada arma só o que está escrito nela, e o tamanho dos pentes. */
interface Pack {
  readonly weapons: (readonly [id: number, said: Partial<Weapon>, declared: boolean])[]
  readonly clips: Map<number, number>
}

/** Os metas de armas de uma resource: os que o manifest declara, como no jogo; sem nenhum, os que têm nome de um. */
export const weaponMetas = new PerFolder((folder): Pack => {
  const pack: Pack = { weapons: [], clips: new Map() }
  const read = (path: string, declared: boolean) => {
    let meta: string
    try {
      meta = readFileSync(path, 'latin1')
    } catch {
      // Um data_file de um arquivo que não existe.
      return
    }
    for (const item of meta.split(/<Item type="CWeaponComponentClipInfo">/i).slice(1)) {
      const name = /<Name>\s*(\w+)/i.exec(item)?.[1]
      const size = Number(/<ClipSize value="(\d+)/i.exec(item)?.[1] ?? 0)
      if (name !== undefined && size > 0) pack.clips.set(hash(name), size)
    }
    for (const item of meta.split(/<Item type="CWeaponInfo">/i).slice(1)) {
      const name = textOf(item, 'Name')?.toUpperCase() ?? ''
      if (/^(WEAPON|GADGET)_/.test(name)) pack.weapons.push([hash(name), saidOf(item), declared])
    }
  }
  const declared = declaredFiles(folder)
  for (const path of declared) read(path, true)
  if (declared.length === 0) walk(folder, (path, file) => /weapon[^/\\]*\.meta$/i.test(file) && read(path, false))
  return pack
})

/** Os arquivos de armas e de componentes que o manifest de uma resource declara, que podem ter curingas. */
function declaredFiles(folder: string): string[] {
  let manifest: string
  try {
    manifest = readFileSync(join(folder, 'fxmanifest.lua'), 'latin1')
  } catch {
    // Uma resource antiga, com __resource.lua.
    return []
  }
  const found: string[] = []
  for (const [, file] of manifest.matchAll(/^\s*data_file\s*\(?\s*['"](?:WEAPONINFO_FILE\w*|WEAPONCOMPONENTSINFO_FILE)['"][\s()]*['"]([^'"]+)['"]/gim)) {
    if (!file!.includes('*')) {
      found.push(join(folder, file!))
      continue
    }
    const parts = file!.split(/(\*\*\/|\*)/).map((part) => (part === '**/' ? '(?:.*/)?' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
    const glob = new RegExp(`^${parts.join('')}$`, 'i')
    walk(folder, (path) => {
      if (glob.test(relative(folder, path).replaceAll('\\', '/'))) found.push(path)
    })
  }
  return found
}

const textOf = (item: string, key: string) => new RegExp(`<${key}\\b[^>]*?(?:ref="([^"]*)"|>\\s*([^<\\s]*))`, 'i').exec(item)?.slice(1).find(Boolean)

function saidOf(item: string): Partial<Weapon> {
  const text = (key: string) => textOf(item, key)
  const number = (key: string) => {
    const value = new RegExp(`<${key} value="([^"]+)`, 'i').exec(item)?.[1]
    return value === undefined || !Number.isFinite(Number(value)) ? undefined : Number(value)
  }
  const pause = number('TimeBetweenShots')
  const components = [...item.matchAll(/<Name>\s*(COMPONENT_\w+)/gi)].map(([, component]) => component!)
  const said: { [K in keyof Weapon]?: Weapon[K] | undefined } = {
    ...Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, number(field)])),
    pause: pause === undefined ? undefined : Math.round(pause * 1000),
    fire: FIRES[text('FireType')?.toUpperCase() ?? ''],
    group: text('Group'),
    model: text('Model'),
    ammo: text('AmmoInfo')?.replace(/^NULL$/i, ''),
    kind: text('DamageType')?.toUpperCase(),
    components: components.length > 0 ? components : undefined,
  }
  return Object.fromEntries(Object.entries(said).filter(([, value]) => value !== undefined))
}

/**
 * Passam a valer as armas do jogo e as das resources destas pastas, as iniciadas. Um meta que o manifest declara também
 * troca os números de uma arma que já existe; um que não, só acrescenta.
 */
export function learnWeapons(folders: readonly string[]): void {
  const all = new Map(WEAPONS)
  const packs = weaponMetas.of(folders)
  for (const pack of packs) {
    for (const [id, said, declared] of pack.weapons) {
      const old = all.get(id)
      if (old === undefined || declared) all.set(id, { ...NOTHING, group: '', model: '', ammo: '', kind: '', clip: 0, most: 250, components: [], ...old, ...said })
    }
  }
  arsenal = all
  sizes = new Map([...CLIPS, ...packs.flatMap(({ clips }) => [...clips])])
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
