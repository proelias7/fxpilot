import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf } from '../../engine/src/core/engine/world/entity.ts'
import { VehicleParts } from '../../engine/src/core/engine/world/vehicle.ts'
import { kept } from '../natives.ts'
import type { Playing } from './anims.ts'
import type { Field } from './field.ts'

type Values = Record<string, unknown>

/** O que o jogo conta de qualquer entidade, do que os scripts puseram nela. */
const ENTITY = ['visible', 'collision', 'frozen']
/** O que ele conta do corpo de um ped: o andar agachado, o cenário e se a arma está à mostra. */
const BODY = ['stealth', 'clipset', 'scenario', 'weaponHidden']
const CLOTHES = ['components', 'props', 'faceFeatures', 'hair', 'highlight', 'eyes', 'headBlend']
/** De um veículo, só não conta o que cada client tem para si: a dirigibilidade e os fluidos. */
const PARTS = Object.keys(new VehicleParts()).filter((name) => !['handling', 'fuelLevel', 'oilLevel'].includes(name))

/** A roupa e as partes de um veículo são muitas e mudam pouco: cada um tem a vez dele a cada tantos frames, uns 100 ms. */
const SELDOM = 6

type Group = ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>
const grouped = (value: unknown): value is Group => value instanceof Map || value instanceof Set

function same(a: unknown, b: Group): boolean {
  if (!grouped(a) || a.size !== b.size) return false
  for (const [key, value] of b.entries()) if (!a.has(key) || (a instanceof Map && a.get(key) !== value)) return false
  return true
}

/**
 * O que um client sabe das entidades que outro move. O motor leva pela rede dele só o lugar, a vida, o colete, a arma e o
 * banco; o resto que o jogo também conta (quem caiu, agachou, sumiu, a animação, a roupa, a pintura) vem daqui, da
 * entidade de quem é o dono. Assim as natives e a tela de todos leem a mesma coisa.
 */
export class Mirror {
  readonly #client: ResourceManager
  readonly #field: Field
  /** O que o dono de cada entidade tinha no último frame: como na rede do jogo, só vem o que mudou lá. */
  readonly #last = new WeakMap<ClientEntity, Values>()
  #frame = 0

  constructor(client: ResourceManager, field: Field) {
    this.#client = client
    this.#field = field
  }

  /** O começo de um frame, antes dos scripts. */
  turn(): void {
    this.#frame++
    let turn = 0
    for (const entity of this.#client.world!.entities) {
      if (entity.owner === undefined) continue
      const own = this.#field.own(entity)
      if (own === undefined) continue
      let last = this.#last.get(entity)
      const due = last === undefined || (this.#frame + turn++) % SELDOM === 0
      if (last === undefined) this.#last.set(entity, (last = {}))
      copy(last, ENTITY, own as never, entity as never)
      const type = entityTypeOf(entity.type)
      if (type === EntityType.vehicle && due) copy(last, PARTS, own.parts as never, entity.parts as never)
      if (type !== EntityType.ped) continue
      if (due) copy(last, CLOTHES, own.appearance as never, entity.appearance as never)
      this.#body(last, own, entity)
    }
  }

  #body(last: Values, own: ClientEntity, entity: ClientEntity): void {
    for (const key of BODY) changed(last, key, kept.get(own, key, undefined), (value) => kept.set(entity, key, value))
    // As horas são do relógio de cada client.
    const ahead = this.#client.time() - this.#field.clockOf(entity.owner!)
    changed(last, 'ragdoll', kept.get(own, 'ragdoll', 0), (until) => kept.set(entity, 'ragdoll', until + ahead))
    for (const slot of ['anim', 'secondaryAnim'] as const) {
      changed(last, slot, own[slot] as Playing | undefined, (anim) => (entity[slot] = anim && ({ ...anim, until: anim.until + ahead, start: anim.start + ahead } as Playing)))
    }
  }
}

function changed<T>(last: Values, key: string, value: T, take: (value: T) => void): void {
  if (key in last && last[key] === value) return
  last[key] = value
  take(value)
}

function copy(last: Values, keys: readonly string[], from: Values, to: Values): void {
  for (const key of keys) {
    const value = from[key]
    if (!grouped(value)) {
      changed(last, key, value, () => (to[key] = value))
      continue
    }
    if (same(last[key], value)) continue
    last[key] = value instanceof Map ? new Map(value) : new Set(value)
    const held = to[key] as Map<unknown, unknown> & Set<unknown>
    held.clear()
    for (const [name, item] of value.entries()) value instanceof Map ? held.set(name, item) : held.add(name)
  }
}
