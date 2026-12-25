import type { Engine, ResourceManager } from '../engine/src/core/engine/index.ts'
import type { ClientEntity, ClientWorld } from '../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf, NetObjType } from '../engine/src/core/engine/world/entity.ts'
import { fromSector } from '../engine/src/core/engine/world/quantize.ts'
import { apply, fromHeading, headingOf, IDENTITY } from '../engine/src/core/engine/world/rotation.ts'
import { LuaVector } from '../engine/src/core/lua/index.ts'
import { RUN_SPEED, SPRINT_SPEED } from '../engine/src/core/engine/world/movement.ts'
import type { NativePointer } from '../engine/src/core/natives/types.ts'
import type { Hit } from './geometry/collision.ts'
import { type GameMap, PED_HEIGHT, STEP } from './geometry/map.ts'
import type { Vec3 } from './geometry/rsc.ts'
import type { Mask } from './geometry/textures.ts'
import { Drawn } from './drawn.ts'
import { learnControls } from './controls.ts'
import { Actions } from './game/actions.ts'
import { hash } from './game/arsenal.ts'
import { anims } from './game/anims.ts'
import { Combat } from './game/combat.ts'
import { entities } from './game/entities.ts'
import type { Field } from './game/field.ts'
import { Motion, type Posture, type PostureOf } from './game/motion.ts'
import { Mirror } from './game/mirror.ts'
import { ofMenus, Pause } from './game/pause.ts'
import { crouched, peds, ragdolled } from './game/peds.ts'
import { colorOf, Radar } from './game/radar.ts'
import { Roads } from './game/roads.ts'
import { screen } from './game/screen.ts'
import { Tasks } from './game/tasks.ts'
import { glassAt, vehicles } from './game/vehicles.ts'
import { weapons } from './game/weapons.ts'
import { fallen, inside } from './game/wounds.ts'
import { type Box, type ModelNames, vehicleBase, vehicleBox, vehicleModel } from './models.ts'
import { mappedKey } from './keys.ts'
import { adapt, before, callerOf, contextSetterOf, kept, setterOf, vector } from './natives.ts'
import type { Outfits } from './outfits.ts'
import { props } from './props.ts'
import { type PlayerOf, Scene } from './scene.ts'
import { missing } from './state.ts'

const MOVE_X = 30
const MOVE_Y = 31
const GRAVITY = 9.8
/** A velocidade com que um pulo sai do chão, em m/s: uns 0,9 m de altura. Agachado, anda-se à metade. */
const LEAP = 4.2
const CROUCHED = 0.5
/** Quem anda com a arma apontada vai a passo. */
const AIMING = 0.4
/** A maior velocidade que um script dá ao ped, de lado ou para cima, em m/s. */
const FASTEST = 60

/** Quanto quem anda pelo teclado leva para pegar embalo ou parar, e para se virar, em segundos. */
const [GATHERS, VEERS] = [0.22, 0.07]
/** A velocidade que os scripts leem de quem tem o passo multiplicado: uma corrida não passa a ser um disparo. */
const paced = (speed: number, by: number) => (speed < SPRINT_SPEED ? Math.min(speed * by, SPRINT_SPEED - 0.01) : speed * by)
/** Metros por segundo de cada ritmo das tasks: 1 anda, 2 corre, 3 dispara. */
const PACES = [1.4, 1.4, 5, 7]
/** Metros em volta de alguém em pé, onde o chão dele vale para um lugar sem mapa. */
const NEARBY = 30
/** Sem mapa, dois players tão perto assim, em metros, pisam no mesmo chão; mais longe, ele pode ter subido ou descido. */
const TOGETHER = 15
/** Diferença de altura, em metros, que ainda é o mesmo chão: mais que isto é outro andar. */
const LEVELS = 1.5
/** Até quantos metros do chão algo solto se assenta nele, e a velocidade com que cai, em m/s. */
const [SETTLES, SINKS] = [1.2, 4]
/** De quantos metros de altura SetVehicleOnGroundProperly ainda leva um veículo ao chão do mapa. */
const DEEP = 10
/** Os veículos que não ficam no chão. */
const ALOFT = new Set(['HELI', 'PLANE', 'BLIMP', 'BOAT', 'SUBMARINE', 'SUBMARINECAR', 'AMPHIBIOUS_AUTOMOBILE', 'AMPHIBIOUS_QUADBIKE', 'TRAIN'])
/** Metros em volta do player, ou de onde um script pediu, em que o jogo tem a colisão carregada. */
const LOADED = 300
/** Flags dos shape tests: o que o raio pode acertar. */
const FLAG = { world: 1, vehicle: 2, ped: 4 | 8, object: 16 } as const
/** Meia largura, meio comprimento, base e topo da caixa de cada tipo, a partir da origem, para os modelos sem medida conhecida. */
const BOXES: Record<number, readonly [number, number, number, number]> = {
  [EntityType.ped]: [0.3, 0.3, -1, 0.9],
  [EntityType.vehicle]: [1, 2.3, -0.6, 0.9],
  [EntityType.object]: [0.4, 0.4, -0.1, 0.9],
}

/** O que se leva na mão ou no corpo: o modelo não diz o tamanho, mas a caixa de um móvel esconderia quem o leva. */
const CARRIED: Box = [-0.12, -0.12, -0.1, 0.12, 0.12, 0.14]

const carried = ({ type, attachedTo }: ClientEntity) =>
  entityTypeOf(type) === EntityType.object && attachedTo !== undefined && entityTypeOf(attachedTo.type) === EntityType.ped

/** Onde fica a base de uma entidade, a partir da origem dela: a de um objeto sem modelo conhecido é a própria origem. */
const baseOf = ({ type, model }: ClientEntity): number =>
  entityTypeOf(type) === EntityType.object ? (props.boxOf(model)?.[2] ?? 0) : ((entityTypeOf(type) === EntityType.vehicle ? vehicleBase(model) : undefined) ?? BOXES[entityTypeOf(type)]![2])

/** Se a gravidade vale para uma entidade. */
const loose = ({ frozen, collision, attachedTo }: ClientEntity) => !frozen && collision && attachedTo === undefined
/** Se um veículo é dos que ficam no chão, e nada o prende. */
const grounded = (vehicle: ClientEntity) => loose(vehicle) && !ALOFT.has(vehicleModel(vehicle.model)?.kind ?? 'CAR')

/** A caixa do modelo de uma entidade, se ele é um veículo do jogo ou veio numa resource. */
const knownBox = ({ type, model }: ClientEntity): Box | undefined =>
  entityTypeOf(type) === EntityType.vehicle ? vehicleBox(model) : entityTypeOf(type) === EntityType.object ? props.boxOf(model) : undefined

/** A caixa de uma entidade: a do modelo ou, sem ela, a do tipo. */
export function boxOf(entity: ClientEntity): Box {
  const known = knownBox(entity)
  if (known !== undefined) return known
  if (carried(entity)) return CARRIED
  const type = entityTypeOf(entity.type)
  const [w, l, low, high] = BOXES[type]!
  return [-w, -l, low, w, l, high]
}

interface Task {
  readonly points: Vec3[]
  readonly speed: number
}

interface RayHit extends Hit {
  readonly entity: number
}

/**
 * Dá corpo ao mundo de um client: controles injetados, tasks de andar, colisão com o mapa, queda e
 * shape tests. O motor sozinho move o ped sem nada no caminho e responde que nenhum raio acerta nada.
 */
export class Body {
  readonly drawn: Drawn
  readonly scene: Scene
  readonly pause: Pause
  readonly actions: Actions
  readonly combat: Combat
  readonly radar: Radar
  readonly roads: Roads
  readonly #client: ResourceManager
  readonly #world: ClientWorld
  readonly #map: GameMap
  readonly #motion: Motion
  readonly #postureOf: PostureOf
  readonly #mirror: Mirror
  readonly #tasks = new Map<ClientEntity, Task>()
  readonly #errands: Tasks
  readonly #rays = new Map<number, RayHit | undefined>()
  /** Onde os scripts pediram a colisão, os últimos. */
  readonly #asked: Vec3[] = []
  #lastRay = 0
  /** Controles de SetControlNormal: valem para o frame seguinte ao que os pôs, como os do jogo. */
  #next = new Map<number, number>()
  #controls = new Map<number, number>()
  #previous = new Map<number, number>()
  /** Para onde a câmera olhava quando o movimento injetado começou: "frente" é em relação a ela. */
  #camera = 0
  /** A velocidade da queda, em m/s; na subida de um pulo, negativa. */
  #fall = 0
  /** Um pulo ou empurrão no ar: a altura dos pés de onde ele saiu, que é o chão onde não há mapa, e a do ped no último frame. */
  #leap: { readonly floor: number; z: number; readonly jump: boolean } | undefined
  /** A velocidade de lado que um script deu ao ped: dura até ele pousar e, no chão, só um frame. */
  #push: readonly [number, number] | undefined
  /** O que SetRunSprintMultiplierForPlayer pôs. */
  #sprint = 1
  /** Por quanto o player anda agora: quem agacha ou levanta andando muda de ritmo aos poucos. */
  #stoop = 1
  /** O embalo de quem anda pelo teclado, de 0 a 1, para onde e a quantos m/s ele ia, e para onde ele ainda se vira. */
  #pace = 0
  #course: { readonly x: number; readonly y: number; readonly speed: number; readonly heading: number } | undefined
  #frame = 0
  /** Um voo sem colisão: onde e de que chão saiu, e em quantos frames andou. */
  #flight: { readonly x: number; readonly y: number; readonly floor: number; moved: number } | undefined
  /** A queda de quem desligou o voo no ar: o chão em que vai pousar, e a altura do ped no último frame. */
  #landing: { readonly floor: number; z: number } | undefined
  /** A altura em que um script pôs o ped sem chão conhecido: pode ser a dos pés, e ele estar enterrado. */
  #unsure: number | undefined
  /** Se o chão dele vem de um mapa. */
  #known = false
  /** O chão embaixo do player, se ele está no ar. */
  #under: number | undefined
  /** O chão desenhado, onde o player ou o carro dele estava no último frame e, voando, o chão embaixo dele. */
  #plane = 0
  #at: Vec3 | undefined
  #aloft: number | undefined
  #last = 0
  /** Duração do último frame. */
  #seconds = 1 / 60

  constructor(client: ResourceManager, map: GameMap, nameOf: (model: number) => string | undefined, playerOf: PlayerOf, outfits: Outfits, texture: (dict: string, name: string) => Mask | undefined, field: Field, note: (text: string) => void) {
    this.#client = client
    this.#world = client.world!
    this.#map = map
    this.#postureOf = (netId) => playerOf(netId)?.posture
    this.#motion = new Motion(this.#world, this.#postureOf)
    this.#mirror = new Mirror(client, field)
    this.scene = new Scene(client, map, this.#motion, playerOf, outfits)
    this.drawn = new Drawn(client, this.scene)
    missing(client)
    this.#controlsOf()
    this.#errands = new Tasks(client, {
      map,
      goTo: (ped, to, pace) => this.#route(ped, to, pace, false),
      walking: (ped) => this.#tasks.has(ped),
      stop: (ped) => this.#stop(ped),
      drive: (vehicle, from) => this.#drive(vehicle, from),
    })
    this.#natives()
    vehicles(client)
    this.#forces()
    weapons(client)
    anims(client)
    const errand = (ped: ClientEntity) => this.#errands.task(ped) ?? this.combat.task(ped)
    peds(client, (ped) => this.#tasks.has(ped) && errand(ped) === undefined, errand)
    entities(client, this.scene, { boxOf, nameOf })
    this.roads = new Roads(client, map, (vehicle) => this.#errands.leads(vehicle), (entity) => knownBox(entity) ?? (entityTypeOf(entity.type) === EntityType.vehicle ? boxOf(entity) : undefined))
    screen(client, this.scene)
    this.combat = new Combat(client, {
      scene: this.scene,
      field,
      solid: (from, to, skip) => this.#solid(from, to, skip),
      place: (entity) => [...this.#motion.place(entity)],
      goTo: (ped, to, pace) => this.#route(ped, to, pace, true),
      walking: (ped) => this.#tasks.has(ped),
      stop: (ped) => {
        this.#errands.cancel(ped)
        this.#stop(ped)
      },
      note,
    })
    this.scene.armed = (ped) => this.combat.look(ped)
    this.scene.entering = (ped) => (ped === this.#world.playerPed ? this.actions.entering : undefined)
    this.pause = new Pause(client)
    this.actions = new Actions(client, {
      map,
      goTo: (ped, to) => this.#goTo(ped, to, 2, true),
      walking: (ped) => this.#tasks.has(ped),
      stop: (ped) => this.#stop(ped),
      land: (vehicle, floor) => grounded(vehicle) && this.#rest(vehicle, Infinity, floor),
      jump: () => this.#jump(),
    })
    this.radar = new Radar(client, this.scene, this.pause, texture)
    before(client, 'HideHudAndRadarThisFrame', () => this.combat.hide())
    before(client, 'DisplayHud', (on: boolean) => void (this.combat.hud = on))
    // O radar olha só para a máscara dele; as outras são dos modelos.
    before(client, 'AddReplaceTexture', (dict: string | null, name: string | null, ...by: [string | null, string | null]) => this.drawn.pictures.replace(dict, name, by))
    before(client, 'RemoveReplaceTexture', (dict: string | null, name: string | null) => this.drawn.pictures.replace(dict, name))
    const tick = this.#world.tick.bind(this.#world)
    // Quem está caído não anda, nem quem está no menu de pausa ou na porta de um carro.
    this.#world.tick = (now, keysInGame = true) =>
      this.#tick(now, () => this.actions.brake(() => tick(now, keysInGame && !this.pause.open && !this.actions.busy && !ragdolled(this.#world.playerPed, now))))
  }

  /** Como o player está, para os outros clients. */
  get posture(): Posture {
    const ped = this.#world.playerPed
    const floor = loose(ped) && ped.vehicle === undefined ? this.floor : undefined
    return { at: [ped.x, ped.y], under: this.#under, floor, known: this.#known, unsure: this.#unsure === ped.z, hidden: !ped.visible }
  }

  /** O chão do player: o que ele pisa ou, no ar, o que está embaixo dele. Voando, o que ficou lá embaixo. */
  get floor(): number {
    const ped = this.#world.playerPed
    const aloft = (ped.vehicle ?? ped).collision ? undefined : this.#aloft
    return aloft ?? this.#under ?? ped.z - PED_HEIGHT
  }

  /** Se o ped do player está caindo. */
  get falling(): boolean {
    return this.#fall > 0
  }

  #controlsOf(): void {
    const { input } = this.#world
    learnControls(input)
    const bind = input.map.bind(input)
    input.map = (resource, command, description, mapper, key) => bind(resource, command, description, mapper, mapper.toLowerCase() === 'keyboard' ? mappedKey(key) : key)
    const { normal, pressed, justPressed, justReleased } = {
      normal: input.normal.bind(input),
      pressed: input.pressed.bind(input),
      justPressed: input.justPressed.bind(input),
      justReleased: input.justReleased.bind(input),
    }
    const held = (controls: ReadonlyMap<number, number>, control: number) => Math.abs(controls.get(control) ?? 0) > 0.5
    const allowed = (control: number, disabled: boolean) => disabled || (input.enabled(control) && (!this.pause.open || ofMenus(control)))
    input.normal = (control, disabled) => {
      if (!allowed(control, disabled)) return 0
      return this.#controls.get(control) ?? normal(control, disabled)
    }
    input.pressed = (control, disabled) =>
      allowed(control, disabled) && (held(this.#controls, control) || pressed(control, disabled))
    input.justPressed = (control, disabled) =>
      allowed(control, disabled) && ((held(this.#controls, control) && !held(this.#previous, control)) || justPressed(control, disabled))
    input.justReleased = (control, disabled) =>
      allowed(control, disabled) && ((!held(this.#controls, control) && held(this.#previous, control)) || justReleased(control, disabled))
  }

  #tick(now: number, tick: () => void): void {
    const seconds = Math.min((now - this.#last) / 1000, 0.1)
    this.#last = now
    this.#frame++
    this.#seconds = seconds
    this.#mirror.turn()
    this.drawn.turn()
    this.radar.turn()
    this.scene.turn(seconds)
    // Antes do menu: a tecla que o fecha não é de mais ninguém.
    this.actions.turn(now, this.pause.open)
    this.pause.turn(this.#world.input)
    const ped = this.#world.playerPed
    this.#previous = this.#controls
    this.#controls = this.#next
    this.#next = new Map()
    const still = this.pause.open || this.actions.busy
    this.combat.turn(!still)
    const asked = still ? ([0, 0] as const) : ([this.#controls.get(MOVE_X) ?? 0, this.#controls.get(MOVE_Y) ?? 0] as const)
    const steering = asked[0] !== 0 || asked[1] !== 0
    // Pelo teclado, "frente" é para onde a câmera olha; com o mapa visto de cima na janela, o norte já é para cima.
    const keyed = !steering && !still && ped.vehicle === undefined && !this.scene.above
    const [x, y] = keyed ? [this.#world.input.normal(MOVE_X, false), this.#world.input.normal(MOVE_Y, false)] : asked
    const turned = x !== 0 || y !== 0
    if (turned) {
      const before = (this.#previous.get(MOVE_X) ?? 0) !== 0 || (this.#previous.get(MOVE_Y) ?? 0) !== 0
      if (keyed) this.#camera = this.scene.heading
      else if (!before) this.#camera = headingOf(ped.rotation)
      // O motor anda com o norte para cima: gira o vetor para a câmera.
      const [wx, wy] = apply(fromHeading(this.#camera), x, -y, 0)
      this.#controls.set(MOVE_X, wx)
      this.#controls.set(MOVE_Y, -wy)
      this.#tasks.delete(ped)
      this.#errands.cancel(ped)
    }
    const mover = ped.vehicle ?? ped
    const from: Vec3 = [mover.x, mover.y, mover.z]
    const { rotation } = ped
    tick()
    this.roads.turn(seconds)
    // Scripts deste frame leem o controle como foi pedido, não girado.
    if (steering) {
      this.#controls.set(MOVE_X, x)
      this.#controls.set(MOVE_Y, y)
    } else if (turned) {
      this.#controls.delete(MOVE_X)
      this.#controls.delete(MOVE_Y)
    }
    const walking = mover.x !== from[0] || mover.y !== from[1]
    let [toX, toY] = [mover.x, mover.y]
    const pace = crouched(ped) ? CROUCHED : 1
    const change = (seconds / 0.3) * (1 - CROUCHED)
    this.#stoop = walking ? this.#stoop + Math.max(-change, Math.min(change, pace - this.#stoop)) : pace
    const strides = keyed && turned && mover === ped && loose(ped)
    if (!strides && (still || mover !== ped || !loose(ped) || this.#push !== undefined || this.#tasks.has(ped))) this.#pace = 0
    if (mover === ped && walking) {
      let by = this.#sprint * this.#rate(ped) * (this.combat.aiming ? AIMING : 1)
      if (strides) by *= this.#embark(ped, headingOf(rotation), [toX - from[0], toY - from[1]], ped.speed * by, seconds)
      ;[toX, toY] = [from[0] + (toX - from[0]) * by, from[1] + (toY - from[1]) * by]
      ped.speed = paced(ped.speed, by)
    }
    if (!walking && !turned && this.#pace > 0 && this.#course !== undefined) this.#glide(ped, from, seconds)
    const fastest = kept.get(mover, 'fastest', 0)
    if (fastest > 0 && this.roads.of(mover) === undefined) mover.speed = Math.max(-fastest, Math.min(fastest, mover.speed))
    if (mover === ped && !ped.collision) {
      // Sem colisão não há chão onde andar: no jogo as teclas não o movem, só o script.
      if (walking) ped.moveTo(...from)
      ped.rotation = rotation
      ped.speed = 0
      this.#push = undefined
    } else if (mover === ped && this.#push !== undefined && loose(ped) && (this.#leap !== undefined || !walking)) {
      // Empurrado no ar, as teclas não mandam; no chão, elas vêm antes.
      this.#carry(ped, from, seconds)
    } else if (walking) {
      if (mover === ped) this.#walk(ped, from, toX, toY)
      else if (this.roads.of(mover) === undefined) this.#drive(mover, from)
    }
    this.#errands.turn(seconds)
    for (const [entity, task] of this.#tasks) this.#follow(entity, task, seconds)
    this.#settle(seconds)
    if (mover === ped) this.#drop(ped, seconds)
    else {
      ;[this.#fall, this.#leap, this.#under] = [0, undefined, undefined]
      ;[this.#landing, this.#known] = [undefined, false]
    }
    if (this.#leap === undefined) this.#push = undefined
    this.#level()
    this.combat.face()
    this.#motion.turn(now, this.#under)
    this.scene.lift(this.#leap === undefined ? 0 : Math.max(0, ped.z - PED_HEIGHT - this.#leap.floor), seconds)
  }

  /**
   * O chão que a janela desenha, um plano sem fim. Quem anda o leva nos pés; quem voa sem colisão o deixa parado, ou
   * voar pareceria andar no chão. Ele nunca sobe durante o voo, para não pular a cada telhado.
   */
  #level(): void {
    const ped = this.#world.playerPed
    const mover = ped.vehicle ?? ped
    const { x, y, z, attachedTo, collision } = mover
    const feet = mover === ped ? z - PED_HEIGHT : (this.roads.of(mover)?.plane ?? z + baseOf(mover))
    // O noclip mais rápido faz 100 m num frame: mais que isto é um teleporte.
    const step = this.#at === undefined ? Infinity : Math.hypot(x - this.#at[0], y - this.#at[1], z - this.#at[2])
    const jumped = step > 120
    this.#at = [x, y, z]
    const flying = !collision && attachedTo === undefined
    const below = flying ? this.#map.ground(x, y, feet + 0.55) : undefined
    if (!flying) this.#plane = this.#under ?? feet
    else if (jumped) this.#plane = below ?? feet
    else if (below !== undefined) this.#plane = Math.min(this.#plane, below)
    // Sem mapa embaixo, quem mergulha abaixo dele acha o nível do mar.
    else if (feet < this.#plane) this.#plane = feet > 0 ? 0 : feet
    this.#aloft = flying ? (below ?? this.#plane) : undefined
    if (ped.vehicle !== undefined) this.#flight = undefined
    else if (flying) {
      if (this.#flight === undefined || jumped) this.#flight = { x, y, floor: this.#plane, moved: 0 }
      else if (step > 0) this.#flight.moved++
    } else if (jumped) this.#flight = undefined
    this.scene.plane = flying ? this.#plane : undefined
  }

  /** Quem começa a andar pega embalo e se vira aos poucos, como no jogo; devolve quanto da velocidade ele já tem. */
  #embark(ped: ClientEntity, from: number, [dx, dy]: readonly [number, number], speed: number, seconds: number): number {
    const heading = headingOf(ped.rotation)
    let left = 0
    if (!this.combat.aiming) {
      left = this.#veer(ped, from, heading, seconds)
    }
    this.#pace = Math.min(1, this.#pace + seconds / GATHERS)
    const by = Math.max(0.3, this.#pace) * Math.max(0.3, Math.cos((left * Math.PI) / 180))
    const far = Math.hypot(dx, dy) || 1
    this.#course = { x: dx / far, y: dy / far, speed: speed * by, heading }
    return by
  }

  /** Vira o ped de `from` para `to`, em graus; devolve quanto ainda falta. */
  #veer(ped: ClientEntity, from: number, to: number, seconds: number): number {
    const gap = ((((to - from + 180) % 360) + 360) % 360) - 180
    const left = gap * Math.exp(-seconds / VEERS)
    ped.rotation = fromHeading(Math.abs(left) < 0.5 ? to : to - left)
    return Math.abs(left) < 0.5 ? 0 : left
  }

  /** Quem solta as teclas ainda desliza um instante. */
  #glide(ped: ClientEntity, from: Vec3, seconds: number): void {
    const { x, y, speed, heading } = this.#course!
    this.#pace = Math.max(0, this.#pace - seconds / GATHERS)
    if (this.#pace === 0) return
    if (!this.combat.aiming) this.#veer(ped, headingOf(ped.rotation), heading, seconds)
    const far = speed * this.#pace * seconds
    ped.speed = speed * this.#pace
    this.#walk(ped, from, from[0] + x * far, from[1] + y * far)
  }

  /** Leva o ped de `from` a (x, y) com colisão. */
  #walk(ped: ClientEntity, from: Vec3, x: number, y: number): void {
    const by = ped === this.#world.playerPed ? this.#stoop : crouched(ped) ? CROUCHED : 1
    if (by < 1) {
      ped.speed *= by
      ;[x, y] = [from[0] + (x - from[0]) * by, from[1] + (y - from[1]) * by]
    }
    const feet: Vec3 = [from[0], from[1], from[2] - PED_HEIGHT]
    if (this.#map.empty || !ped.collision) return ped.moveTo(Math.fround(x), Math.fround(y), Math.fround(from[2]))
    const { at } = this.#map.walk(feet, x, y)
    // No ar ele só sobe com o chão, não desce até ele.
    const z = this.#leap !== undefined && ped === this.#world.playerPed ? Math.max(at[2], feet[2]) : at[2]
    ped.moveTo(Math.fround(at[0]), Math.fround(at[1]), Math.fround(z + PED_HEIGHT))
    if (this.#leap !== undefined && ped === this.#world.playerPed) this.#leap.z = ped.z
    if (this.#landing !== undefined && ped === this.#world.playerPed) this.#landing.z = ped.z
  }

  /** O frame de quem um script empurrou, em passos curtos: no ar, o mapa só anda um de cada vez. */
  #carry(ped: ClientEntity, from: Vec3, seconds: number): void {
    const [vx, vy] = this.#push!
    ped.moveTo(...from)
    ped.speed = 0
    const steps = Math.max(1, Math.ceil((Math.hypot(vx, vy) * seconds) / 0.2))
    for (let i = 0; i < steps; i++) this.#walk(ped, [ped.x, ped.y, ped.z], ped.x + (vx * seconds) / steps, ped.y + (vy * seconds) / steps)
  }

  /** SetPedMoveRateOverride, como no jogo, vale para o frame em que é chamada (e o seguinte): quem quer mais a chama sempre. */
  #rate(ped: ClientEntity): number {
    const [rate, frame] = kept.get(ped, 'rate', [1, -2] as const)
    return this.#frame - frame <= 1 ? rate : 1
  }

  /** A velocidade do ped do player a pé, em x, y e z. */
  #velocity(ped: ClientEntity): Vec3 {
    const [x, y] = this.#push ?? apply(ped.rotation, 0, ped.speed, 0)
    return [x, y, this.#leap !== undefined || this.falling ? -this.#fall : 0]
  }

  /** Dá ao ped do player, a pé e solto, uma velocidade: para cima, ele sai do chão como num pulo. */
  #fling(ped: ClientEntity, x: number, y: number, z: number): void {
    if (ped !== this.#world.playerPed || ped.vehicle !== undefined || !loose(ped) || ![x, y, z].every(Number.isFinite)) return
    const flat = Math.hypot(x, y)
    if (flat > 0 || z > 0) {
      this.#tasks.delete(ped)
      this.#errands.cancel(ped)
    }
    if (this.#leap === undefined && (z > 0 || this.#under !== undefined)) this.#leap = { floor: this.#under ?? ped.z - PED_HEIGHT, z: ped.z, jump: false }
    if (this.#leap !== undefined) this.#fall = -Math.min(z, FASTEST)
    const cut = flat > FASTEST ? FASTEST / flat : 1
    this.#push = flat > 0 ? [x * cut, y * cut] : undefined
  }

  /** Velocidade e forças: só o ped do player a pé e o veículo que ele dirige têm física aqui. */
  #forces(): void {
    const world = this.#world
    const set = contextSetterOf(this.#client)
    const onFoot = (handle: number) => (world.byHandle(handle) === world.playerPed && world.playerPed.vehicle === undefined ? world.playerPed : undefined)
    const vehicle = callerOf(this.#client, 'SetEntityVelocity')
    set('SetEntityVelocity', 'void', 'Entity entity, float x, float y, float z', (ctx, handle: number, x: number, y: number, z: number) => {
      const ped = onFoot(handle)
      const found = world.byHandle(handle)
      if (ped === undefined) return void ((found !== undefined && this.roads.fling(found, [x, y, z])) || vehicle(ctx, handle, x, y, z))
      else this.#fling(ped, x, y, z)
    })
    const read = callerOf(this.#client, 'GetEntityVelocity')
    set('GetEntityVelocity', 'Vector3', 'Entity entity', (ctx, handle: number) => {
      const ped = onFoot(handle)
      return ped !== undefined && (this.#leap !== undefined || this.falling) ? vector(this.#velocity(ped)) : read(ctx, handle)
    })
    // Os tipos 1 e 3 são impulsos, em m/s; os outros são forças contínuas, que valem pelo tempo do frame.
    const force = (ctx: Parameters<typeof read>[0], handle: number, type: number, by: Vec3, local: boolean, offset?: Vec3) => {
      const found = world.byHandle(handle)
      if (found === undefined) return
      const scale = type === 1 || type === 3 ? 1 : this.#seconds
      const [x, y, z] = (local ? apply(found.rotation, ...by) : by).map((value) => value * scale) as [number, number, number]
      const ped = onFoot(handle)
      if (ped !== undefined) {
        const [vx, vy, vz] = this.#leap !== undefined ? this.#velocity(ped) : [...(this.#push ?? [0, 0]), 0]
        return this.#fling(ped, vx! + x, vy! + y, vz! + z)
      }
      if (this.roads.shove(found, [x, y, z], offset)) return
      // Um que não tem rodas só fica com o que vai para onde ele aponta, como em SetEntityVelocity.
      const speed = found.speed
      vehicle(ctx, handle, found.rotation[1]! * speed + x, found.rotation[4]! * speed + y, z)
    }
    set('ApplyForceToEntity', 'void', 'Entity entity, int type, float x, float y, float z, float offX, float offY, float offZ, int bone, BOOL local, BOOL localOffset, BOOL scaleByMass, BOOL audio, BOOL scaleByTimeWarp',
      (ctx, handle: number, type: number, x: number, y: number, z: number, ox: number, oy: number, oz: number, _bone: number, local: boolean, localOffset: boolean) => {
        const found = world.byHandle(handle)
        force(ctx, handle, type, [x, y, z], local, localOffset && found !== undefined ? apply(found.rotation, ox, oy, oz) : [ox, oy, oz])
      },
    )
    set('ApplyForceToEntityCenterOfMass', 'void', 'Entity entity, int type, float x, float y, float z, BOOL p5, BOOL local, BOOL scaleByMass, BOOL p8',
      (ctx, handle: number, type: number, x: number, y: number, z: number, _p5: boolean, local: boolean) => force(ctx, handle, type, [x, y, z], local),
    )
    set('SetRunSprintMultiplierForPlayer', 'void', 'Player player, float multiplier', (ctx, player: number, value: number) => {
      // Como no jogo, de 1 a 1,49.
      if (player === callerOf(this.#client, 'PlayerId')(ctx)) this.#sprint = value > 1 ? Math.min(value, 1.49) : 1
    })
    set('SetPedMoveRateOverride', 'void', 'Ped ped, float rate', (_ctx, handle: number, rate: number) => kept.set(world.byHandle(handle), 'rate', [rate > 0 ? Math.min(rate, 10) : 0, this.#frame]))
  }

  #drive(vehicle: ClientEntity, from: Vec3): void {
    if (this.#map.empty) return
    const [dx, dy] = [vehicle.x - from[0], vehicle.y - from[1]]
    const length = Math.hypot(dx, dy)
    // Confere até o para-choque, não só até o centro.
    const reach = (length + 2.3) / length
    if (this.#map.ray([from[0], from[1], from[2] + 0.3], [from[0] + dx * reach, from[1] + dy * reach, from[2] + 0.3]) !== undefined) {
      vehicle.speed = 0
      vehicle.moveTo(...from)
      return
    }
    const ground = this.#map.ground(vehicle.x, vehicle.y, from[2] + 1)
    if (ground !== undefined) vehicle.moveTo(vehicle.x, vehicle.y, Math.fround(ground - baseOf(vehicle)))
  }

  #follow(ped: ClientEntity, task: Task, seconds: number): void {
    if (this.#world.byHandle(ped.handle) !== ped || ped.health < 100 || ped.vehicle !== undefined || ped.frozen) {
      this.#stop(ped)
      return
    }
    // O multiplicador de corrida é do player, e só de quem corre.
    const by = (ped === this.#world.playerPed && task.speed >= RUN_SPEED ? this.#sprint : 1) * this.#rate(ped)
    ped.speed = paced(task.speed, by)
    let left = task.speed * by * seconds
    while (left > 0 && task.points.length > 0) {
      const [x, y] = task.points[0]!
      const distance = Math.hypot(x - ped.x, y - ped.y)
      if (distance > 1e-3) ped.face(x, y)
      if (distance <= left) {
        this.#walk(ped, [ped.x, ped.y, ped.z], x, y)
        task.points.shift()
        left -= distance
        continue
      }
      const from: Vec3 = [ped.x, ped.y, ped.z]
      this.#walk(ped, from, ped.x + ((x - ped.x) * left) / distance, ped.y + ((y - ped.y) * left) / distance)
      if (Math.hypot(ped.x - from[0], ped.y - from[1]) < left * 0.05) {
        // Encostado numa quina ao lado do ponto: segue para o próximo. Longe dele, a task desiste, como a do jogo.
        if (distance < 0.4) task.points.shift()
        else task.points.length = 0
      }
      left = 0
    }
    if (task.points.length === 0) this.#stop(ped)
  }

  #stop(ped: ClientEntity): void {
    if (this.#tasks.delete(ped)) ped.speed = 0
  }

  #jump(): void {
    const ped = this.#world.playerPed
    if (this.#fall !== 0 || this.#leap !== undefined) return
    this.#tasks.delete(ped)
    this.#errands.cancel(ped)
    this.#leap = { floor: ped.z - PED_HEIGHT, z: ped.z, jump: true }
    this.#fall = -LEAP
  }

  #drop(ped: ClientEntity, seconds: number): void {
    this.#under = undefined
    // Um script o pôs noutro lugar no meio do pulo.
    if (this.#leap !== undefined && this.#leap.z !== ped.z) [this.#fall, this.#leap, this.#push] = [0, undefined, undefined]
    if (this.#landing !== undefined && this.#landing.z !== ped.z) [this.#fall, this.#landing] = [0, undefined]
    if (!loose(ped)) {
      this.#fall = 0
      this.#leap = undefined
      this.#landing = undefined
      this.#known = false
      return
    }
    this.#surface(ped)
    if (this.#flight !== undefined) this.#land(ped, this.#flight)
    const feet = ped.z - PED_HEIGHT
    const mapped = this.#map.ground(ped.x, ped.y, feet + 0.55)
    this.#known = mapped !== undefined
    const ground = mapped ?? this.#shared(ped, this.#leap?.floor ?? this.#landing?.floor ?? feet)
    // Sem chão conhecido embaixo (o mapa base do GTA não está aqui) nem outro player por perto, fica na altura em que o script o pôs.
    if (this.#fall >= 0 && feet - ground < 0.02) {
      if (ground !== feet) ped.moveTo(ped.x, ped.y, Math.fround(ground + PED_HEIGHT))
      this.#fall = 0
      this.#leap = undefined
      this.#landing = undefined
      return
    }
    this.#under = ground
    this.#fall += GRAVITY * seconds
    const next = feet - this.#fall * seconds
    ped.moveTo(ped.x, ped.y, Math.fround((this.#fall < 0 ? next : Math.max(ground, next)) + PED_HEIGHT))
    if (this.#leap !== undefined) this.#leap.z = ped.z
    if (this.#landing !== undefined) this.#landing.z = ped.z
  }

  /** Um ped posto na altura do chão de quem chegou perto estava com os pés ali: sobe para cima dele. */
  #surface(ped: ClientEntity): void {
    if (this.#unsure === undefined) return
    if (this.#unsure !== ped.z) {
      this.#unsure = undefined
      return
    }
    const floor = this.#beside(ped)
    if (floor === undefined) return
    this.#unsure = undefined
    if (Math.abs(floor - ped.z) < PED_HEIGHT / 2) ped.moveTo(ped.x, ped.y, Math.fround(ped.z + PED_HEIGHT))
  }

  /**
   * Quem desliga o voo no ar cai no chão que se vê: o de quem está perto ou o de onde decolou. Longe dos dois o terreno
   * é desconhecido, e ele fica na altura em que parou, que é como se chega a um lugar alto.
   */
  #land(ped: ClientEntity, flight: { x: number; y: number; floor: number; moved: number }): void {
    this.#flight = undefined
    const feet = ped.z - PED_HEIGHT
    // Um script que só teleporta sem colisão não voou.
    if (flight.moved < 10 || this.#map.ground(ped.x, ped.y, feet + 0.55) !== undefined) return
    const beside = this.#beside(ped, true)
    let floor: number | undefined
    if (beside !== undefined && feet > beside - LEVELS) floor = beside
    else if (Math.hypot(ped.x - flight.x, ped.y - flight.y) < 100 && feet > flight.floor) floor = flight.floor
    if (floor !== undefined) this.#landing = { floor, z: ped.z }
  }

  /** O chão do outro player mais perto, até TOGETHER; com `sure`, só o de quem se sabe a altura. */
  #beside(ped: ClientEntity, sure = false): number | undefined {
    let found: number | undefined
    let near = TOGETHER
    for (const other of this.#world.entities) {
      if (other.type !== NetObjType.player || other.owner === undefined) continue
      const posture = this.#postureOf(other.owner)
      if (posture?.floor === undefined || (sure && posture.unsure)) continue
      const distance = Math.hypot(posture.at[0] - ped.x, posture.at[1] - ped.y)
      if (distance <= near) [found, near] = [posture.floor, distance]
    }
    return found
  }

  /**
   * O chão de um player onde não há mapa, a partir da altura `floor` que se sabe dele. Os scripts põem cada um numa altura
   * um pouco diferente, e no jogo todos cairiam no mesmo chão: aqui, quem está num mapa de verdade é a referência e,
   * sem ele, quem está mais alto desce ao de quem está mais baixo.
   */
  #shared(ped: ClientEntity, floor: number): number {
    let lowest = floor
    let real: number | undefined
    let near = TOGETHER
    for (const other of this.#world.entities) {
      if (other.type !== NetObjType.player || other.owner === undefined) continue
      // O lugar e a altura exatos de quem é o dono dele: a altura da rede vem arredondada para baixo, e os dois desceriam
      // para sempre.
      const posture = this.#postureOf(other.owner)
      const its = posture?.floor
      if (its === undefined || posture!.unsure || Math.abs(floor - its) >= LEVELS) continue
      const distance = Math.hypot(posture!.at[0] - ped.x, posture!.at[1] - ped.y)
      if (distance > TOGETHER) continue
      if (posture!.known && distance <= near) [real, near] = [its, distance]
      lowest = Math.min(lowest, its)
    }
    return real ?? lowest
  }

  /**
   * Os carros e os peds deste client que os scripts criaram perto de alguém caem até o chão dele, ou sobem do meio dele.
   * Quase todo script os cria na altura do player, que é a do meio do corpo.
   */
  #settle(seconds: number): void {
    const { playerPed } = this.#world
    for (const entity of this.#world.entities) {
      if (entity.owner !== undefined || entity === playerPed || entity.vehicle !== undefined || this.#errands.holds(entity) || this.roads.holds(entity)) continue
      const type = entityTypeOf(entity.type)
      if (type === EntityType.vehicle ? grounded(entity) : type === EntityType.ped && loose(entity)) this.#rest(entity, SINKS * seconds, this.#near(entity))
    }
  }

  /** O chão de quem está mais perto de uma entidade, a pé e pouco acima ou abaixo da base dela. */
  #near(entity: ClientEntity, base = entity.z + baseOf(entity)): number | undefined {
    let found: number | undefined
    let near = TOGETHER
    for (const other of this.#world.entities) {
      const mine = other === this.#world.playerPed
      if (other.type !== NetObjType.player || (!mine && other.owner === undefined)) continue
      const posture = mine ? this.posture : this.#postureOf(other.owner!)
      const floor = posture?.floor
      if (floor === undefined || Math.abs(base - floor) >= SETTLES) continue
      const distance = Math.hypot(posture!.at[0] - entity.x, posture!.at[1] - entity.y)
      if (distance < near) [found, near] = [floor, distance]
    }
    return found
  }

  /** Leva a base de uma entidade até o chão, no máximo `most` metros de cada vez: o do mapa ou, sem ele, `floor`. */
  #rest(entity: ClientEntity, most: number, floor: number | undefined, deep = SETTLES): boolean {
    const base = entity.z + baseOf(entity)
    const ground = this.#map.ground(entity.x, entity.y, base + 1) ?? floor
    if (ground === undefined || base - ground >= deep || ground - base >= SETTLES) return false
    const left = ground - base
    if (Math.abs(left) > 0.005) entity.moveTo(entity.x, entity.y, Math.fround(entity.z + Math.max(-most, Math.min(most, left))))
    return true
  }

  /**
   * O chão de um lugar sem mapa, até a altura `z`: os pés de quem está mais perto, ou a altura em que um script pediu a
   * colisão. O mapa do GTA não está aqui, mas onde alguém está em pé há chão.
   */
  #standing(x: number, y: number, z: number): number | undefined {
    let floor: number | undefined
    let near = NEARBY
    const see = (px: number, py: number, pz: number) => {
      const distance = Math.hypot(px - x, py - y)
      if (distance < near && pz <= z) [near, floor] = [distance, pz]
    }
    for (const entity of this.#world.entities) {
      if (entityTypeOf(entity.type) === EntityType.object || entity.vehicle !== undefined || entity.attachedTo !== undefined) continue
      see(entity.x, entity.y, entity.z + (entityTypeOf(entity.type) === EntityType.vehicle ? baseOf(entity) : boxOf(entity)[2]))
    }
    for (const place of this.#asked) see(...place)
    return floor
  }

  /** O chão abaixo de um ponto, como GetGroundZ: onde o jogo não teria a colisão carregada, nenhum. */
  #ground(x: number, y: number, z: number): number | undefined {
    const found = this.#map.ground(x, y, z) ?? this.#standing(x, y, z)
    if (found !== undefined) return found
    const { playerPed } = this.#world
    const loaded = [[playerPed.x, playerPed.y], ...this.#asked].some(([px, py]) => Math.hypot(px! - x, py! - y) < LOADED)
    // Sem nada por perto que diga a altura, o chão é onde o script pergunta: é o que deixa os scripts seguirem.
    return loaded ? z : undefined
  }

  /** O chão conhecido em que um ped posto em `z` pisaria. */
  #below(x: number, y: number, z: number): number | undefined {
    return this.#map.ground(x, y, z + STEP) ?? this.#standing(x, y, z + STEP)
  }

  /**
   * A altura da origem de um ped que um script põe em `z`. O jogo põe os pés ali, e a gravidade faz o resto; aqui, só
   * perto de um chão conhecido dá para saber se `z` é o chão ou a altura de quem já estava em pé nele.
   */
  #upright(x: number, y: number, z: number): number {
    const floor = this.#below(x, y, z)
    return floor !== undefined && z - floor < PED_HEIGHT / 2 ? z + PED_HEIGHT : z
  }

  /** Uma task de andar, que toma o lugar de passear, fugir ou dirigir. */
  #goTo(ped: ClientEntity | undefined, to: Vec3, pace: number, find: boolean): void {
    if (ped === undefined) return
    this.#errands.cancel(ped)
    this.#route(ped, to, pace, find)
  }

  #route(ped: ClientEntity, to: Vec3, pace: number, find: boolean): void {
    const feet: Vec3 = [ped.x, ped.y, ped.z - PED_HEIGHT]
    const target: Vec3 = [to[0], to[1], this.#map.ground(to[0], to[1], to[2] + 0.5) ?? to[2] - PED_HEIGHT]
    const speed = PACES[Math.max(0, Math.min(3, Math.round(pace)))]!
    this.#tasks.set(ped, { points: find && !this.#map.empty ? this.#map.path(feet, target) : [target], speed })
  }

  /** O que uma bala acerta primeiro no mapa, num veículo ou num objeto. O que alguém leva não a para. */
  #solid(from: Vec3, to: Vec3, skip: (entity: ClientEntity) => boolean) {
    const hit = this.#cast(from, to, FLAG.world | FLAG.vehicle | FLAG.object, (entity) => carried(entity) || skip(entity))
    return hit && { point: hit.point, distance: hit.distance, entity: hit.entity === 0 ? undefined : this.#world.byHandle(hit.entity) }
  }

  /** O que o segmento acerta primeiro: mapa ou entidade, conforme as flags. */
  #cast(from: Vec3, to: Vec3, flags: number, skip: (entity: ClientEntity) => boolean): RayHit | undefined {
    const map = flags & FLAG.world ? this.#map.ray(from, to) : undefined
    let best: RayHit | undefined = map === undefined ? undefined : { ...map, entity: 0 }
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
    const length = Math.hypot(...d)
    for (const entity of this.#world.entities) {
      if (!entity.collision || skip(entity)) continue
      const type = entityTypeOf(entity.type)
      const flag = type === EntityType.ped ? FLAG.ped : type === EntityType.vehicle ? FLAG.vehicle : FLAG.object
      if ((flags & flag) === 0) continue
      const s = rayBox(entity, boxOf(entity), from, d)
      if (s === undefined || s * length >= (best?.distance ?? Infinity)) continue
      best = {
        point: [from[0] + d[0] * s, from[1] + d[1] * s, from[2] + d[2] * s],
        normal: [-d[0] / length, -d[1] / length, -d[2] / length],
        distance: s * length,
        back: false,
        entity: entity.handle,
      }
    }
    return best
  }

  #natives(): void {
    const world = this.#world
    const entity = (handle: unknown) => world.byHandle(handle as number)
    const set = setterOf(this.#client)
    const TO = 'float x, float y, float z'
    const SEGMENT = 'float x1, float y1, float z1, float x2, float y2, float z2'

    set('SetControlNormal', 'BOOL', 'int pad, int control, float amount', (_pad: number, control: number, value: number) => {
      this.#next.set(control, value)
      return true
    })

    set('TaskFollowNavMeshToCoord', 'void', `Ped ped, ${TO}, float speed, int time, float radius, int flags, float heading`, (ped: number, x: number, y: number, z: number, speed: number) =>
      this.#goTo(entity(ped), [x, y, z], speed, true),
    )
    set('TaskGoToCoordAnyMeans', 'void', `Ped ped, ${TO}, float speed, Vehicle vehicle, BOOL longRange, int driving, float range`, (ped: number, x: number, y: number, z: number, speed: number) =>
      this.#goTo(entity(ped), [x, y, z], speed, true),
    )
    set('TaskGoStraightToCoord', 'void', `Ped ped, ${TO}, float speed, int timeout, float heading, float slide`, (ped: number, x: number, y: number, z: number, speed: number) =>
      this.#goTo(entity(ped), [x, y, z], speed, false),
    )
    set('TaskGoToEntity', 'void', 'Ped ped, Entity target, int duration, float distance, float speed, float p5, int p6', (ped: number, target: number, _duration: number, _distance: number, speed: number) => {
      const to = entity(target)
      if (to !== undefined) this.#goTo(entity(ped), [to.x, to.y, to.z], speed, true)
    })
    set('TaskFollowToOffsetOfEntity', 'void', `Ped ped, Entity target, ${TO}, float speed, int time, float distance, BOOL keep`, (ped: number, target: number, x: number, y: number, z: number, speed: number) => {
      const to = entity(target)
      if (to === undefined) return
      const [dx, dy, dz] = apply(to.rotation, x, y, z)
      this.#goTo(entity(ped), [to.x + dx, to.y + dy, to.z + dz], speed, true)
    })
    for (const name of ['ClearPedTasks', 'ClearPedTasksImmediately', 'SetEntityCoords', 'SetEntityCoordsNoOffset']) {
      before(this.#client, name, (handle: number) => {
        const ped = entity(handle)
        if (ped === undefined) return
        this.#errands.cancel(ped)
        this.#stop(ped)
        if (ped === world.playerPed) this.#push = undefined
      })
    }

    adapt(this.#client, 'SetEntityCoords', (handle: number, x: number, y: number, z: number, ...rest: unknown[]) => {
      const found = entity(handle)
      const at = found !== undefined && entityTypeOf(found.type) === EntityType.ped ? this.#upright(x, y, z) : z
      if (found === world.playerPed) this.#unsure = this.#below(x, y, z) === undefined ? Math.fround(at) : undefined
      return [handle, x, y, at, ...rest]
    })
    adapt(this.#client, 'CreatePed', (type: number, model: number, x: number, y: number, z: number, ...rest: unknown[]) => [type, model, x, y, this.#upright(x, y, z), ...rest])
    const ask = (x: number, y: number, z: number) => {
      const again = this.#asked.findIndex((place) => place[0] === x && place[1] === y && place[2] === z)
      if (again >= 0) this.#asked.splice(again, 1)
      else if (this.#asked.length === 16) this.#asked.shift()
      this.#asked.push([x, y, z])
    }
    for (const name of ['RequestCollisionAtCoord', 'RequestAdditionalCollisionAtCoord']) set(name, 'void', TO, ask)
    for (const name of ['SetFocusPosAndVel', 'NewLoadSceneStart', 'NewLoadSceneStartSphere']) before(this.#client, name, ask)
    const ground = (x: number, y: number, z: number, out: NativePointer<number>, normal?: NativePointer<LuaVector>) => {
      const found = this.#ground(x, y, z)
      out.set(Math.fround(found ?? 0))
      normal?.set(new LuaVector('vector3', 0, 0, found === undefined ? 0 : 1))
      return found !== undefined
    }
    set('GetGroundZFor_3dCoord', 'BOOL', `${TO}, float* ground, BOOL water`, (x: number, y: number, z: number, out: NativePointer<number>) => ground(x, y, z, out))
    set('GetGroundZAndNormalFor_3dCoord', 'BOOL', `${TO}, float* ground, Vector3* normal`, ground)
    const settle = (handle: number) => {
      const object = entity(handle)
      // Um modelo pendurado tem a base bem acima da origem, que é o que o script pôs na altura do player.
      const found = object && (this.#map.ground(object.x, object.y, object.z + 1) ?? this.#near(object) ?? this.#near(object, object.z))
      if (object !== undefined && found !== undefined) object.moveTo(object.x, object.y, Math.fround(found - baseOf(object)))
      return object !== undefined
    }
    for (const name of ['PlaceObjectOnGroundProperly', 'PlaceObjectOnGroundProperly_2']) set(name, 'BOOL', 'Object object', settle)
    set('SetVehicleOnGroundProperly', 'BOOL', 'Vehicle vehicle', (handle: number) => {
      const vehicle = entity(handle)
      return vehicle !== undefined && this.#rest(vehicle, Infinity, this.#near(vehicle), DEEP)
    })
    set('GetEntityHeightAboveGround', 'float', 'Entity entity', (handle: number) => {
      const found = entity(handle)
      const below = found && this.#map.ground(found.x, found.y, found.z)
      return found === undefined || below === undefined ? PED_HEIGHT : Math.fround(found.z - below)
    })
    // Scripts multiplicam por ela: com zero, a animação e o temporizador deles não andam.
    set('GetFrameTime', 'float', '', () => Math.fround(this.#seconds))
    set('IsPedFalling', 'BOOL', 'Ped ped', (handle: number) => entity(handle) === world.playerPed && this.falling)
    set('IsPedJumping', 'BOOL', 'Ped ped', (handle: number) => entity(handle) === world.playerPed && this.#leap?.jump === true)
    set('IsEntityInAir', 'BOOL', 'Entity entity', (handle: number) => entity(handle) === world.playerPed && (this.falling || this.#leap !== undefined))

    const start = (from: Vec3, to: Vec3, flags: number, ignore: number) => {
      // Um script que nunca lê o resultado não acumula raios.
      if (this.#rays.size > 256) this.#rays.delete(this.#rays.keys().next().value!)
      this.#rays.set(++this.#lastRay, this.#cast(from, to, flags, (entity) => entity.handle === ignore))
      return this.#lastRay
    }
    for (const name of ['StartShapeTestLosProbe', 'StartExpensiveSynchronousShapeTestLosProbe']) {
      set(name, 'int', `${SEGMENT}, int flags, Entity ignore, int options`, (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, flags: number, ignore: number) =>
        start([x1, y1, z1], [x2, y2, z2], flags, ignore),
      )
    }
    for (const name of ['StartShapeTestCapsule', 'StartShapeTestSweptSphere']) {
      set(name, 'int', `${SEGMENT}, float radius, int flags, Entity ignore, int options`, (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, _radius: number, flags: number, ignore: number) =>
        start([x1, y1, z1], [x2, y2, z2], flags, ignore),
      )
    }
    const result = (
      handle: number,
      hit: NativePointer<boolean>,
      end: NativePointer<LuaVector>,
      normal: NativePointer<LuaVector>,
      material: NativePointer<number> | undefined,
      found: NativePointer<number>,
    ) => {
      if (!this.#rays.has(handle)) return 0
      const ray = this.#rays.get(handle)
      this.#rays.delete(handle)
      hit.set(ray !== undefined)
      end.set(new LuaVector('vector3', ...(ray?.point ?? [0, 0, 0])))
      normal.set(new LuaVector('vector3', ...(ray?.normal ?? [0, 0, 0])))
      // Do que as coisas são feitas, só o vidro blindado de um carro é conhecido.
      const struck = ray && world.byHandle(ray.entity)
      const proof = struck !== undefined && entityTypeOf(struck.type) === EntityType.vehicle && glassAt(struck, inside([struck.x, struck.y, struck.z], struck.rotation, ray!.point)) === 'proof'
      material?.set(proof ? hash('CAR_GLASS_BULLETPROOF') : 0)
      found.set(ray?.entity ?? 0)
      return 2
    }
    set('GetShapeTestResult', 'int', 'int handle, BOOL* hit, Vector3* end, Vector3* normal, Entity* entity', (handle, hit, end, normal, found) => result(handle, hit, end, normal, undefined, found))
    set('GetShapeTestResultIncludingMaterial', 'int', 'int handle, BOOL* hit, Vector3* end, Vector3* normal, Hash* material, Entity* entity', result)

    const sees = (from: number, to: number) => {
      const [a, b] = [entity(from), entity(to)]
      if (a === undefined || b === undefined) return false
      return this.#map.ray([a.x, a.y, a.z + 0.6], [b.x, b.y, b.z + 0.6]) === undefined
    }
    set('HasEntityClearLosToEntity', 'BOOL', 'Entity from, Entity to, int flags', sees)
    set('HasEntityClearLosToEntityInFront', 'BOOL', 'Entity from, Entity to', sees)
  }
}

/** Fração do segmento `from + s * d` em que ele entra na caixa da entidade. */
function rayBox(entity: ClientEntity, [x0, y0, z0, x1, y1, z1]: Box, from: Vec3, d: Vec3): number | undefined {
  const m = entity.rotation
  // A inversa de uma rotação é a transposta.
  const local = (x: number, y: number, z: number): Vec3 => [
    m[0]! * x + m[3]! * y + m[6]! * z,
    m[1]! * x + m[4]! * y + m[7]! * z,
    m[2]! * x + m[5]! * y + m[8]! * z,
  ]
  const o = local(from[0] - entity.x, from[1] - entity.y, from[2] - entity.z)
  const v = local(...d)
  let [enter, leave] = [0, 1]
  for (const [axis, min, max] of [[0, x0, x1], [1, y0, y1], [2, z0, z1]] as const) {
    if (Math.abs(v[axis]) < 1e-9) {
      if (o[axis] < min || o[axis] > max) return undefined
      continue
    }
    const [a, b] = [(min - o[axis]) / v[axis], (max - o[axis]) / v[axis]]
    enter = Math.max(enter, Math.min(a, b))
    leave = Math.min(leave, Math.max(a, b))
  }
  return enter > leave ? undefined : enter
}

/** Cor de cada blip do jogo que os scripts mais usam, pelo número dela. */
const cm = (value: number) => Math.round(value * 100) / 100

/** Onde o player está, e se ali algum mapa diz o que é chão e o que é parede. */
export function placeOf(client: ResourceManager, map: GameMap) {
  const { x, y, z, rotation } = client.world!.playerPed
  return { x, y, z, heading: headingOf(rotation), map: map.ground(x, y, z) !== undefined }
}

/**
 * O que o desenho precisa saber do mundo de um client, menos as paredes e o chão dos mapas (GameMap.planOrder).
 */
export function describeWorld(
  engine: Engine,
  client: ResourceManager,
  { drawn, scene, pause, radar, combat, floor }: Body,
  name: string,
  players: ReadonlyMap<number, string>,
  map: GameMap,
  models: ModelNames,
) {
  const world = client.world!
  const ped = world.playerPed
  const names = new Map([...world.players.values()].map(({ netId, name }) => [world.pedOf(netId), name]))
  const KIND: Record<number, 'ped' | 'vehicle' | 'object'> = { [EntityType.ped]: 'ped', [EntityType.vehicle]: 'vehicle', [EntityType.object]: 'object' }
  const entities = [...world.entities].map((entity) => {
    const type = KIND[entityTypeOf(entity.type)]!
    return {
      type,
      self: entity === ped,
      player: entity === ped || names.has(entity),
      x: cm(entity.x),
      y: cm(entity.y),
      z: cm(entity.z),
      heading: Math.round(headingOf(entity.rotation)),
      box: boxOf(entity),
      ...(type === 'object' ? { m: entity.rotation.map((value) => Math.round(value * 1e4) / 1e4), shape: knownBox(entity) === undefined ? '' : props.nameOf(entity.model), alpha: entity.alpha / 255 } : {}),
      name: entity === ped ? name : (names.get(entity) ?? ''),
      // O nome do que alguém leva ficaria por cima dele.
      model: type === 'ped' || carried(entity) ? '' : (models.of(entity.model) ?? ''),
      plate: entity.plate.trim(),
      hidden: scene.hides(entity),
      dead: type === 'ped' && fallen(entity, client.time()),
      inside: entity.vehicle !== undefined,
    }
  })
  // O que o servidor conhece e está longe demais para este client (fora do escopo do OneSync).
  const near = new Set([...world.entities].map((entity) => entity.objectId))
  for (const entity of engine.server.gameState?.entities ?? []) {
    if (near.has(entity.objectId)) continue
    const [x, y, z] = fromSector(entity.state.position)
    const player = entity.type === NetObjType.player ? entity.owner && players.get(entity.owner.netId) : undefined
    const type = KIND[entityTypeOf(entity.type)]!
    entities.push({
      type,
      self: false,
      player: player !== undefined,
      x: cm(x!),
      y: cm(y!),
      z: cm(z!),
      heading: 0,
      ...(type === 'object' ? { m: [...IDENTITY], shape: '', alpha: 1 } : {}),
      box: (type === 'vehicle' ? vehicleBox(entity.state.model) : undefined) ?? [-0.5, -0.5, 0, 0.5, 0.5, 1],
      name: player ?? '',
      model: type === 'ped' ? '' : (models.of(entity.state.model) ?? ''),
      plate: entity.state.plate?.trim() ?? '',
      hidden: entity.type === NetObjType.player && entity.owner !== undefined && scene.hidesPlayer(entity.owner.netId),
      dead: false,
      inside: false,
    })
  }
  // Objetos por baixo, depois veículos e peds; o player por cima de todos.
  const layer = { object: 0, vehicle: 1, ped: 2 }
  entities.sort((a, b) => Number(a.self) - Number(b.self) || layer[a.type] - layer[b.type])
  return {
    ...placeOf(client, map),
    paused: pause.open,
    fade: Math.round(world.screen.level(client.time()) * 100) / 100,
    entities,
    blips: [...world.blips.all].filter((blip) => blip !== radar.north).map((blip) => ({
      x: blip.coords[0],
      y: blip.coords[1],
      name: blip.name ?? '',
      color: colorOf(blip),
      radius: blip.shape.kind === 'radius' ? blip.shape.radius : 0,
    })),
    drawn: drawn.describe(),
    radar: radar.describe(),
    scene: scene.describe(),
    built: map.stamp,
    ...combat.describe(),
    stock: props.stamp,
    feet: cm(floor),
  }
}
