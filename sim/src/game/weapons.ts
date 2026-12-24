import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { UNARMED } from '../../engine/src/core/engine/world/weapons.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import { callerOf, contextSetterOf, kept, quiet, setterOf } from '../natives.ts'
import { clipOf, clipOfComponent, hash, load, loaded, sharing, weaponOf } from './arsenal.ts'

/** Os tipos de dano na ordem dos números que GetWeaponDamageType dá. */
const DAMAGE = ['UNKNOWN', 'NONE', 'MELEE', 'BULLET', 'BULLET_RUBBER', 'EXPLOSIVE', 'FIRE', 'COLLISION', 'FALL', 'DROWN', 'ELECTRIC', 'BARBED_WIRE', 'FIRE_EXTINGUISHER', 'SMOKE', 'WATER_CANNON', 'TRANQUILIZER']

/** As natives de armas que o motor não tem: o que é cada uma, a munição por tipo e o pente. O tiro está em combat.ts. */
export function weapons(client: ResourceManager): void {
  const set = setterOf(client)
  const withContext = contextSetterOf(client)
  const world = client.world!
  const of = (handle: number) => world.byHandle(handle)
  const heldOf = (handle: number, weapon: number) => of(handle)?.weapons.get(weapon)

  set('IsWeaponValid', 'BOOL', 'Hash weapon', (weapon: number) => weaponOf(weapon) !== undefined)
  set('GetWeapontypeGroup', 'Hash', 'Hash weapon', (weapon: number) => hash(weaponOf(weapon)?.group ?? ''))
  set('GetWeapontypeModel', 'Hash', 'Hash weapon', (weapon: number) => hash(weaponOf(weapon)?.model ?? ''))
  set('GetWeaponDamageType', 'int', 'Hash weapon', (weapon: number) => Math.max(0, DAMAGE.indexOf(weaponOf(weapon)?.kind ?? '')))
  set('GetWeaponTimeBetweenShots', 'float', 'Hash weapon', (weapon: number) => (weaponOf(weapon)?.pause ?? 0) / 1000)
  set('GetWeaponClipSize', 'int', 'Hash weapon', (weapon: number) => weaponOf(weapon)?.clip ?? 0)
  set('GetWeaponComponentClipSize', 'int', 'Hash component', clipOfComponent)
  set('GetMaxAmmoInClip', 'int', 'Ped ped, Hash weapon, BOOL p2', (handle: number, weapon: number) => clipOf(heldOf(handle, weapon), weapon))
  set('GetWeaponTintCount', 'int', 'Hash weapon', (weapon: number) => (weaponOf(weapon)?.clip ? 8 : 0))
  set('DoesWeaponTakeWeaponComponent', 'BOOL', 'Hash weapon, Hash component', (weapon: number, component: number) => weaponOf(weapon)?.components.some((name) => hash(name) === component >>> 0) ?? false)
  set('IsPedArmed', 'BOOL', 'Ped ped, int kinds', (handle: number, kinds: number) => {
    const held = of(handle)?.weapon ?? UNARMED
    if (held === UNARMED || held === 0) return false
    // 1 são as brancas, 2 as que explodem e 4 as de fogo; uma arma que não se conhece vale por qualquer uma.
    const group = weaponOf(held)?.group
    return group === undefined || (kinds & (group === 'GROUP_MELEE' ? 1 : group === 'GROUP_THROWN' ? 2 : 4)) !== 0
  })
  set('IsPedCurrentWeaponSilenced', 'BOOL', 'Ped ped', (handle: number) => silenced(of(handle)))

  // Munição: o motor a guarda por arma; por tipo, é a das armas que a usam.
  const total = (handle: number, ammo: number) => Math.max(0, ...sharing(of(handle), ammo).map((held) => held.ammo))
  const fill = (handle: number, ammo: number, count: number) => {
    for (const held of sharing(of(handle), ammo)) held.ammo = Math.max(0, count)
  }
  for (const name of ['GetPedAmmoTypeFromWeapon', 'GetPedAmmoTypeFromWeapon_2']) set(name, 'Hash', 'Ped ped, Hash weapon', (_ped: number, weapon: number) => hash(weaponOf(weapon)?.ammo ?? ''))
  set('GetPedAmmoByType', 'int', 'Ped ped, Hash ammo', total)
  set('SetPedAmmoByType', 'void', 'Ped ped, Hash ammo, int count', fill)
  set('AddAmmoToPedByType', 'void', 'Ped ped, Hash ammo, int count', (handle: number, ammo: number, count: number) => fill(handle, ammo, total(handle, ammo) + count))
  set('GetMaxAmmo', 'BOOL', 'Ped ped, Hash weapon, int* most', (_ped: number, weapon: number, most: NativePointer<number>) => {
    most.set(weaponOf(weapon)?.most ?? 0)
    return weaponOf(weapon) !== undefined
  })
  set('GetAmmoInClip', 'BOOL', 'Ped ped, Hash weapon, int* ammo', (handle: number, weapon: number, ammo: NativePointer<number>) => {
    ammo.set(loaded(heldOf(handle, weapon), weapon))
    return heldOf(handle, weapon) !== undefined
  })
  const reload = (handle: number, weapon: number, ammo?: number) => {
    const held = heldOf(handle, weapon)
    if (held !== undefined) load(held, ammo)
    return held !== undefined
  }
  set('SetAmmoInClip', 'BOOL', 'Ped ped, Hash weapon, int ammo', reload)
  set('RefillAmmoInstantly', 'BOOL', 'Ped ped', (handle: number) => reload(handle, of(handle)?.weapon ?? 0))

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

/** Se a arma na mão de um ped tem silenciador. */
export function silenced(ped: ClientEntity | undefined): boolean {
  const on = ped?.weapons.get(ped.weapon)?.components
  return weaponOf(ped?.weapon ?? 0)?.components.some((name) => name.includes('_SUPP') && on?.has(hash(name))) ?? false
}
