import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import { DEFAULT_GAME_BUILD, parseGameBuild } from '../../engine/src/core/engine/constraints.ts'
import { pack, type PackedValue } from '../../engine/src/core/engine/msgpack.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import type { Vec3 } from '../geometry/rsc.ts'
import type { Combat, Stance } from './combat.ts'

/** Um golpe em alguém: a arma, quanto ela tira antes do colete e onde pegou. */
export interface Blow {
  readonly weapon: number
  readonly damage: number
  readonly head: boolean
  readonly component: number
  readonly bone: number
  readonly melee: boolean
  readonly silenced: boolean
  /** Onde pegou, nos eixos de quem levou: num veículo, é o que diz se foi o motor ou um pneu. */
  readonly spot: Vec3
  /** Milissegundos no chão, para o choque. */
  readonly stuns: number
}

/** Um tiro ou uma explosão, para a tela de quem está perto. */
export interface Mark {
  readonly id: number
  readonly kind: 'shot' | 'blast'
  readonly from: Vec3
  readonly to: Vec3
  readonly at: number
  /** Se pegou em alguém, e o raio de uma explosão. */
  readonly hit: boolean
  readonly radius: number
}

export interface Side {
  readonly manager: ResourceManager
  readonly netId: number
  readonly combat: Combat
}

/** Por quanto tempo a tela ainda mostra um tiro e uma explosão, em ms. */
const SEEN = { shot: 160, blast: 700 } as const
/** De que build em diante o jogo pôs mais um valor antes do que diz se a vítima morreu. */
const GREW = [2060, 2189]

const bits = new DataView(new ArrayBuffer(4))
/** Um float como os scripts o recebem em gameEventTriggered: os bits dele num inteiro. */
function floatBits(value: number): number {
  bits.setFloat32(0, value)
  return bits.getInt32(0)
}

/**
 * O que passa de um client a outro numa luta. Como no jogo, quem atira diz em quem acertou, o servidor pode barrar
 * (weaponDamageEvent, explosionEvent), e quem é dono da vítima é que tira a vida dela e conta a todos.
 */
export class Field {
  readonly #server: ResourceManager
  readonly #sides: () => Iterable<Side>
  readonly #time: () => number
  readonly #owned = new WeakMap<ClientEntity, ClientEntity>()
  #marks: Mark[] = []
  #last = 0

  constructor(server: ResourceManager, sides: () => Iterable<Side>, time: () => number) {
    this.#server = server
    this.#sides = sides
    this.#time = time
  }

  /** A hora do servidor, a mesma para todos os clients. */
  get now(): number {
    return this.#time()
  }

  mark(kind: Mark['kind'], from: Vec3, to: Vec3, hit: boolean, radius = 0): void {
    this.#marks.push({ id: ++this.#last, kind, from, to, at: this.now, hit, radius })
    if (this.#marks.length > 200) this.#marks.shift()
  }

  /** Os tiros e as explosões que ainda aparecem. */
  marks(): readonly Mark[] {
    const { now } = this
    this.#marks = this.#marks.filter(({ kind, at }) => now - at < SEEN[kind])
    return this.#marks
  }

  /** A mesma entidade no client que a move, com o que os scripts de lá puseram nela. */
  own(entity: ClientEntity | undefined): ClientEntity | undefined {
    if (entity?.owner === undefined || entity.objectId === undefined) return entity
    const world = this.#side(entity.owner)?.manager.world
    const known = this.#owned.get(entity)
    // A procura olha todas as entidades do outro client, e o espelho pergunta por todas a cada frame.
    if (known?.objectId === entity.objectId && world?.byHandle(known.handle) === known) return known
    const own = world?.byObjectId(entity.objectId)
    if (own !== undefined) this.#owned.set(entity, own)
    return own
  }

  /** A hora do client de um player. */
  clockOf(netId: number): number {
    return this.#side(netId)?.manager.time() ?? 0
  }

  /** Como luta uma entidade que outro client move: só ele sabe. */
  stanceOf(entity: ClientEntity): Stance | undefined {
    const own = entity.owner === undefined ? undefined : this.own(entity)
    return own && this.#side(entity.owner!)!.combat.stanceOf(own)
  }

  #side(netId: number): Side | undefined {
    for (const side of this.#sides()) if (side.netId === netId) return side
    return undefined
  }

  #netIdOf(client: ResourceManager): number {
    for (const side of this.#sides()) if (side.manager === client) return side.netId
    return 0
  }

  /** Leva um golpe a uma vítima de outro client, se o servidor deixar. */
  hit(client: ResourceManager, victim: ClientEntity, by: ClientEntity | undefined, blow: Blow, kills: boolean): void {
    const { owner, objectId } = victim
    if (owner === undefined || objectId === undefined) return
    const sender = String(this.#netIdOf(client))
    const { weapon, damage, component, melee, silenced, spot } = blow
    const data = {
      damageType: melee ? 1 : 3, weaponType: weapon, overrideDefaultDamage: true, hitEntityWeapon: false, hitWeaponAmmoAttachment: false, silenced,
      damageFlags: 0, hasActionResult: false, actionResultName: 0, actionResultId: 0, f104: 0, weaponDamage: Math.round(damage), isNetTargetPos: false,
      localPosX: spot[0], localPosY: spot[1], localPosZ: spot[2], f112: false, damageTime: Math.round(this.now), willKill: kills, f120: 0, hasVehicleData: false, f112_1: 0,
      parentGlobalId: by?.objectId ?? 0, hitGlobalId: objectId, tyreIndex: 0, suspensionIndex: 0, hitComponent: component, f133: false, hasImpactDir: false,
      impactDirX: 0, impactDirY: 0, impactDirZ: 0, hitGlobalIds: [objectId],
    }
    this.#server.enqueue(() => {
      if (!this.#server.events.trigger('weaponDamageEvent', pack([sender, data] as PackedValue[]))) return
      const side = this.#side(owner)
      side?.manager.enqueue(() => {
        const world = side.manager.world!
        const found = world.byObjectId(objectId)
        if (found !== undefined && found.owner === undefined) side.combat.suffer(found, by?.objectId === undefined ? undefined : world.byObjectId(by.objectId), blow)
      })
    })
  }

  /** Conta a todos que conhecem a vítima o que ela levou, com os valores de CEventNetworkEntityDamage. */
  tell(owner: ResourceManager, victim: ClientEntity, by: ClientEntity | undefined, blow: Blow, damage: number, died: boolean): void {
    const [victimId, byId] = [victim.objectId, by?.objectId]
    const build = parseGameBuild(this.#server.console.variables.find('sv_enforceGameBuild')?.value ?? '') || DEFAULT_GAME_BUILD
    for (const { manager } of this.#sides()) {
      const world = manager.world!
      const known = manager === owner ? victim : victimId === undefined ? undefined : world.byObjectId(victimId)
      if (known === undefined) continue
      const from = manager === owner ? by : byId === undefined ? undefined : world.byObjectId(byId)
      const args = [
        known.handle, from?.handle ?? -1, floatBits(damage), ...GREW.filter((grown) => build >= grown).map(() => 0), died ? 1 : 0, blow.weapon | 0,
        0, 0, 0, blow.head ? 1 : 0, blow.melee ? 1 : 0, 0,
      ]
      manager.events.queue('gameEventTriggered', pack(['CEventNetworkEntityDamage', args]))
    }
  }

  /** Uma explosão que os outros também sentem, se o servidor deixar. */
  blast(client: ResourceManager, at: Vec3, type: number, scale: number, by: ClientEntity | undefined, seen: { readonly audible: boolean; readonly hidden: boolean; readonly shake: number }, radius: number): void {
    if (!seen.hidden) this.mark('blast', at, at, false, radius)
    const sender = this.#netIdOf(client)
    const data = {
      f186: 0, f208: 0, ownerNetId: by?.objectId ?? 0, f214: 0, explosionType: type, damageScale: scale, posX: at[0], posY: at[1], posZ: at[2], f242: false, f104: 0,
      cameraShake: seen.shake, isAudible: seen.audible, f189: false, isInvisible: seen.hidden, f126: false, f241: false, f243: false, f210: 0, unkX: 0, unkY: 0, unkZ: 1,
      f190: false, f191: false, f164: 0, posX224: 0, posY224: 0, posZ224: 0, f240: false, f218: 0, f216: false,
    }
    this.#server.enqueue(() => {
      if (!this.#server.events.trigger('explosionEvent', pack([String(sender), data] as PackedValue[]))) return
      for (const { manager, netId, combat } of this.#sides()) {
        if (netId === sender) continue
        manager.enqueue(() => combat.burst(at, type, scale, by?.objectId === undefined ? undefined : manager.world!.byObjectId(by.objectId)))
      }
    })
  }
}
