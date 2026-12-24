import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import { type ClientEntity, type ClientWorld, PED_DEATH_HEALTH } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf, NetObjType } from '../../engine/src/core/engine/world/entity.ts'
import { apply, fromHeading, type Matrix } from '../../engine/src/core/engine/world/rotation.ts'
import { type PedWeapon, UNARMED } from '../../engine/src/core/engine/world/weapons.ts'
import type { LuaVector } from '../../engine/src/core/lua/index.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import type { Vec3 } from '../geometry/rsc.ts'
import { vehicleBox, vehicleModel } from '../models.ts'
import { before, kept, quiet, setterOf, vector } from '../natives.ts'
import type { Scene } from '../scene.ts'
import { clipOf, hash, load, loaded, spend, type Weapon, weaponOf } from './arsenal.ts'
import type { Blow, Field, Mark } from './field.ts'
import { damageOf, hitBody, type Part, type Pose, scattered } from './hits.ts'
import { crouched, ragdolled } from './peds.ts'
import { DEFAULT_BOX, glassAt, placeOfSeat, TWO_WHEELS } from './vehicles.ts'
import { silenced } from './weapons.ts'
import { fallen, inside, radiusOf, turned, Wounds } from './wounds.ts'

/** Os controles do jogo: mirar, atirar e recarregar a pé; ao volante e de carona, mirar e atirar; e o golpe de mão. */
const [AIM, ATTACK, RELOAD] = [25, 24, 45]
const RIDING = { driver: { aim: 68, attack: 69 }, passenger: { aim: 91, attack: 92 } } as const
const MELEE = 142
/** Partes da tela que HideHudComponentThisFrame esconde: a munição e a mira. */
const [AMMO, RETICLE] = [2, 14]

/** Quanto se leva para recarregar cada grupo de arma, em ms. */
const RELOADS: Record<string, number> = {
  GROUP_PISTOL: 1500, GROUP_SMG: 2100, GROUP_RIFLE: 2200, GROUP_MG: 4500, GROUP_SHOTGUN: 3000, GROUP_SNIPER: 2600, GROUP_HEAVY: 3000, GROUP_STUNGUN: 5000, GROUP_THROWN: 600,
}
/** As munições que não acabam. */
const ENDLESS = new Set(['AMMO_STUNGUN', 'AMMO_RAYPISTOL'])
/** As armas que dá para usar dentro de um carro. */
const DRIVE_BY = new Set(['GROUP_PISTOL', 'GROUP_SMG', 'GROUP_STUNGUN'])
/** O que voa e o que faz quando chega: o tipo da explosão no jogo, os ms do pavio e os metros por segundo do voo. O resto só cai. */
const THROWN: Record<string, readonly [type: number, fuse: number, speed: number]> = {
  AMMO_RPG: [4, 0, 70], AMMO_HOMINGLAUNCHER: [4, 0, 70], AMMO_FIREWORK: [38, 0, 40], AMMO_GRENADELAUNCHER: [1, 1500, 40], AMMO_EMPLAUNCHER: [65, 0, 40],
  AMMO_GRENADE: [0, 2500, 18], AMMO_PIPEBOMB: [0, 2500, 18], AMMO_STICKYBOMB: [2, 3000, 18], AMMO_PROXMINE: [0, 3000, 18], AMMO_MOLOTOV: [3, 0, 18],
  AMMO_SMOKEGRENADE: [20, 1500, 18], AMMO_BZGAS: [21, 1500, 18], AMMO_FLARE: [22, 0, 18], AMMO_FLAREGUN: [22, 0, 60], AMMO_SNOWBALL: [39, 0, 22],
}
/** Até onde um braço joga, em metros, e a partir de quantos metros por segundo algo é lançado, e não jogado. */
const [ARM, LAUNCHED] = [28, 30]
/** Milissegundos no chão de quem leva um choque. */
const SHOCK = 4000
/** Um golpe de mão: até onde, em metros, quanto tira sem arma, e de quanto em quanto tempo, em ms. */
const [REACH, FIST, SWING] = [1.7, 10, 650]
/** Quanto a arma fica apontada depois de um tiro sem mirar, em ms, e o desvio dele, em radianos. */
const [RAISED, HIP] = [700, 0.02]
/** Até onde quem não é player atira, e até onde ele se afasta de quem persegue. */
const SIGHT = 45
/** De quanto em quanto quem persegue refaz o caminho, em ms, e o desvio do tiro que erra, em radianos. */
const [AGAIN, ASTRAY] = [700, 0.09]
/** Por quanto tempo o acerto fica marcado na mira, em ms, e o tempo em que uma explosão ainda conta como ativa. */
const [MARKED, LASTING] = [250, 1500]
/** Por quantos ms um tiro ou um golpe de mão ainda mexe no boneco, e até onde os tiros aparecem, em metros. */
const [FLASH, SEEN] = [400, 150]
/** De onde a bala sai, a partir da origem do ped, com a arma apontada para a frente, e a altura do ombro. */
const MUZZLE: Vec3 = [0.12, 0.64, 0.45]
const SHOULDER = 0.41

/** Como alguém está lutando, para os scripts e para o desenho. */
export interface Stance {
  /** Para cima ou para baixo, em graus, a arma apontada; sem valor, ela está abaixada. */
  readonly aim: number | undefined
  readonly reloading: boolean
  /** Quando foram o último tiro e o último golpe de mão, na hora do servidor. */
  readonly shotAt: number
  readonly struckAt: number
}

class Fighter {
  next = 0
  shotAt = -Infinity
  struckAt = -Infinity
  aim = 0
  aimedUntil = -Infinity
  reload: { readonly weapon: number; readonly until: number } | undefined
  impact: Vec3 | undefined
}

/** O que um NPC, ou um player por um script, faz com a arma. */
interface Order {
  readonly kind: 'aim' | 'shoot' | 'combat'
  readonly task: number
  readonly target: () => ClientEntity | Vec3 | undefined
  readonly until: number
  routed: number
}

interface Struck {
  readonly point: Vec3
  readonly distance: number
  readonly entity: ClientEntity | undefined
  readonly part: Part
  readonly component: number
  readonly bone: number
  readonly spot: Vec3
}

/** O que a luta precisa de quem dá corpo ao mundo. */
export interface Arena {
  readonly scene: Scene
  readonly field: Field
  /** O que uma reta acerta primeiro no mapa, num veículo ou num objeto, fora o que `skip` diz. */
  solid(from: Vec3, to: Vec3, skip: (entity: ClientEntity) => boolean): { readonly point: Vec3; readonly distance: number; readonly entity: ClientEntity | undefined } | undefined
  /** Onde a tela deste client mostra uma entidade. */
  place(entity: ClientEntity): Vec3
  goTo(ped: ClientEntity, to: Vec3, pace: number): void
  walking(ped: ClientEntity): boolean
  stop(ped: ClientEntity): void
  note(text: string): void
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const unit = (a: Vec3): Vec3 => add([0, 0, 0], a, 1 / (Math.hypot(...a) || 1))
const pitchOf = (d: Vec3) => (Math.atan2(d[2], Math.hypot(d[0], d[1])) * 180) / Math.PI
const isPed = (entity: ClientEntity) => entityTypeOf(entity.type) === EntityType.ped
const alive = (ped: ClientEntity) => ped.health >= PED_DEATH_HEALTH

/**
 * As armas na mão de um client: mirar, atirar, recarregar e bater, com as teclas do player ou por uma task de NPC. Quem
 * leva o tiro sofre no client dele (field.ts, wounds.ts).
 */
export class Combat {
  readonly wounds: Wounds
  readonly #client: ResourceManager
  readonly #world: ClientWorld
  readonly #arena: Arena
  readonly #field: Field
  readonly #fighters = new WeakMap<ClientEntity, Fighter>()
  readonly #orders = new Map<ClientEntity, Order>()
  #flying: { readonly at: Vec3; readonly when: number; readonly type: number; readonly by: ClientEntity }[] = []
  #blasts: { readonly at: Vec3; readonly type: number; readonly when: number }[] = []
  /** A hora deste frame e a do anterior. */
  #now = 0
  #before = 0
  /** DisablePlayerFiring e os multiplicadores de um frame só valem para o seguinte. */
  #hushed = false
  readonly #thisFrame = new Map<number, number>()
  readonly #always = new Map<number, number>()
  readonly #power = { shot: 1, melee: 1, npcShot: 1, npcMelee: 1 }
  /** Se um player pode ferir outro: no jogo, só depois que um script deixa. */
  #friendly = false
  #warned = false
  #reloads = true
  #swaps = true
  #driveBy = true
  /** Se o player mira agora, e em quem. */
  #aiming = false
  #target: ClientEntity | undefined
  #hitAt = -Infinity
  /** O que os scripts escondem da tela neste frame e no anterior, e onde eles puseram cada parte dela, em frações da tela. */
  #hid = new Set<number>()
  #wasHid = new Set<number>()
  readonly #moved = new Map<number, readonly [x: number, y: number]>()
  /** DisplayHud: sem o HUD do jogo não há munição nem mira. */
  hud = true

  constructor(client: ResourceManager, arena: Arena) {
    this.#client = client
    this.#world = client.world!
    this.#arena = arena
    this.#field = arena.field
    this.wounds = new Wounds(client, arena.field)
    this.#natives()
  }

  suffer(victim: ClientEntity, by: ClientEntity | undefined, blow: Blow): void {
    this.wounds.suffer(victim, by, blow)
  }

  /** Uma explosão perto do que é deste client. */
  burst(at: Vec3, type: number, scale: number, by: ClientEntity | undefined): void {
    this.#blasts.push({ at, type, when: this.#field.now })
    const from: Vec3 = [at[0], at[1], at[2] + 0.4]
    // Só o mapa protege: atrás de um carro ela ainda chega.
    this.wounds.burst(at, type, scale, by, (to) => this.#arena.solid(from, to, () => true) === undefined)
  }

  /** Se o player está com a arma apontada: ele anda devagar, virado para onde a câmera olha. */
  get aiming(): boolean {
    return this.#raised(this.#world.playerPed) && this.#world.playerPed.vehicle === undefined && !this.#orders.has(this.#world.playerPed)
  }

  /** O hash da task de luta que um ped está fazendo. */
  task(ped: ClientEntity): number | undefined {
    return this.#orders.get(ped)?.task
  }

  stanceOf(ped: ClientEntity): Stance | undefined {
    if (ped.owner !== undefined) return this.#field.stanceOf(ped)
    const fighter = this.#fighters.get(ped)
    return fighter && { aim: this.#raised(ped) ? fighter.aim : undefined, reloading: fighter.reload !== undefined, shotAt: fighter.shotAt, struckAt: fighter.struckAt }
  }

  /** HideHudAndRadarThisFrame: a munição e a mira também somem. */
  hide(): void {
    this.#hid.add(AMMO).add(RETICLE)
  }

  /** A arma na mão de um ped e o que ele faz com ela, para o desenho: há quantos ms foram o último tiro e o último golpe, se ainda aparecem. */
  look(ped: ClientEntity): object {
    const stance = this.stanceOf(ped)
    const weapon = kept.get(ped, 'weaponHidden', false) ? undefined : weaponOf(ped.weapon)
    const since = (name: string, at = -Infinity) => (this.#field.now - at > FLASH ? {} : { [name]: Math.max(0, Math.round(this.#field.now - at)) })
    return {
      ...(weapon === undefined || weapon.model === '' ? {} : { weapon: { group: weapon.group, model: weapon.model } }),
      ...(stance?.aim === undefined ? {} : { aim: Math.round(stance.aim * 10) / 10 }),
      ...(stance?.reloading ? { reloading: true } : {}),
      ...since('shot', stance?.shotAt),
      ...since('struck', stance?.struckAt),
    }
  }

  /** Os tiros e as explosões por perto, e o que a tela mostra por cima do mundo. */
  describe() {
    const { x, y, z } = this.#world.playerPed
    const near = ({ from, to }: Mark) => [from, to].some((at) => Math.hypot(...minus(at, [x, y, z])) < SEEN)
    return { marks: this.#field.marks().filter(near).map(({ at, ...mark }) => ({ ...mark, age: Math.max(0, Math.round(this.#field.now - at)) })), sights: this.#sights() }
  }

  /** A mira, o acerto e a munição. */
  #sights() {
    const ped = this.#world.playerPed
    const weapon = weaponOf(ped.weapon)
    const held = ped.weapons.get(ped.weapon)
    // Muitos servidores não escondem o HUD do jogo a cada frame: o põem uma vez longe, fora da tela.
    const hidden = (part: number) => !this.hud || this.#hid.has(part) || this.#wasHid.has(part) || this.#moved.get(part)?.some((at) => Math.abs(at) >= 1) === true
    if (weapon === undefined || held === undefined || !alive(ped) || weapon.clip === 0) return undefined
    const clip = loaded(held, ped.weapon, this.#endless(ped, weapon))
    return {
      reticle: this.#raised(ped) && !hidden(RETICLE),
      hit: this.#now - this.#hitAt < MARKED,
      reloading: this.#fighters.get(ped)?.reload !== undefined,
      ammo: hidden(AMMO) ? undefined : ENDLESS.has(weapon.ammo) ? ([clip] as const) : ([clip, Math.max(0, held.ammo - clip)] as const),
    }
  }

  /** O começo de um frame. `free` diz se as teclas são do player: fora do menu e sem estar na porta de um carro. */
  turn(free: boolean): void {
    this.#before = this.#now
    this.#now = this.#field.now
    this.#wasHid = this.#hid
    this.#hid = new Set()
    this.#player(free)
    for (const [ped, order] of this.#orders) if (!this.#obey(ped, order)) this.#drop(ped)
    this.#land()
    this.#hushed = false
    this.#thisFrame.clear()
  }

  /** O fim de um frame: as teclas de andar viram o ped, e quem mira olha para onde a câmera olha. */
  face(): void {
    if (this.aiming) this.#world.playerPed.rotation = fromHeading(this.#arena.scene.heading)
  }

  #fighter(ped: ClientEntity): Fighter {
    let fighter = this.#fighters.get(ped)
    if (fighter === undefined) this.#fighters.set(ped, (fighter = new Fighter()))
    return fighter
  }

  #raised(ped: ClientEntity): boolean {
    return (this.#fighters.get(ped)?.aimedUntil ?? -Infinity) >= this.#now && alive(ped)
  }

  /** Se alguém atirou no frame que os scripts veem agora. */
  #shooting(ped: ClientEntity | undefined): boolean {
    const at = (ped && this.stanceOf(ped))?.shotAt ?? -Infinity
    return at > this.#before && at <= this.#now
  }

  #drop(ped: ClientEntity): void {
    if (this.#orders.delete(ped)) this.#arena.stop(ped)
  }

  // As teclas do player.
  #player(free: boolean): void {
    const ped = this.#world.playerPed
    const { input } = this.#world
    const { scene } = this.#arena
    const weapon = weaponOf(ped.weapon)
    const fighter = this.#fighter(ped)
    const riding = ped.vehicle === undefined ? undefined : RIDING[ped.seat === -1 ? 'driver' : 'passenger']
    const able = free && this.#world.playerControl && alive(ped) && !ragdolled(ped, this.#client.time()) && (riding === undefined || (this.#driveBy && DRIVE_BY.has(weapon?.group ?? '')))
    const gun = weapon !== undefined && ['hit', 'throw', 'spray'].includes(weapon.fire) && ped.weapons.has(ped.weapon)
    this.#aiming = able && gun && input.pressed(riding?.aim ?? AIM, false)
    const firing = able && !this.#hushed && input.pressed(riding?.attack ?? ATTACK, false)
    if (this.#aiming || (gun && firing)) {
      fighter.aimedUntil = this.#now + (this.#aiming ? 0 : RAISED)
      const { rotation } = scene.eye
      fighter.aim = pitchOf([rotation[1]!, rotation[4]!, rotation[7]!])
      if (riding === undefined) ped.rotation = fromHeading(scene.heading)
    }
    scene.zoomed = this.#aiming && riding === undefined ? (weapon!.group === 'GROUP_SNIPER' ? 20 : weapon!.fov) : undefined
    const sight = this.#raised(ped) ? this.#sight(ped, weapon) : undefined
    this.#target = this.#aiming ? sight?.entity : undefined
    this.#reload(ped, able && gun && input.justPressed(RELOAD, false), this.#reloads)
    if (!firing || this.#now < fighter.next) return
    if (gun) this.#fire(ped, weapon, sight!.point, this.#aiming ? 0 : HIP)
    else if ((weapon === undefined || weapon.fire === 'melee') && riding === undefined && input.enabled(MELEE) && input.justPressed(ATTACK, false)) this.#strike(ped)
  }

  /** Para onde a câmera aponta: o primeiro em que uma bala pegaria, do player em diante. */
  #sight(ped: ClientEntity, weapon: Weapon | undefined): Struck {
    const { eye } = this.#arena.scene
    const m = eye.rotation
    const ahead: Vec3 = [m[1]!, m[4]!, m[7]!]
    // O que está entre a câmera e o player não é alvo.
    const past = Math.max(0, (ped.x - eye.x) * ahead[0] + (ped.y - eye.y) * ahead[1] + (ped.z - eye.z) * ahead[2]) + 0.3
    const from = add([eye.x, eye.y, eye.z], ahead, past)
    return this.#trace(from, ahead, weapon?.range || 100, ped)
  }

  /** Troca o pente: com a tecla ou uma native, ou sozinha, quando ele acaba. */
  #reload(ped: ClientEntity, asked: boolean, alone: boolean): void {
    const fighter = this.#fighter(ped)
    const held = ped.weapons.get(ped.weapon)
    if (fighter.reload !== undefined) {
      if (fighter.reload.weapon !== ped.weapon || held === undefined || !alive(ped)) fighter.reload = undefined
      else if (fighter.reload.until <= this.#now) {
        fighter.reload = undefined
        load(held)
      }
      return
    }
    const weapon = weaponOf(ped.weapon)
    if (held === undefined || weapon === undefined) return
    const endless = this.#endless(ped, weapon)
    const [size, left] = [clipOf(held, ped.weapon), loaded(held, ped.weapon, endless)]
    const more = left < size && (endless || held.ammo > left)
    // Quem ainda puxa a última cápsula não começa a trocar o pente.
    if (!more || !(asked || (alone && left === 0 && this.#now >= fighter.next))) return
    fighter.reload = { weapon: ped.weapon, until: this.#now + (RELOADS[weapon.group] ?? 2000) }
  }

  #endless(ped: ClientEntity, weapon: Weapon): boolean {
    return ENDLESS.has(weapon.ammo) || weapon.ammo === '' || kept.get(ped, 'endless', false) || kept.get(ped, 'endlessClip', false)
  }

  /** Puxa o gatilho: gasta a bala e a manda para `target`. */
  #fire(ped: ClientEntity, weapon: Weapon, target: Vec3, astray: number): void {
    const fighter = this.#fighter(ped)
    const held = ped.weapons.get(ped.weapon)
    if (held === undefined || fighter.reload !== undefined || weapon.fire === 'spray') return
    if (!this.#feed(ped, weapon, held)) return
    fighter.next = this.#now + Math.max(50, weapon.pause)
    fighter.shotAt = this.#now
    const muzzle = this.#muzzle(ped)
    const ahead = unit(minus(target, muzzle))
    if (weapon.fire === 'throw') return this.#throw(ped, weapon, muzzle, target)
    this.#shoot(ped, ped.weapon, weapon, muzzle, scattered(ahead, astray), undefined)
  }

  /** Tira uma bala do pente; false se não há nenhuma. */
  #feed(ped: ClientEntity, weapon: Weapon, held: PedWeapon): boolean {
    const endless = this.#endless(ped, weapon)
    if (loaded(held, ped.weapon, endless) <= 0) {
      if (held.ammo <= 0 && !endless && ped === this.#world.playerPed && this.#swaps) ped.weapon = [...ped.weapons].reverse().find(([, { ammo }]) => ammo > 0)?.[0] ?? UNARMED
      return false
    }
    spend(ped, ped.weapon, held, endless, kept.get(ped, 'endlessClip', false))
    return true
  }

  #muzzle(ped: ClientEntity): Vec3 {
    const body = this.#bodyOf(ped)
    // Os braços giram em volta do ombro até a altura para onde a arma aponta, como o boneco os desenha (page/weapon.js).
    const up = (this.#fighter(ped).aim * Math.PI) / 180
    const [low, over] = [body.pose === 'low', MUZZLE[2] - SHOULDER]
    const [x, y, z] = apply(body.rotation, MUZZLE[0], MUZZLE[1] * Math.cos(up) - over * Math.sin(up) + (low ? 0.17 : 0), SHOULDER + MUZZLE[1] * Math.sin(up) + over * Math.cos(up) - (low ? 0.31 : 0))
    return add(body.at, [x, y, z])
  }

  /** Os disparos de uma arma, de `from` para `ahead`: uma espingarda solta vários de uma vez. */
  #shoot(by: ClientEntity | undefined, hashed: number, weapon: Weapon, from: Vec3, ahead: Vec3, damage: number | undefined, ignore?: ClientEntity): void {
    const player = by === this.#world.playerPed
    const power = (player ? this.#power.shot : this.#power.npcShot) * (this.#thisFrame.get(hashed) ?? this.#always.get(hashed) ?? 1)
    const victims = new Map<ClientEntity, { damage: number; struck: Struck }>()
    for (let i = 0; i < Math.max(1, weapon.bullets); i++) {
      const way = weapon.bullets > 1 ? scattered(ahead, weapon.spread) : ahead
      const struck = this.#trace(from, way, weapon.range || 100, by, ignore)
      const { entity } = struck
      this.#field.mark('shot', from, struck.point, entity !== undefined && isPed(entity))
      if (by !== undefined && i === 0) this.#fighter(by).impact = struck.point
      if (entity === undefined) continue
      const own = this.#field.own(entity) ?? entity
      const critical = kept.get(own, 'critical', true) && !own.configFlags.has(2)
      const each = damage ?? damageOf(weapon, struck.distance, struck.part, isPed(entity) && entity.type === NetObjType.player, critical)
      const known = victims.get(entity)
      victims.set(entity, { damage: (known?.damage ?? 0) + each * power, struck: known?.struck.part === 'head' ? known.struck : struck })
    }
    for (const [victim, { damage, struck }] of victims) {
      this.#strikeAt(victim, by, { weapon: hashed, damage, head: struck.part === 'head', component: struck.component, bone: struck.bone, melee: false, silenced: silenced(by), spot: struck.spot, stuns: weapon.kind === 'ELECTRIC' ? SHOCK : 0 })
    }
  }

  /** Leva um golpe a quem é daqui ou de outro client. */
  #strikeAt(victim: ClientEntity, by: ClientEntity | undefined, blow: Blow): void {
    const player = by === this.#world.playerPed
    if (player && victim.type === NetObjType.player && victim !== by && !(kept.get(by, 'attacksFriends', undefined) ?? this.#friendly)) {
      if (!this.#warned) this.#arena.note('a shot of a player hit another player and did no damage: no script allowed it here, as in the game, where NetworkSetFriendlyFireOption(true) and SetCanAttackFriendly(ped, true, false) do.')
      this.#warned = true
      return
    }
    if (player && (isPed(victim) ? alive(victim) : entityTypeOf(victim.type) === EntityType.vehicle)) this.#hitAt = this.#now
    if (victim.owner === undefined) this.suffer(victim, by, blow)
    else this.#field.hit(this.#client, victim, by, blow, isPed(victim) && victim.health + victim.armour - blow.damage < PED_DEATH_HEALTH)
  }

  /** O que é jogado ou lançado: chega, e o pavio decide quando explode. */
  #throw(ped: ClientEntity, weapon: Weapon, from: Vec3, target: Vec3): void {
    const [type, fuse, speed] = THROWN[weapon.ammo] ?? [undefined, 0, 18]
    const far = Math.hypot(...minus(target, from))
    let at = target
    if (speed < LAUNCHED && far > ARM) {
      // O braço não chega até lá: cai no chão, no caminho.
      const short = add(from, minus(target, from), ARM / far)
      at = this.#arena.solid(short, add(short, [0, 0, -30]), (entity) => entity === ped)?.point ?? [short[0], short[1], ped.z - 1]
    }
    this.#fighter(ped).impact = at
    if (speed >= LAUNCHED) this.#field.mark('shot', from, at, false)
    if (type !== undefined) this.#flying.push({ at, type, by: ped, when: this.#now + Math.max(fuse, (Math.min(far, speed < LAUNCHED ? ARM : far) / speed) * 1000) })
  }

  #land(): void {
    const due = this.#flying.filter(({ when }) => when <= this.#now)
    if (due.length > 0) this.#flying = this.#flying.filter(({ when }) => when > this.#now)
    for (const { at, type, by } of due) this.#explode(at, type, 1, by, { audible: true, hidden: false, shake: 1 })
    if (this.#blasts.length > 0) this.#blasts = this.#blasts.filter(({ when }) => this.#now - when < LASTING)
  }

  #explode(at: Vec3, type: number, scale: number, by: ClientEntity | undefined, seen: { readonly audible: boolean; readonly hidden: boolean; readonly shake: number }): void {
    this.burst(at, type, scale, by)
    this.#field.blast(this.#client, at, type, scale, by, seen, radiusOf(type))
  }

  /** Um golpe de mão ou de arma branca em quem está na frente. */
  #strike(ped: ClientEntity, chosen?: ClientEntity): void {
    const fighter = this.#fighter(ped)
    const weapon = weaponOf(ped.weapon)
    fighter.next = this.#now + Math.max(SWING, weapon?.pause ?? 0)
    fighter.struckAt = this.#now
    const [fx, fy] = [ped.rotation[1]!, ped.rotation[4]!]
    let victim = chosen
    let nearest = REACH
    for (const entity of chosen === undefined ? this.#world.entities : []) {
      if (entity === ped || entity.vehicle !== undefined || !entity.collision || entityTypeOf(entity.type) === EntityType.object) continue
      const [dx, dy, dz] = minus(this.#arena.place(entity), [ped.x, ped.y, ped.z])
      const box = isPed(entity) ? undefined : (vehicleBox(entity.model) ?? DEFAULT_BOX)
      const flat = Math.hypot(dx, dy)
      const away = flat - (box ? Math.min(box[3], box[4]) : 0)
      if (away >= nearest || Math.abs(dz) > 1.6 || (box === undefined && flat > 0.3 && (dx * fx + dy * fy) / flat < 0.5)) continue
      nearest = away
      victim = entity
    }
    if (victim === undefined) return
    const damage = (weapon?.damage || FIST) * (ped === this.#world.playerPed ? this.#power.melee : this.#power.npcMelee)
    this.#strikeAt(victim, ped, { weapon: ped.weapon, damage, head: false, component: 10, bone: 24818, melee: true, silenced: true, spot: [0, 0, 0.3], stuns: weapon?.kind === 'ELECTRIC' ? SHOCK : 0 })
  }

  /** Onde está o corpo de um ped e como: quem vai sentado fica no banco dele. */
  #bodyOf(ped: ClientEntity): { readonly at: Vec3; readonly rotation: Matrix; readonly pose: Pose } {
    const { vehicle } = ped
    if (vehicle !== undefined) {
      const [x, y, z] = placeOfSeat(vehicle, ped.seat)
      return { at: add(this.#arena.place(vehicle), apply(vehicle.rotation, x, y, z)), rotation: vehicle.rotation, pose: 'standing' }
    }
    return { at: this.#arena.place(ped), rotation: ped.rotation, pose: fallen(ped, this.#client.time()) ? 'down' : crouched(ped) ? 'low' : 'standing' }
  }

  /** O que uma bala de `from` para `ahead` acerta primeiro, até `range` metros. */
  #trace(from: Vec3, ahead: Vec3, range: number, by: ClientEntity | undefined, ignore?: ClientEntity): Struck {
    const way = add([0, 0, 0], ahead, range)
    const to = add(from, way)
    const car = by?.vehicle
    const skip = (entity: ClientEntity) => entity === by || entity === ignore || (car !== undefined && (entity === car || entity.vehicle === car))
    const wall = this.#arena.solid(from, to, skip)
    const blocks = wall?.entity
    const type = blocks && entityTypeOf(blocks.type)
    const spot = blocks === undefined ? ([0, 0, 0] as Vec3) : inside(this.#arena.place(blocks), blocks.rotation, wall!.point)
    // Um vidro comum não para uma bala: acima da cintura do carro ela chega a quem está dentro.
    const glass = type === EntityType.vehicle && glassAt(blocks!, spot) === 'plain'
    const limit = wall?.distance ?? range
    let best: Struck = { point: wall?.point ?? to, distance: limit, entity: blocks, part: 'torso', component: 0, bone: 0, spot }
    for (const ped of this.#world.entities) {
      if (!isPed(ped) || skip(ped) || !ped.collision) continue
      const { vehicle } = ped
      const seated = vehicle !== undefined && !TWO_WHEELS.has(vehicleModel(vehicle.model)?.kind ?? 'CAR')
      if (seated && !(glass && vehicle === blocks)) continue
      const { at, rotation, pose } = this.#bodyOf(ped)
      const [dx, dy, dz] = minus(at, from)
      const along = dx * ahead[0] + dy * ahead[1] + dz * ahead[2]
      if (along < -1.2 || along > range + 1.2 || Math.hypot(dx - ahead[0] * along, dy - ahead[1] * along, dz - ahead[2] * along) > 1.3) continue
      const hit = hitBody(inside(at, rotation, from), turned(rotation, ...way), pose)
      if (hit === undefined || (seated && hit.part === 'limb')) continue
      const distance = hit.at * range
      // Quem vai numa moto está na frente dela.
      if (distance >= (seated || (vehicle !== undefined && vehicle === best.entity) ? limit + 6 : best.distance)) continue
      const point = add(from, ahead, distance)
      best = { point, distance, entity: ped, part: hit.part, component: hit.component, bone: hit.bone, spot: inside(at, rotation, point) }
    }
    return best
  }

  // As tasks: apontar, atirar e lutar.
  /** Um frame de uma task; false quando ela acabou. */
  #obey(ped: ClientEntity, order: Order): boolean {
    if (this.#world.byHandle(ped.handle) !== ped || ped.owner !== undefined || !alive(ped) || this.#now >= order.until) return false
    const target = order.target()
    if (target === undefined || (!Array.isArray(target) && order.kind !== 'aim' && isPed(target as ClientEntity) && !alive(target as ClientEntity))) return false
    if (ragdolled(ped, this.#client.time())) return true
    const enemy = Array.isArray(target) ? undefined : (target as ClientEntity)
    const point = enemy === undefined ? (target as Vec3) : isPed(enemy) ? add(this.#bodyOf(enemy).at, [0, 0, this.#bodyOf(enemy).pose === 'low' ? 0 : 0.33]) : this.#arena.place(enemy)
    if (order.kind === 'combat' && ped.weapon === UNARMED) ped.weapon = [...ped.weapons].reverse().find(([weapon, { ammo }]) => ammo > 0 || weaponOf(weapon)?.fire === 'melee')?.[0] ?? UNARMED
    const weapon = weaponOf(ped.weapon)
    const fighter = this.#fighter(ped)
    this.#reload(ped, false, true)
    const far = Math.hypot(point[0] - ped.x, point[1] - ped.y)
    const gun = weapon !== undefined && (weapon.fire === 'hit' || weapon.fire === 'throw') && ped.weapons.has(ped.weapon)
    if (!gun) {
      if (order.kind !== 'combat' || enemy === undefined) return order.kind === 'aim'
      if (far > REACH - 0.4) this.#chase(ped, order, point, 3)
      else {
        this.#arena.stop(ped)
        ped.face(point[0], point[1])
        if (this.#now >= fighter.next) this.#strike(ped, enemy)
      }
      return true
    }
    const muzzle = this.#muzzle(ped)
    const ahead = unit(minus(point, muzzle))
    const clear = this.#arena.solid(muzzle, point, (entity) => entity === ped || entity === enemy || entity === ped.vehicle || entity === enemy?.vehicle) === undefined
    if (order.kind === 'combat' && ped.vehicle === undefined && (!clear || far > Math.min(SIGHT, weapon.range))) {
      this.#chase(ped, order, point, 2)
      return true
    }
    if (order.kind === 'combat' && this.#arena.walking(ped)) this.#arena.stop(ped)
    if (ped.vehicle === undefined && !this.#arena.walking(ped)) ped.face(point[0], point[1])
    fighter.aim = pitchOf(ahead)
    fighter.aimedUntil = this.#now + 100
    if (order.kind === 'aim' || this.#now < fighter.next) return true
    const sure = Math.random() * 100 < kept.get(ped, 'accuracy', 50)
    this.#fire(ped, weapon, point, sure ? 0 : ASTRAY)
    // Quem não é player não segura o gatilho.
    if (fighter.next > this.#now) fighter.next = Math.max(fighter.next, this.#now + weapon.pause * 1.5 + 100)
    return true
  }

  #chase(ped: ClientEntity, order: Order, to: Vec3, pace: number): void {
    if (this.#now < order.routed) return
    order.routed = this.#now + AGAIN
    this.#arena.goTo(ped, to, pace)
  }

  #order(handle: number, name: string, kind: Order['kind'], target: Order['target'], time: number): void {
    const ped = this.#world.byHandle(handle)
    if (ped === undefined || !isPed(ped) || ped.owner !== undefined || target() === undefined) return
    this.#arena.stop(ped)
    this.#orders.set(ped, { kind, task: hash(name), target, until: time < 0 ? Infinity : this.#field.now + time, routed: 0 })
  }

  #natives(): void {
    const world = this.#world
    const set = setterOf(this.#client)
    const of = (handle: number) => world.byHandle(handle)
    const TO = 'float x, float y, float z'

    // O que um script lê de quem luta.
    set('IsPedShooting', 'BOOL', 'Ped ped', (handle: number) => this.#shooting(of(handle)))
    set('IsPedReloading', 'BOOL', 'Ped ped', (handle: number) => (of(handle) && this.stanceOf(of(handle)!))?.reloading === true)
    set('IsPedWeaponReadyToShoot', 'BOOL', 'Ped ped', (handle: number) => {
      const ped = of(handle)
      const held = ped?.weapons.get(ped.weapon)
      return held !== undefined && loaded(held, ped!.weapon) > 0 && this.stanceOf(ped!)?.reloading !== true
    })
    const within = (handle: number, low: Vec3, high: Vec3) => {
      const ped = of(handle)
      return this.#shooting(ped) && [ped!.x, ped!.y, ped!.z].every((value, i) => value >= Math.min(low[i]!, high[i]!) && value <= Math.max(low[i]!, high[i]!))
    }
    const BOX = 'float x1, float y1, float z1, float x2, float y2, float z2'
    set('IsPedShootingInArea', 'BOOL', `Ped ped, ${BOX}, BOOL p7, BOOL p8`, (handle: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => within(handle, [x1, y1, z1], [x2, y2, z2]))
    set('IsAnyPedShootingInArea', 'BOOL', `${BOX}, BOOL highlight, BOOL tall`, (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
      [...world.entities].some((entity) => isPed(entity) && within(entity.handle, [x1, y1, z1], [x2, y2, z2])),
    )
    const itself = (player: number) => !world.players.has(player)
    const aims = (player: number) => (itself(player) ? this.#aiming : this.stanceOf(world.pedOf(world.players.get(player)!.netId)!)?.aim !== undefined)
    set('IsPlayerFreeAiming', 'BOOL', 'Player player', aims)
    set('IsAimCamActive', 'BOOL', '', () => this.#aiming)
    set('IsPlayerFreeAimingAtEntity', 'BOOL', 'Player player, Entity entity', (player: number, handle: number) => itself(player) && this.#target !== undefined && of(handle) === this.#target)
    set('GetEntityPlayerIsFreeAimingAt', 'BOOL', 'Player player, Entity* entity', (player: number, entity: NativePointer<number>) => {
      const target = itself(player) ? this.#target : undefined
      entity.set(target?.handle ?? 0)
      return target !== undefined
    })
    set('IsPlayerTargettingEntity', 'BOOL', 'Player player, Entity entity', () => false)
    set('GetPedLastWeaponImpactCoord', 'BOOL', 'Ped ped, Vector3* coords', (handle: number, coords: NativePointer<LuaVector>) => {
      const ped = of(handle)
      const impact = this.#shooting(ped) ? this.#fighters.get(ped!)?.impact : undefined
      coords.set(vector(impact ?? [0, 0, 0]))
      return impact !== undefined
    })
    set('IsPedInCombat', 'BOOL', 'Ped ped, Ped target', (handle: number, target: number) => {
      const order = this.#orders.get(of(handle) ?? world.playerPed)
      return of(handle) !== undefined && order?.kind === 'combat' && (target === 0 || order.target() === of(target))
    })

    // O que um script muda no player que luta.
    set('DisablePlayerFiring', 'void', 'Player player, BOOL toggle', (_player: number, on: boolean) => void (this.#hushed = on))
    set('SetPlayerCanDoDriveBy', 'void', 'Player player, BOOL toggle', (_player: number, on: boolean) => void (this.#driveBy = on))
    set('SetWeaponsNoAutoreload', 'void', 'BOOL state', (on: boolean) => void (this.#reloads = !on))
    set('SetWeaponsNoAutoswap', 'void', 'BOOL state', (on: boolean) => void (this.#swaps = !on))
    set('SetPedInfiniteAmmo', 'void', 'Ped ped, BOOL toggle, Hash weapon', (handle: number, on: boolean) => kept.set(of(handle), 'endless', on))
    set('SetPedInfiniteAmmoClip', 'void', 'Ped ped, BOOL toggle', (handle: number, on: boolean) => kept.set(of(handle), 'endlessClip', on))
    set('SetPedSuffersCriticalHits', 'void', 'Ped ped, BOOL toggle', (handle: number, on: boolean) => kept.set(of(handle), 'critical', on))
    set('NetworkSetFriendlyFireOption', 'void', 'BOOL toggle', (on: boolean) => void (this.#friendly = on))
    set('SetCanAttackFriendly', 'void', 'Ped ped, BOOL toggle, BOOL p2', (handle: number, on: boolean) => kept.set(of(handle), 'attacksFriends', on))
    const reload = (handle: number) => {
      const ped = of(handle)
      if (ped === undefined || ped.owner !== undefined) return false
      this.#reload(ped, true, false)
      return this.#fighters.get(ped)?.reload !== undefined
    }
    set('MakePedReload', 'BOOL', 'Ped ped', reload)
    set('TaskReloadWeapon', 'void', 'Ped ped, BOOL unused', reload)
    set('SetPedCurrentWeaponVisible', 'void', 'Ped ped, BOOL visible, BOOL deselect, BOOL p3, BOOL p4', (handle: number, on: boolean) => kept.set(of(handle), 'weaponHidden', !on))
    set('HideHudComponentThisFrame', 'void', 'int id', (id: number) => void this.#hid.add(id))
    set('SetHudComponentPosition', 'void', 'int id, float x, float y', (id: number, x: number, y: number) => void this.#moved.set(id, [x, y]))
    set('GetHudComponentPosition', 'Vector3', 'int id', (id: number) => vector([...(this.#moved.get(id) ?? [0, 0]), 0]))
    set('ResetHudComponentValues', 'void', 'int id', (id: number) => void this.#moved.delete(id))
    set('DisplayAmmoThisFrame', 'void', 'BOOL display', (on: boolean) => void (on ? this.#hid.delete(AMMO) : this.#hid.add(AMMO)))

    const power = (name: string, params: string, change: (value: number) => void) => set(name, 'void', params, (...args: number[]) => change(Math.max(0, args.at(-1)!)))
    power('SetPlayerWeaponDamageModifier', 'Player player, float modifier', (value) => (this.#power.shot = value))
    power('SetPlayerMeleeWeaponDamageModifier', 'Player player, float modifier', (value) => (this.#power.melee = value))
    power('SetAiWeaponDamageModifier', 'float modifier', (value) => (this.#power.npcShot = value))
    power('SetAiMeleeWeaponDamageModifier', 'float modifier', (value) => (this.#power.npcMelee = value))
    set('SetWeaponDamageModifierThisFrame', 'void', 'Hash weapon, float modifier', (weapon: number, value: number) => void this.#thisFrame.set(weapon >>> 0, Math.max(0, value)))
    set('SetWeaponDamageModifier', 'void', 'Hash weapon, float modifier', (weapon: number, value: number) => void this.#always.set(weapon >>> 0, Math.max(0, value)))
    set('GetWeaponDamage', 'float', 'Hash weapon, Hash component', (weapon: number) => weaponOf(weapon)?.damage ?? 0)

    // Tiros e explosões de um script.
    const SHOT = `${BOX}, int damage, BOOL exact, Hash weapon, Ped owner, BOOL audible, BOOL hidden, float speed`
    const shot = (...[x1, y1, z1, x2, y2, z2, damage, , fired, owner, , , , ignore]: number[]) => {
      const weapon = weaponOf(fired!)
      const from: Vec3 = [x1!, y1!, z1!]
      if (weapon === undefined) return
      const by = of(owner!)
      if (weapon.fire === 'throw') return this.#throw(by ?? world.playerPed, weapon, from, [x2!, y2!, z2!])
      this.#shoot(by, fired! >>> 0, { ...weapon, bullets: 1 }, from, unit(minus([x2!, y2!, z2!], from)), damage! > 0 ? damage : undefined, of(ignore ?? 0))
    }
    set('ShootSingleBulletBetweenCoords', 'void', SHOT, shot)
    for (const name of ['ShootSingleBulletBetweenCoordsIgnoreEntity', 'ShootSingleBulletBetweenCoordsIgnoreEntityNew']) {
      const rest = name.endsWith('New') ? ', BOOL p14, BOOL p15, BOOL p16, BOOL p17, BOOL p18, BOOL p19' : ', int p14'
      set(name, 'void', `${SHOT}, Entity ignore${rest}`, shot)
    }
    set('SetPedShootsAtCoord', 'void', `Ped ped, ${TO}, BOOL toggle`, (handle: number, x: number, y: number, z: number) => {
      const ped = of(handle)
      const weapon = ped && weaponOf(ped.weapon)
      if (weapon === undefined || ped!.owner !== undefined || !alive(ped!) || !['hit', 'throw'].includes(weapon.fire)) return
      const fighter = this.#fighter(ped!)
      if (ped!.vehicle === undefined) ped!.face(x, y)
      fighter.aim = pitchOf(minus([x, y, z], this.#muzzle(ped!)))
      fighter.aimedUntil = this.#now + RAISED
      this.#fire(ped!, weapon, [x, y, z], 0)
    })
    const explode = (by: ClientEntity | undefined, x: number, y: number, z: number, type: number, scale: number, audible: boolean, hidden: boolean, shake: number) =>
      this.#explode([x, y, z], type, scale, by, { audible, hidden, shake })
    const BLAST = `${TO}, int type, float scale, BOOL audible, BOOL hidden, float shake`
    set('AddExplosion', 'void', BLAST, (...args: [number, number, number, number, number, boolean, boolean, number]) => explode(undefined, ...args))
    set('AddOwnedExplosion', 'void', `Ped ped, ${BLAST}`, (handle: number, ...args: [number, number, number, number, number, boolean, boolean, number]) => explode(of(handle), ...args))
    set('AddExplosionWithUserVfx', 'void', `${TO}, int type, Hash fx, float scale, BOOL audible, BOOL hidden, float shake`, (x: number, y: number, z: number, type: number, _fx: number, scale: number, audible: boolean, hidden: boolean, shake: number) =>
      explode(undefined, x, y, z, type, scale, audible, hidden, shake),
    )
    const active = (type: number, near: (at: Vec3) => boolean) => this.#blasts.some((blast) => (type === -1 || blast.type === type) && near(blast.at))
    set('IsExplosionInSphere', 'BOOL', `int type, ${TO}, float radius`, (type: number, x: number, y: number, z: number, radius: number) => active(type, (at) => Math.hypot(...minus(at, [x, y, z])) <= radius))
    for (const name of ['IsExplosionInArea', 'IsExplosionActiveInArea']) {
      set(name, 'BOOL', `int type, ${BOX}`, (type: number, ...box: number[]) => active(type, (at) => at.every((value, i) => value >= Math.min(box[i]!, box[i + 3]!) && value <= Math.max(box[i]!, box[i + 3]!))))
    }

    // As tasks. Outra task do mesmo ped, ou limpá-las, acaba com a de luta.
    const entity = (handle: number) => () => of(handle)
    set('TaskShootAtCoord', 'void', `Ped ped, ${TO}, int duration, Hash pattern`, (ped: number, x: number, y: number, z: number, time: number) => this.#order(ped, 'SCRIPT_TASK_SHOOT_AT_COORD', 'shoot', () => [x, y, z], time))
    set('TaskShootAtEntity', 'void', 'Ped ped, Entity target, int duration, Hash pattern', (ped: number, target: number, time: number) => this.#order(ped, 'SCRIPT_TASK_SHOOT_AT_ENTITY', 'shoot', entity(target), time))
    set('TaskAimGunAtCoord', 'void', `Ped ped, ${TO}, int time, BOOL p5, BOOL p6`, (ped: number, x: number, y: number, z: number, time: number) => this.#order(ped, 'SCRIPT_TASK_AIM_GUN_AT_COORD', 'aim', () => [x, y, z], time))
    set('TaskAimGunAtEntity', 'void', 'Ped ped, Entity target, int time, BOOL p3', (ped: number, target: number, time: number) => this.#order(ped, 'SCRIPT_TASK_AIM_GUN_AT_ENTITY', 'aim', entity(target), time))
    set('TaskCombatPed', 'void', 'Ped ped, Ped target, int p2, int p3', (ped: number, target: number) => this.#order(ped, 'SCRIPT_TASK_COMBAT', 'combat', entity(target), -1))
    const end = (handle: number) => {
      const ped = of(handle)
      if (ped !== undefined) this.#drop(ped)
    }
    const others = `ClearPedTasks ClearPedTasksImmediately TaskFollowNavMeshToCoord TaskGoToCoordAnyMeans TaskGoStraightToCoord TaskGoToEntity TaskFollowToOffsetOfEntity TaskWanderStandard
      TaskWanderInArea TaskSmartFleePed TaskSmartFleeCoord TaskVehicleDriveToCoord TaskVehicleDriveToCoordLongrange TaskPlayAnim TaskStartScenarioInPlace TaskStandStill`
    for (const name of others.split(/\s+/)) before(this.#client, name, end)
    set('SetPedAccuracy', 'void', 'Ped ped, int accuracy', (handle: number, value: number) => kept.set(of(handle), 'accuracy', Math.max(0, Math.min(100, value))))
    set('GetPedAccuracy', 'int', 'Ped ped', (handle: number) => kept.get(of(handle), 'accuracy', 50))
    quiet(this.#client, 'SetPedFiringPattern SetPedShootRate')
  }
}
