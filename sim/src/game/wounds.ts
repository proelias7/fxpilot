import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import { pack } from '../../engine/src/core/engine/msgpack.ts'
import { type ClientEntity, PED_DEATH_HEALTH } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf } from '../../engine/src/core/engine/world/entity.ts'
import { apply } from '../../engine/src/core/engine/world/rotation.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import type { Vec3 } from '../geometry/rsc.ts'
import { vehicleBox, vehicleModel } from '../models.ts'
import { kept, setterOf } from '../natives.ts'
import { hash } from './arsenal.ts'
import type { Blow, Field } from './field.ts'
import { ragdolled } from './peds.ts'
import { DEFAULT_BOX, partOf, placeOfPart, TWO_WHEELS } from './vehicles.ts'

/** O que cada tipo de explosão do jogo tem de diferente: até onde vai, em metros, e quanto tira no meio dela. */
const [RADIUS, POWER] = [8, 280]
const WEAK: Record<number, readonly [radius: number, power: number]> = { 3: [3, 60], 11: [2, 20], 12: [2, 60], 14: [2, 40], 18: [2, 40], 30: [3, 60], 36: [2.5, 150] }
/** Os que só fazem fumaça, luz, água ou sujeira. */
const HARMLESS = new Set([13, 19, 20, 21, 22, 24, 35, 37, 38, 39])
/** Com que arma os scripts leem que alguém morreu, conforme o tipo. */
const BLAMED: Record<number, string> = { 0: 'WEAPON_GRENADE', 1: 'WEAPON_GRENADELAUNCHER', 2: 'WEAPON_STICKYBOMB', 3: 'WEAPON_MOLOTOV', 4: 'WEAPON_RPG', 36: 'WEAPON_RAILGUN' }

/** Os pneus: o número de cada um nas natives e a parte dele. */
const TYRES = [[0, 'wheel_lf'], [1, 'wheel_rf'], [4, 'wheel_lr'], [5, 'wheel_rr']] as const
/** Metros do meio da roda até onde uma bala a fura. */
const TYRE = 0.38
/** Quanto do dano de um golpe de mão um veículo sente. */
const DENT = 0.2

/** Se um ped está no chão: morto, ou caído sem controle do corpo, como fica quem os servidores mantêm desacordado. */
export const fallen = (ped: ClientEntity, now: number): boolean => ped.health < PED_DEATH_HEALTH || ragdolled(ped, now)

/** O raio de uma explosão, para desenhá-la. */
export const radiusOf = (type: number): number => (WEAK[type] ?? [RADIUS])[0]

/** O que um client sofre: só o dono de uma entidade tira a vida dela, com o que os scripts dele puseram contra isso. */
export class Wounds {
  readonly #client: ResourceManager
  readonly #field: Field
  /** Quanto do dano o player leva, de tiros e de golpes. */
  readonly #defence = { shot: 1, melee: 1 }

  constructor(client: ResourceManager, field: Field) {
    this.#client = client
    this.#field = field
    this.#natives()
  }

  /** Se algo pode ferir uma entidade daqui. */
  #open(victim: ClientEntity): boolean {
    const { playerPed, playerInvincible } = this.#client.world!
    return !kept.get(victim, 'invincible', false) && kept.get(victim, 'damageable', true) && !(victim === playerPed && playerInvincible)
  }

  /** Um golpe em alguém daqui. */
  suffer(victim: ClientEntity, by: ClientEntity | undefined, blow: Blow): void {
    const type = entityTypeOf(victim.type)
    if (!this.#open(victim) || (type === EntityType.ped && victim.health < PED_DEATH_HEALTH)) return
    const damage = blow.damage * (victim === this.#client.world!.playerPed ? this.#defence[blow.melee ? 'melee' : 'shot'] : 1)
    kept.set(victim, 'hurtWith', blow.weapon)
    kept.set(victim, 'hurtBy', by)
    const died = type === EntityType.ped ? this.#wound(victim, blow, damage) : this.#break(victim, blow, damage, type)
    this.#client.events.queue('entityDamaged', pack([victim.handle, by?.handle ?? 0, blow.weapon, damage]))
    this.#field.tell(this.#client, victim, by, blow, damage, died)
  }

  #wound(ped: ClientEntity, { bone, stuns }: Blow, damage: number): boolean {
    kept.set(ped, 'hurtBone', bone)
    const now = this.#client.time()
    if (stuns > 0) {
      const until = now + kept.get(ped, 'stunLasts', stuns)
      kept.set(ped, 'stunned', until)
      if (ped.vehicle === undefined && kept.get(ped, 'canRagdoll', true)) kept.set(ped, 'ragdoll', until)
    }
    const stopped = Math.min(ped.armour, Math.round(damage))
    ped.armour -= stopped
    const left = ped.health - (Math.round(damage) - stopped)
    // No jogo a vida de quem morre vai a zero.
    ped.health = left < PED_DEATH_HEALTH ? 0 : left
    return left < PED_DEATH_HEALTH
  }

  #break(entity: ClientEntity, { spot, melee }: Blow, damage: number, type: number): boolean {
    const lost = melee ? damage * DENT : damage
    const before = entity.health
    entity.health = Math.max(0, Math.round(before - lost))
    if (type !== EntityType.vehicle) return before > 0 && entity.health === 0
    const { parts } = entity
    parts.bodyHealth = Math.max(0, parts.bodyHealth - lost)
    const [, y0, , , y1] = vehicleBox(entity.model) ?? DEFAULT_BOX
    // O motor fica na frente, e numa moto, no meio.
    const bike = TWO_WHEELS.has(vehicleModel(entity.model)?.kind ?? 'CAR')
    if (!melee && (bike || spot[1] > y0 + (y1 - y0) * 0.68)) parts.engineHealth = Math.max(-4000, parts.engineHealth - lost * 0.5)
    if (parts.engineHealth <= 0) parts.engineOn = false
    if (!melee && parts.tyresCanBurst) {
      for (const [tyre, name] of TYRES) {
        const part = partOf(entity, name)
        if (part < 0) continue
        const [, y, z] = placeOfPart(entity, part)
        if (Math.hypot(spot[1] - y, spot[2] - z) < TYRE) parts.burstTyres.set(tyre, false)
      }
    }
    return before > 0 && entity.health === 0
  }

  /** Uma explosão, no que é daqui. `reaches` diz se nada do mapa protege um lugar dela. */
  burst(at: Vec3, type: number, scale: number, by: ClientEntity | undefined, reaches: (to: Vec3) => boolean): void {
    if (HARMLESS.has(type)) return
    const [radius, power] = WEAK[type] ?? [RADIUS, POWER]
    for (const victim of [...this.#client.world!.entities]) {
      if (victim.owner !== undefined || victim.attachedTo !== undefined) continue
      const box = entityTypeOf(victim.type) === EntityType.vehicle ? (vehicleBox(victim.model) ?? DEFAULT_BOX) : undefined
      const away = Math.max(0, Math.hypot(victim.x - at[0], victim.y - at[1], victim.z - at[2]) - (box ? (box[4] - box[1]) / 2 : 0.4))
      if (away >= radius || !reaches([victim.x, victim.y, victim.z])) continue
      const damage = power * scale * (1 - away / radius)
      if (damage < 1) continue
      this.suffer(victim, by, { weapon: hash(BLAMED[type] ?? 'WEAPON_EXPLOSION'), damage, head: false, component: 0, bone: 11816, melee: false, silenced: false, spot: [0, 0, 0], stuns: 0 })
      const now = this.#client.time()
      if (entityTypeOf(victim.type) === EntityType.ped && victim.vehicle === undefined && this.#open(victim) && kept.get(victim, 'canRagdoll', true)) kept.set(victim, 'ragdoll', now + 2000)
    }
  }

  #natives(): void {
    const world = this.#client.world!
    const set = setterOf(this.#client)
    const of = (handle: number) => world.byHandle(handle)
    const guard = (names: string[], key: 'shot' | 'melee') => {
      for (const name of names) {
        set(`Set${name}`, 'void', 'Player player, float modifier', (_player: number, value: number) => void (this.#defence[key] = Math.max(0, value)))
        set(`Get${name}`, 'float', 'Player player', () => this.#defence[key])
      }
    }
    guard(['PlayerWeaponDefenseModifier', 'PlayerWeaponDefenseModifier_2'], 'shot')
    guard(['PlayerMeleeWeaponDefenseModifier'], 'melee')

    set('GetPedLastDamageBone', 'BOOL', 'Ped ped, int* bone', (handle: number, bone: NativePointer<number>) => {
      const hurt = kept.get(of(handle), 'hurtBone', -1)
      if (hurt >= 0) bone.set(hurt)
      return hurt >= 0
    })
    set('ClearPedLastDamageBone', 'void', 'Ped ped', (handle: number) => kept.set(of(handle), 'hurtBone', -1))
    set('ClearPedLastWeaponDamage', 'void', 'Ped ped', (handle: number) => kept.set(of(handle), 'hurtWith', 0))
    set('IsPedBeingStunned', 'BOOL', 'Ped ped, int p1', (handle: number) => kept.get(of(handle), 'stunned', 0) > this.#client.time())
    set('SetPedMinGroundTimeForStungun', 'void', 'Ped ped, int time', (handle: number, time: number) => kept.set(of(handle), 'stunLasts', Math.max(0, time)))
    set('NetworkGetEntityKillerOfPlayer', 'Entity', 'Player player, Hash* weapon', (player: number, weapon: NativePointer<number>) => {
      const other = world.players.get(player)
      const ped = other === undefined ? world.playerPed : this.#field.own(world.pedOf(other.netId))
      if (ped === undefined || ped.health >= PED_DEATH_HEALTH) return 0
      weapon.set(kept.get(ped, 'hurtWith', 0))
      const by = kept.get<ClientEntity | undefined>(ped, 'hurtBy', undefined)
      return (by?.objectId === undefined ? by?.handle : world.byObjectId(by.objectId)?.handle) ?? 0
    })
  }
}

/** Um ponto do mundo nos eixos de uma entidade que está em `at` e girada por `m`: a inversa de uma rotação é a transposta. */
export function inside(at: Vec3, m: readonly number[], [x, y, z]: Vec3): Vec3 {
  const [dx, dy, dz] = [x - at[0], y - at[1], z - at[2]]
  return turned(m, dx, dy, dz)
}
export const turned = (m: readonly number[], x: number, y: number, z: number): Vec3 => apply([m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!], x, y, z)
