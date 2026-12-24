import { readFileSync } from 'node:fs'

import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { UNARMED } from '../../engine/src/core/engine/world/weapons.ts'
import { hashString } from '../../engine/src/core/natives/index.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import { merged, PerFolder } from '../folders.ts'
import { walk } from '../models.ts'
import { callerOf, contextSetterOf, kept, quiet, setterOf } from '../natives.ts'
import table from '../weapons.json'

const hash = (name: string) => (name === '' ? 0 : hashString(name) >>> 0)

interface Weapon {
  readonly group: string
  readonly model: string
  /** O tipo de munição dela, ou vazio para as que não usam. */
  readonly ammo: string
  readonly damage: string
  readonly clip: number
  readonly most: number
  readonly components: readonly string[]
}

/** Os tipos de dano na ordem dos números que GetWeaponDamageType dá. */
const DAMAGE = ['UNKNOWN', 'NONE', 'MELEE', 'BULLET', 'BULLET_RUBBER', 'EXPLOSIVE', 'FIRE', 'COLLISION', 'FALL', 'DROWN', 'ELECTRIC', 'BARBED_WIRE', 'FIRE_EXTINGUISHER', 'SMOKE', 'WATER_CANNON', 'TRANQUILIZER']

/** As armas do GTA V, com os dados de https://github.com/DurtyFree/gta-v-data-dumps. */
const WEAPONS = new Map<number, Weapon>()
for (const [name, row] of Object.entries(table as unknown as Record<string, [string, string, string, string, number, number, string[]]>)) {
  const [group, model, ammo, damage, clip, most, components] = row
  WEAPONS.set(hash(name), { group, model, ammo, damage, clip, most, components })
}

/** As que as resources iniciadas acrescentam. */
let added: ReadonlyMap<number, Weapon> = new Map()

/** As armas dos weapons.meta de uma resource. */
export const weaponMetas = new PerFolder((folder) => {
  const found = new Map<number, Weapon>()
  walk(folder, (path, file) => {
    if (!/weapon[^/\\]*\.meta$/i.test(file)) return
    for (const item of readFileSync(path, 'latin1').split(/<Item type="CWeaponInfo">/i).slice(1)) {
      const text = (key: string) => new RegExp(`<${key}[^>]*?(?:ref="([^"]*)"|>\\s*([^<\\s]*))`, 'i').exec(item)?.slice(1).find(Boolean) ?? ''
      const name = text('Name').toUpperCase()
      if (!/^(WEAPON|GADGET)_/.test(name) || WEAPONS.has(hash(name)) || found.has(hash(name))) continue
      found.set(hash(name), {
        group: text('Group'), model: text('Model'), ammo: text('AmmoInfo').replace(/^NULL$/i, ''), damage: text('DamageType').toUpperCase(),
        clip: Number(/<ClipSize value="(\d+)/i.exec(item)?.[1] ?? 0), most: 250,
        components: [...item.matchAll(/<Name>\s*(COMPONENT_\w+)/gi)].map(([, component]) => component!),
      })
    }
  })
  return found
})

/** As armas que o jogo tem a mais passam a ser as das resources destas pastas. */
export function learnWeapons(folders: readonly string[]): void {
  added = merged(weaponMetas.of(folders))
}

/** As natives de armas que o motor não tem: o que é cada uma, a munição por tipo e o pente. */
export function weapons(client: ResourceManager): void {
  const set = setterOf(client)
  const withContext = contextSetterOf(client)
  const world = client.world!
  const weaponOf = (weapon: number) => WEAPONS.get(weapon >>> 0) ?? added.get(weapon >>> 0)
  const of = (handle: number) => world.byHandle(handle)

  set('IsWeaponValid', 'BOOL', 'Hash weapon', (weapon: number) => weaponOf(weapon) !== undefined)
  set('GetWeapontypeGroup', 'Hash', 'Hash weapon', (weapon: number) => hash(weaponOf(weapon)?.group ?? ''))
  set('GetWeapontypeModel', 'Hash', 'Hash weapon', (weapon: number) => hash(weaponOf(weapon)?.model ?? ''))
  set('GetWeaponDamageType', 'int', 'Hash weapon', (weapon: number) => Math.max(0, DAMAGE.indexOf(weaponOf(weapon)?.damage ?? '')))
  set('GetWeaponClipSize', 'int', 'Hash weapon', (weapon: number) => weaponOf(weapon)?.clip ?? 0)
  set('GetMaxAmmoInClip', 'int', 'Ped ped, Hash weapon, BOOL p2', (_ped: number, weapon: number) => weaponOf(weapon)?.clip ?? 0)
  set('GetWeaponTintCount', 'int', 'Hash weapon', (weapon: number) => (weaponOf(weapon)?.clip ? 8 : 0))
  set('DoesWeaponTakeWeaponComponent', 'BOOL', 'Hash weapon, Hash component', (weapon: number, component: number) => weaponOf(weapon)?.components.some((name) => hash(name) === component >>> 0) ?? false)
  set('IsPedArmed', 'BOOL', 'Ped ped, int kinds', (handle: number, kinds: number) => {
    const held = of(handle)?.weapon ?? UNARMED
    if (held === UNARMED || held === 0) return false
    // 1 são as brancas, 2 as que explodem e 4 as de fogo; uma arma que não se conhece vale por qualquer uma.
    const group = weaponOf(held)?.group
    return group === undefined || (kinds & (group === 'GROUP_MELEE' ? 1 : group === 'GROUP_THROWN' ? 2 : 4)) !== 0
  })
  set('IsPedCurrentWeaponSilenced', 'BOOL', 'Ped ped', (handle: number) => {
    const held = of(handle)?.weapon ?? 0
    const on = of(handle)?.weapons.get(held)?.components
    return weaponOf(held)?.components.some((name) => name.includes('_SUPP') && on?.has(hash(name))) ?? false
  })

  // Munição: o motor a guarda por arma; por tipo, é a das armas que a usam.
  const using = (ped: ClientEntity | undefined, ammo: number) => [...(ped?.weapons ?? [])].filter(([weapon]) => hash(weaponOf(weapon)?.ammo ?? '') === ammo >>> 0).map(([, held]) => held)
  const total = (handle: number, ammo: number) => Math.max(0, ...using(of(handle), ammo).map((held) => held.ammo))
  const fill = (handle: number, ammo: number, count: number) => {
    for (const held of using(of(handle), ammo)) held.ammo = Math.max(0, count)
  }
  set('GetPedAmmoTypeFromWeapon', 'Hash', 'Ped ped, Hash weapon', (_ped: number, weapon: number) => hash(weaponOf(weapon)?.ammo ?? ''))
  set('GetPedAmmoByType', 'int', 'Ped ped, Hash ammo', total)
  set('SetPedAmmoByType', 'void', 'Ped ped, Hash ammo, int count', fill)
  set('AddAmmoToPedByType', 'void', 'Ped ped, Hash ammo, int count', (handle: number, ammo: number, count: number) => fill(handle, ammo, total(handle, ammo) + count))
  set('GetMaxAmmo', 'BOOL', 'Ped ped, Hash weapon, int* most', (_ped: number, weapon: number, most: NativePointer<number>) => {
    most.set(weaponOf(weapon)?.most ?? 0)
    return weaponOf(weapon) !== undefined
  })
  const loaded = (handle: number, weapon: number) => {
    const held = of(handle)?.weapons.get(weapon)
    return held === undefined ? 0 : Math.min(kept.get(of(handle), `clip:${weapon >>> 0}`, weaponOf(weapon)?.clip ?? Infinity), held.ammo)
  }
  set('GetAmmoInClip', 'BOOL', 'Ped ped, Hash weapon, int* ammo', (handle: number, weapon: number, ammo: NativePointer<number>) => {
    ammo.set(loaded(handle, weapon))
    return of(handle)?.weapons.has(weapon) ?? false
  })
  const load = (handle: number, weapon: number, ammo: number | undefined) => {
    kept.set(of(handle), `clip:${weapon >>> 0}`, ammo)
    return of(handle)?.weapons.has(weapon) ?? false
  }
  set('SetAmmoInClip', 'BOOL', 'Ped ped, Hash weapon, int ammo', load)
  for (const name of ['MakePedReload', 'RefillAmmoInstantly']) set(name, 'BOOL', 'Ped ped', (handle: number) => load(handle, of(handle)?.weapon ?? 0, undefined))
  set('IsPedWeaponReadyToShoot', 'BOOL', 'Ped ped', (handle: number) => loaded(handle, of(handle)?.weapon ?? 0) > 0)

  const give = callerOf(client, 'GiveWeaponToPed')
  withContext('GiveDelayedWeaponToPed', 'void', 'Ped ped, Hash weapon, int ammo, BOOL inHand', (ctx, ped, weapon, ammo, inHand) => give(ctx, ped, weapon, ammo, false, inHand))
  set('GetBestPedWeapon', 'Hash', 'Ped ped, BOOL anyAmmo', (handle: number) => [...(of(handle)?.weapons.keys() ?? [])].at(-1) ?? UNARMED)
  const create = callerOf(client, 'CreateObject')
  withContext('CreateWeaponObject', 'Object', 'Hash weapon, int ammo, float x, float y, float z, BOOL model, float scale, int p7, int p8, int p9', (ctx, weapon, _ammo, x, y, z) => {
    const model = hash(weaponOf(weapon)?.model ?? '')
    return model === 0 ? 0 : create(ctx, model, x, y, z, false, false, false)
  })
  set('SetPedWeaponLiveryColor', 'void', 'Ped ped, Hash weapon, Hash component, int colour', (handle: number, weapon: number, component: number, colour: number) => kept.set(of(handle), `livery:${weapon}:${component}`, colour))
  set('GetPedWeaponLiveryColor', 'int', 'Ped ped, Hash weapon, Hash component', (handle: number, weapon: number, component: number) => kept.get(of(handle), `livery:${weapon}:${component}`, -1))
  quiet(client, 'SetFlashLightKeepOnWhileMoving GetWeaponComponentVariantExtraComponentCount')
}
