import type { NativeContext, ResourceManager } from '../../engine/src/core/engine/index.ts'
import { type ClientEntity, type ClientWorld, PED_DEATH_HEALTH } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf, NetObjType } from '../../engine/src/core/engine/world/entity.ts'
import { apply } from '../../engine/src/core/engine/world/rotation.ts'
import { type GameMap, PED_HEIGHT } from '../geometry/map.ts'
import type { Vec3 } from '../geometry/rsc.ts'
import { vehicleBase, vehicleBox, vehicleModel } from '../models.ts'
import { before, callerOf, contextSetterOf, kept, setterOf } from '../natives.ts'
import { ragdolled } from './peds.ts'
import { DEFAULT_BOX, partOf, placeOfPart, TWO_WHEELS } from './vehicles.ts'

/** Os controles do GTA V que fazem algo sem script nenhum. */
const [JUMP, ENTER, DUCK, HEADLIGHT, EXIT, HANDBRAKE, HORN] = [22, 23, 36, 74, 75, 76, 86]
const [MOVE_X, MOVE_Y] = [30, 31]
/** Até onde o F acha um veículo, em metros da lataria, e quanto a altura pode diferir. */
const [REACH, LEVEL] = [5, 3]
/** Até onde o chão de quem estava a pé vale para o veículo em que ele entrou. */
const NEAR = 10
/** A folga entre a lataria e quem está à porta, e a distância em que ele já a alcança. */
const [ASIDE, AT_DOOR] = [0.45, 0.8]
/** Quanto dura cada parte, em ms: ir até a porta, no máximo; entrar; sair; e a porta aberta depois. */
const [WALK, GET_IN, GET_OUT, SHUT] = [8000, 700, 500, 400]
/** Acima disto, em m/s, quem sai se joga do carro; e o tempo que fica caído. */
const [BAIL, FALLEN] = [6, 1500]
/** Estados da trava: com estes ninguém entra; com 7 quebra-se o vidro; com 4 quem está dentro não sai. */
const LOCKED = new Set([2, 3, 4, 5, 10])
const [INSIDE, BREAKABLE, DRIVER_ONLY] = [4, 7, 9]
/** Flags do ped que impedem o motor de ligar com ele ao volante e de desligar quando ele sai. */
const [NO_START, NO_STOP] = [429, 241]
const EMERGENCY = 18
/** Os números das tasks do jogo que GetIsTaskActive recebe: sair e entrar num veículo. */
const [TASK_EXIT, TASK_ENTER] = [2, 160]

type Move =
  | { readonly kind: 'walk'; readonly vehicle: ClientEntity; readonly seat: number; readonly door: Vec3; readonly from: Vec3; readonly until: number }
  | { readonly kind: 'in' | 'out'; readonly vehicle: ClientEntity; readonly seat: number; readonly until: number }

interface Ground {
  readonly map: GameMap
  /** Leva um ped a pé até um ponto; `walking` diz se ele ainda vai. */
  goTo(ped: ClientEntity, to: Vec3): void
  walking(ped: ClientEntity): boolean
  stop(ped: ClientEntity): void
  /** Põe um veículo no chão: o do mapa ou, sem ele, na altura `floor`. Um preso, ou que voa ou boia, fica onde está, e o que volta é false. */
  land(vehicle: ClientEntity, floor: number): boolean
  /** Tira o player do chão, se ele está nele. */
  jump(): void
}

/**
 * O que o próprio jogo faz com as teclas do player, sem script: entrar e sair de veículos, pular, agachar, freio de mão,
 * buzina e farol. Um script que desabilita o controle, tranca o carro ou limpa as tasks manda mais do que a tecla.
 */
export class Actions {
  readonly #client: ResourceManager
  readonly #world: ClientWorld
  readonly #ground: Ground
  #move: Move | undefined
  /** O veículo do player no fim do último frame: um script pode tê-lo posto ou tirado de lá com a mesma tecla. */
  #was: ClientEntity | undefined
  /** Onde o player esteve a pé por último. */
  #stood: Vec3 = [0, 0, 0]
  /** Portas que o player abriu, e quando fecham. */
  readonly #doors = new Map<ClientEntity, { door: number; until: number }>()
  /** Controles desabilitados há pouco. O comando de um RegisterKeyMapping roda antes do frame da tecla, e o que ele desabilita vale para ela. */
  readonly #barred = new Map<number, number>()
  /** Frames em que o player ainda não pode entrar em nada, e o único veículo em que pode. */
  #mayNot = 0
  #only: ClientEntity | undefined
  #bailed = 0

  constructor(client: ResourceManager, ground: Ground) {
    this.#client = client
    this.#world = client.world!
    this.#ground = ground
    const { input } = this.#world
    const disable = input.disable.bind(input)
    input.disable = (control) => {
      disable(control)
      this.#barred.set(control, 2)
    }
    const enable = input.enable.bind(input)
    input.enable = (control) => {
      enable(control)
      this.#barred.delete(control)
    }
    this.#natives()
  }

  /** Se o player está entrando num veículo ou saindo dele: as teclas que ele já segurava não o movem. */
  get busy(): boolean {
    return this.#move !== undefined
  }

  /** O veículo que o player dirige, se é ele quem dirige. */
  get #driven(): ClientEntity | undefined {
    const { vehicle, seat } = this.#world.playerPed
    return seat === -1 ? vehicle : undefined
  }

  /** O começo de um frame, com as teclas do último e o que os scripts desabilitaram nele. */
  turn(now: number, menu: boolean): void {
    const ped = this.#world.playerPed
    const same = ped.vehicle === this.#was
    // Um script o pôs ao volante, como quem cria o carro para ele.
    if (!same && ped.vehicle !== undefined) this.#level(ped.vehicle)
    if (this.#move !== undefined) this.#go(this.#move, now)
    else if (!menu && same && this.#world.playerControl && ped.health >= PED_DEATH_HEALTH && !ragdolled(ped, now)) this.#keys(ped, now)
    this.#own()
    this.#was = ped.vehicle
    if (ped.vehicle === undefined) this.#stood = [ped.x, ped.y, ped.z]
    if (this.#mayNot > 0) this.#mayNot--
    for (const [control, frames] of this.#barred) {
      if (frames === 1) this.#barred.delete(control)
      else this.#barred.set(control, frames - 1)
    }
    for (const [vehicle, { door, until }] of this.#doors) {
      if (until > now) continue
      vehicle.parts.openDoors.delete(door)
      this.#doors.delete(vehicle)
    }
  }

  /** Roda um frame do motor, com o freio de mão puxado se o player o segura. */
  brake(run: () => void): void {
    const parts = this.#driven?.parts
    if (parts === undefined || parts.handbrake || this.busy || !this.#world.input.pressed(HANDBRAKE, false)) return run()
    parts.handbrake = true
    run()
    parts.handbrake = false
  }

  #pressed(control: number): boolean {
    return !this.#barred.has(control) && this.#world.input.justPressed(control, false)
  }

  #keys(ped: ClientEntity, now: number): void {
    const { vehicle } = ped
    if (vehicle === undefined) {
      if (ped.frozen || ped.attachedTo !== undefined) return
      if (this.#pressed(ENTER)) this.#enter(ped, now)
      else if (this.#pressed(JUMP)) {
        kept.set(ped, 'stealth', false)
        this.#ground.jump()
      } else if (this.#pressed(DUCK)) kept.set(ped, 'stealth', !kept.get(ped, 'stealth', false))
      return
    }
    if (this.#pressed(EXIT)) return this.#exit(ped, vehicle, now)
    if (this.#driven === undefined) return
    if (this.#pressed(HEADLIGHT)) kept.set(vehicle, 'beams', (kept.get(vehicle, 'beams', 0) + 1) % 3)
    if (this.#pressed(HORN) && vehicleModel(vehicle.model)?.type === EMERGENCY) vehicle.parts.siren = !vehicle.parts.siren
  }

  /** O F a pé: o veículo mais perto, ao volante ou, com outro player dirigindo, no primeiro banco livre. */
  #enter(ped: ClientEntity, now: number): void {
    if (this.#mayNot > 0) return
    let best: ClientEntity | undefined
    let near = REACH
    for (const entity of this.#world.entities) {
      if (entityTypeOf(entity.type) !== EntityType.vehicle || seatsOf(entity) === 0 || Math.abs(entity.z - ped.z) > LEVEL) continue
      if (this.#only !== undefined && entity !== this.#only) continue
      const distance = away(entity, ped)
      if (distance < near) [best, near] = [entity, distance]
    }
    const seat = best && this.#seat(best)
    if (best === undefined || seat === undefined) return
    const door = this.#side(best, seat, ped)
    this.#move = { kind: 'walk', vehicle: best, seat, door, from: [best.x, best.y, best.z], until: now + WALK }
    if (flat(ped, door) > AT_DOOR) this.#ground.goTo(ped, door)
  }

  #seat(vehicle: ClientEntity): number | undefined {
    // Um ped que não é de ninguém é tirado do volante, como no jogo.
    const free = (seat: number) => vehicle.occupants.get(seat)?.type !== NetObjType.player
    if (free(-1)) return -1
    if (vehicle.parts.doorLock === DRIVER_ONLY) return undefined
    for (let seat = 0; seat < seatsOf(vehicle) - 1; seat++) if (!vehicle.occupants.has(seat)) return seat
    return undefined
  }

  /** O lado por onde o player entra: para o volante, também o do passageiro, se é o mais perto e o banco está livre. */
  #side(vehicle: ClientEntity, seat: number, ped: ClientEntity): Vec3 {
    const own = doorOf(vehicle, seat)
    if (seat !== -1 || twoWheels(vehicle) || vehicle.occupants.has(0) || seatsOf(vehicle) < 2) return own
    const other = doorOf(vehicle, 0)
    return flat(ped, other) < flat(ped, own) ? other : own
  }

  #go(move: Move, now: number): void {
    const { vehicle, seat } = move
    const ped = this.#world.playerPed
    const gone = this.#world.byHandle(vehicle.handle) !== vehicle || ped.health < PED_DEATH_HEALTH || ragdolled(ped, now) || !this.#world.playerControl
    // Um script o pôs noutro lugar no meio do caminho.
    if (gone || ped.vehicle !== (move.kind === 'out' ? vehicle : undefined)) return this.cancel()
    if (move.kind === 'walk') {
      const moved = Math.hypot(vehicle.x - move.from[0], vehicle.y - move.from[1]) > 1
      const there = flat(ped, move.door) <= AT_DOOR
      // Uma tecla de andar apertada no caminho é uma desistência; a que já vinha apertada, não.
      if (this.#pressed(MOVE_X) || this.#pressed(MOVE_Y)) return this.cancel()
      if (moved || now > move.until || (!there && !this.#ground.walking(ped))) return this.cancel()
      if (!there) return
      this.#ground.stop(ped)
      ped.face(vehicle.x, vehicle.y)
      // Trancado: ele mexe na maçaneta e fica do lado de fora.
      if (this.#mayNot > 0 || LOCKED.has(vehicle.parts.doorLock) || kept.get(vehicle, 'locked', false)) return this.cancel()
      if (vehicle.parts.doorLock === BREAKABLE) vehicle.parts.smashedWindows.add(seat + 1)
      this.#open(vehicle, seat, now + GET_IN + SHUT)
      this.#move = { kind: 'in', vehicle, seat, until: now + (twoWheels(vehicle) ? GET_IN / 2 : GET_IN) }
      return
    }
    if (now < move.until) return
    this.#move = undefined
    if (move.kind === 'out') return this.#leave(ped, vehicle)
    const other = vehicle.occupants.get(seat)
    if (other?.type === NetObjType.player) return
    if (other !== undefined) {
      other.leaveVehicle()
      this.#beside(other, vehicle, seat)
    }
    this.#stood = [ped.x, ped.y, ped.z]
    this.#level(vehicle)
    const { engineOn } = vehicle.parts
    kept.set(ped, 'stealth', false)
    ped.enterVehicle(vehicle, seat)
    if (ped.configFlags.has(NO_START)) vehicle.parts.engineOn = engineOn
  }

  /** Assenta o veículo no chão de quem entra: sem mapa, ninguém mais sabe onde ele é. Do que não se assenta, guarda a altura em que ele sai. */
  #level(vehicle: ClientEntity): void {
    const [x, y, z] = this.#stood
    if (Math.hypot(vehicle.x - x, vehicle.y - y) < NEAR && Math.abs(vehicle.z - z) < LEVEL) kept.set(vehicle, 'floor', this.#ground.land(vehicle, z - PED_HEIGHT) ? undefined : z - vehicle.z)
  }

  /** O F dentro de um veículo: devagar, ele para e o player desce; depressa, o player se joga. */
  #exit(ped: ClientEntity, vehicle: ClientEntity, now: number): void {
    if (vehicle.parts.doorLock === INSIDE) return
    if (Math.abs(vehicle.speed) > BAIL) {
      this.#leave(ped, vehicle)
      kept.set(ped, 'ragdoll', now + FALLEN)
      this.#bailed = now + FALLEN
      return
    }
    if (this.#driven === vehicle) vehicle.speed = 0
    this.#open(vehicle, ped.seat, now + GET_OUT + SHUT)
    this.#move = { kind: 'out', vehicle, seat: ped.seat, until: now + (twoWheels(vehicle) ? GET_OUT / 2 : GET_OUT) }
  }

  #leave(ped: ClientEntity, vehicle: ClientEntity): void {
    const { seat } = ped
    if (seat === -1) {
      // Sem ninguém ao volante, nada aqui o moveria.
      vehicle.speed = 0
      if (!ped.configFlags.has(NO_STOP)) vehicle.parts.engineOn = false
    }
    ped.leaveVehicle()
    this.#beside(ped, vehicle, seat)
  }

  /** Põe quem saiu ao lado da porta dele, ou do outro lado se há uma parede ali. */
  #beside(ped: ClientEntity, vehicle: ClientEntity, seat: number): void {
    const { map } = this.#ground
    const spots = [doorOf(vehicle, seat), doorOf(vehicle, seat === 0 ? -1 : 0)]
    const chest = vehicle.z + 0.3
    const [x, y] = spots.find(([x, y]) => map.empty || map.ray([vehicle.x, vehicle.y, chest], [x, y, chest]) === undefined) ?? spots[0]!
    const feet = map.empty ? undefined : map.ground(x, y, vehicle.z + 0.5)
    const height = kept.get(vehicle, 'floor', (vehicleBase(vehicle.model) ?? DEFAULT_BOX[2]) + PED_HEIGHT)
    ped.rotation = vehicle.rotation
    ped.moveTo(Math.fround(x), Math.fround(y), Math.fround(feet === undefined ? vehicle.z + height : feet + PED_HEIGHT))
  }

  #open(vehicle: ClientEntity, seat: number, until: number): void {
    const door = seat + 1
    if (twoWheels(vehicle) || door > 3 || vehicle.parts.brokenDoors.has(door) || (vehicle.parts.openDoors.has(door) && !this.#doors.has(vehicle))) return
    vehicle.parts.openDoors.add(door)
    this.#doors.set(vehicle, { door, until })
  }

  /** O banco do carro em que o player entra agora, já à porta. */
  get entering(): number | undefined {
    return this.#move?.kind === 'in' && !twoWheels(this.#move.vehicle) ? this.#move.seat : undefined
  }

  cancel(): void {
    if (this.#move?.kind === 'walk') this.#ground.stop(this.#world.playerPed)
    this.#move = undefined
  }

  /** Quem dirige passa a ser o dono do veículo na rede, como no jogo: sem isso, o dono de antes o puxaria de volta. */
  #own(): void {
    const vehicle = this.#driven
    if (vehicle?.owner === undefined || vehicle.objectId === undefined) return
    const { session } = this.#client
    const entity = session?.server.gameState?.byObjectId(vehicle.objectId)
    const player = [...(session?.players ?? [])].find(({ client }) => client === this.#client)
    if (entity !== undefined && player !== undefined && entity.owner !== player) entity.owner = player
  }

  #natives(): void {
    const set = setterOf(this.#client)
    const world = this.#world
    const now = () => this.#client.time()
    const own = (ped: number) => world.byHandle(ped) === world.playerPed
    const entering = (ped: number) => (own(ped) && this.#move !== undefined && this.#move.kind !== 'out' ? this.#move : undefined)
    set('IsPedJumpingOutOfVehicle', 'BOOL', 'Ped ped', (ped: number) => own(ped) && this.#bailed > now())
    set('GetVehiclePedIsTryingToEnter', 'Vehicle', 'Ped ped', (ped: number) => entering(ped)?.vehicle.handle ?? 0)
    set('GetSeatPedIsTryingToEnter', 'int', 'Ped ped', (ped: number) => entering(ped)?.seat ?? -3)
    const inside = (ped: number) => (entering(ped)?.kind === 'in' ? this.#move!.vehicle.handle : 0)
    set('GetVehiclePedIsEntering', 'Vehicle', 'Ped ped', inside)
    set('IsPedGettingIntoAVehicle', 'BOOL', 'Ped ped', (ped: number) => entering(ped) !== undefined)
    const using = callerOf(this.#client, 'GetVehiclePedIsUsing')
    const seated = callerOf(this.#client, 'IsPedInAnyVehicle')
    const withContext = contextSetterOf(this.#client)
    withContext('GetVehiclePedIsUsing', 'Vehicle', 'Ped ped', (ctx, ped: number) => using(ctx, ped) || inside(ped))
    withContext('IsPedInAnyVehicle', 'BOOL', 'Ped ped, BOOL atGetIn', (ctx, ped: number, atGetIn: boolean) => seated(ctx, ped, atGetIn) || (atGetIn && inside(ped) !== 0))
    set('GetIsTaskActive', 'BOOL', 'Ped ped, int task', (ped: number, task: number) => (task === TASK_ENTER ? entering(ped) !== undefined : task === TASK_EXIT && own(ped) && this.#move?.kind === 'out'))
    set('SetPlayerMayNotEnterAnyVehicle', 'void', 'Player player', () => void (this.#mayNot = 2))
    set('SetPlayerMayOnlyEnterThisVehicle', 'void', 'Player player, Vehicle vehicle', (_player: number, vehicle: number) => void (this.#only = world.byHandle(vehicle)))
    // Uma ordem de um script toma o lugar da tecla.
    const orders = 'ClearPedTasks ClearPedTasksImmediately SetPedIntoVehicle TaskWarpPedIntoVehicle TaskEnterVehicle TaskFollowNavMeshToCoord TaskGoToCoordAnyMeans TaskGoStraightToCoord TaskGoToEntity'
    for (const name of orders.split(' ')) {
      before(this.#client, name, (ped: number) => void (own(ped) && this.cancel()))
    }

    // O motor deixa quem desce no meio do carro.
    const leaving = (name: string, params: string) => {
      const leave = callerOf(this.#client, name)
      withContext(name, 'void', params, (ctx: NativeContext, handle: number, ...rest: unknown[]) => {
        const ped = world.byHandle(handle)
        const { vehicle, seat = -1 } = ped ?? {}
        leave(ctx, handle, ...rest)
        if (ped === undefined || vehicle === undefined || ped.vehicle !== undefined) return
        if (seat === -1) vehicle.speed = 0
        this.#beside(ped, vehicle, seat)
      })
    }
    leaving('TaskLeaveVehicle', 'Ped ped, Vehicle vehicle, int flags')
    leaving('TaskLeaveAnyVehicle', 'Ped ped, int delay, int flags')

    const vehicleOf = (handle: number) => {
      const found = world.byHandle(handle)
      return found !== undefined && entityTypeOf(found.type) === EntityType.vehicle ? found : undefined
    }
    set('IsHornActive', 'BOOL', 'Vehicle vehicle', (handle: number) => {
      const vehicle = vehicleOf(handle)
      return vehicle !== undefined && vehicle === this.#driven && !this.busy && world.input.pressed(HORN, false)
    })
    const lights = callerOf(this.#client, 'GetVehicleLightsState')
    withContext('GetVehicleLightsState', 'BOOL', 'Vehicle vehicle, BOOL* on, BOOL* high', (ctx, handle: number, on, high) => {
      const found = lights(ctx, handle, on, high)
      const vehicle = vehicleOf(handle)
      const beams = vehicle === undefined || vehicle.parts.lights === 1 ? 0 : kept.get(vehicle, 'beams', 0)
      if (beams > 0) on.set(true)
      if (beams > 1) high.set(true)
      return found
    })
  }
}

const boxOf = (vehicle: ClientEntity) => vehicleBox(vehicle.model) ?? DEFAULT_BOX
const seatsOf = (vehicle: ClientEntity) => vehicleModel(vehicle.model)?.seats ?? 4
const flat = (ped: ClientEntity, [x, y]: Vec3) => Math.hypot(ped.x - x, ped.y - y)

function twoWheels(vehicle: ClientEntity): boolean {
  const kind = vehicleModel(vehicle.model)?.kind
  return kind !== undefined && TWO_WHEELS.has(kind)
}

/** A distância de um ped até a lataria. */
function away(vehicle: ClientEntity, ped: ClientEntity): number {
  const m = vehicle.rotation
  const [dx, dy] = [ped.x - vehicle.x, ped.y - vehicle.y]
  const [x0, y0, , x1, y1] = boxOf(vehicle)
  const [a, b] = [m[0]! * dx + m[3]! * dy, m[1]! * dx + m[4]! * dy]
  return Math.hypot(Math.max(x0 - a, 0, a - x1), Math.max(y0 - b, 0, b - y1))
}

/** Onde fica, no mundo, quem está à porta de um banco: os pares são os da direita, menos o do motorista, à esquerda. */
function doorOf(vehicle: ClientEntity, seat: number): Vec3 {
  const right = seat % 2 === 0 && !twoWheels(vehicle)
  const [x0, , , x1] = boxOf(vehicle)
  const part = partOf(vehicle, `door_dside_${seat > 0 ? 'r' : 'f'}`)
  const along = placeOfPart(vehicle, Math.max(0, part))[1]
  const [dx, dy] = apply(vehicle.rotation, right ? x1 + ASIDE : x0 - ASIDE, along, 0)
  return [vehicle.x + dx, vehicle.y + dy, vehicle.z]
}
