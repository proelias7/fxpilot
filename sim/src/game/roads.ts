import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf } from '../../engine/src/core/engine/world/entity.ts'
import type { Input } from '../../engine/src/core/engine/world/input.ts'
import { apply, fromHeading, headingOf } from '../../engine/src/core/engine/world/rotation.ts'
import type { GameMap } from '../geometry/map.ts'
import type { Handling } from '../handling.ts'
import { axlesOf, handlingOf, handlingStamp, type VehicleKind, vehicleBox, vehicleModel } from '../models.ts'
import { callerOf, contextSetterOf, kept, setterOf, vector } from '../natives.ts'
import { Driving, type Obstacle, type Pedals, RELEASED, type Terrain, type Tune, type Vec } from './driving.ts'

/** O que esta física move: o que anda sobre rodas. O resto segue com a direção simples do motor. */
const ROLLS = new Set<VehicleKind>(['CAR', 'BIKE', 'BICYCLE', 'QUADBIKE', 'AMPHIBIOUS_AUTOMOBILE', 'AMPHIBIOUS_QUADBIKE', 'SUBMARINECAR'])
const BIKES = new Set<VehicleKind>(['BIKE', 'BICYCLE'])
const [GAS, BRAKE, STEER] = [71, 72, 59]
/** Os números das rodas que os scripts usam, na ordem das rodas daqui. */
const TYRES = [0, 1, 4, 5]
const DEFAULT_BOX = [-1, -2.3, -0.6, 1, 2.3, 0.9] as const
/** Só o que está a até estes metros pode ser batido neste frame. */
const NEAR = 16
/** Uma batida abaixo disto, em m/s, não amassa, e quanto de lataria cada m/s a mais tira. */
const [SOFT, HURTS] = [3, 9]
/** Um objeto com menos volume que isto, em m³, não para um carro. */
const SMALL = 0.35

interface Moving {
  readonly body: Driving
  readonly model: number
  stamp: number
  changes: number
  own: Handling
  /** A velocidade que a entidade tinha no fim do último frame: outra quer dizer que um script a mudou. */
  speed: number
}

/** Os veículos deste client que andam: o que o player dirige e os que alguém empurrou ou bateu, até pararem. */
export class Roads {
  readonly #client: ResourceManager
  readonly #terrain: Terrain
  readonly #moving = new Map<ClientEntity, Moving>()
  /** Os veículos que uma task leva: eles não têm física. */
  readonly #led: (vehicle: ClientEntity) => boolean
  readonly #boxOf: (entity: ClientEntity) => Vec6 | undefined
  #pedals: Pedals | undefined
  #frame = 0

  constructor(client: ResourceManager, map: GameMap, led: (vehicle: ClientEntity) => boolean, boxOf: (entity: ClientEntity) => Vec6 | undefined) {
    this.#client = client
    this.#terrain = map
    this.#led = led
    this.#boxOf = boxOf
    const { input } = client.world!
    // Quem o motor deixa dirigir neste frame: os pedais são lidos aqui, com o que os scripts desabilitaram.
    ;(input as Input & { rolls?: (vehicle: ClientEntity) => boolean }).rolls = (vehicle) => {
      if (!this.rolls(vehicle)) {
        // Congelado ou preso de repente, ele para ali, inclinado como estava.
        if (!this.#moving.delete(vehicle)) return false
        vehicle.speed = 0
        return true
      }
      const pedal = (control: number) => Math.max(0, Math.min(1, input.normal(control, false) || (input.pressed(control, false) ? 1 : 0)))
      this.#pedals = { gas: pedal(GAS), brake: pedal(BRAKE), steer: Math.max(-1, Math.min(1, input.normal(STEER, false))), handbrake: vehicle.parts.handbrake }
      return true
    }
    this.#natives()
  }

  /** Se a física vale para um veículo agora. */
  rolls(vehicle: ClientEntity): boolean {
    return (
      entityTypeOf(vehicle.type) === EntityType.vehicle && !vehicle.frozen && vehicle.collision && vehicle.attachedTo === undefined && vehicle.owner === undefined &&
      ROLLS.has(vehicleModel(vehicle.model)?.kind ?? 'CAR') && !this.#led(vehicle)
    )
  }

  /** O corpo de um veículo que anda. */
  of(vehicle: ClientEntity | undefined): Driving | undefined {
    return vehicle && this.#moving.get(vehicle)?.body
  }

  /** Se um veículo está onde a física o deixou: ninguém mais o assenta. */
  holds(vehicle: ClientEntity): boolean {
    const at = kept.get<Vec | undefined>(vehicle, 'rolled', undefined)
    return this.#moving.has(vehicle) || (at !== undefined && at[0] === vehicle.x && at[1] === vehicle.y && at[2] === vehicle.z)
  }

  #wake(vehicle: ClientEntity): Driving | undefined {
    if (!this.rolls(vehicle)) return undefined
    const known = this.#moving.get(vehicle)
    const changes = kept.get(vehicle, 'handlingChanges', 0)
    if (known !== undefined && known.model === vehicle.model) {
      if (known.stamp !== handlingStamp || known.changes !== changes) {
        if (known.stamp !== handlingStamp) known.own = handlingOf(vehicle.model).fields
        Object.assign(known, { stamp: handlingStamp, changes })
        known.body.tune(changed(known.own, vehicle))
      }
      return known.body
    }
    const { fields } = handlingOf(vehicle.model)
    const body = new Driving([vehicle.x, vehicle.y, vehicle.z], vehicle.rotation, vehicleBox(vehicle.model) ?? DEFAULT_BOX, axlesOf(vehicle.model), changed(fields, vehicle), BIKES.has(vehicleModel(vehicle.model)?.kind ?? 'CAR'))
    this.#moving.set(vehicle, { body, model: vehicle.model, stamp: handlingStamp, changes, own: fields, speed: 0 })
    if (vehicle.speed !== 0) this.#along(body, vehicle.speed)
    return body
  }

  #along(body: Driving, speed: number): void {
    const more = speed - body.forward
    const m = body.rotation
    body.velocity = [body.velocity[0] + m[1]! * more, body.velocity[1] + m[4]! * more, body.velocity[2] + m[7]! * more]
    body.wake()
  }

  /** Um frame, depois de o motor ler as teclas. */
  turn(seconds: number): void {
    this.#frame++
    const { playerPed } = this.#client.world!
    const driven = playerPed.vehicle !== undefined && playerPed.seat === -1 ? playerPed.vehicle : undefined
    const pedals = this.#pedals
    this.#pedals = undefined
    if (driven !== undefined) this.#wake(driven)
    for (const [vehicle, moving] of this.#moving) {
      if (!this.rolls(vehicle) || this.#client.world!.byHandle(vehicle.handle) !== vehicle) {
        this.#moving.delete(vehicle)
        vehicle.speed = 0
        continue
      }
      const body = this.#wake(vehicle)!
      // Um script o pôs noutro lugar, virou ou deu outra velocidade a ele.
      if (vehicle.x !== Math.fround(body.at[0]) || vehicle.y !== Math.fround(body.at[1]) || vehicle.z !== Math.fround(body.at[2]) || vehicle.rotation !== body.rotation) {
        body.place([vehicle.x, vehicle.y, vehicle.z], vehicle.rotation)
      }
      if (vehicle.speed !== moving.speed) this.#along(body, vehicle.speed)
      body.turn(seconds, vehicle === driven ? (pedals ?? RELEASED) : { ...RELEASED, handbrake: vehicle.parts.handbrake }, this.#tuneOf(vehicle), this.#terrain, body.asleep ? [] : this.#near(vehicle))
      vehicle.rotation = body.rotation
      const [x, y, z] = body.at.map(Math.fround) as Vec
      if (x !== vehicle.x || y !== vehicle.y || z !== vehicle.z) vehicle.moveTo(x, y, z)
      // Quem vai nele olha para onde ele aponta.
      const heading = fromHeading(headingOf(body.rotation))
      for (const ped of vehicle.occupants.values()) ped.rotation = heading
      vehicle.speed = moving.speed = body.asleep ? 0 : body.forward
      if (body.impact > SOFT) this.#hurt(vehicle, body)
      if (body.asleep && vehicle !== driven) {
        kept.set(vehicle, 'rolled', [vehicle.x, vehicle.y, vehicle.z])
        this.#moving.delete(vehicle)
      }
    }
  }

  #tuneOf(vehicle: ClientEntity): Tune {
    const { parts } = vehicle
    const [torque, frame] = kept.get(vehicle, 'torque', [1, -2] as const)
    return {
      running: parts.engineOn && !parts.undriveable && parts.engineHealth > 0,
      // Os dois primeiros são porcentagens a mais; o torque, como no jogo, vale para o frame em que o script o põe.
      power: Math.max(0, (1 + kept.get(vehicle, 'power', 0) / 100) * (1 + kept.get(vehicle, 'GetVehicleTopSpeedModifier', 0) / 100) * (this.#frame - frame <= 1 ? torque : 1)),
      grip: kept.get(vehicle, 'reduceGrip', false) ? 0.35 : kept.get(vehicle, 'GetDriftTyresEnabled', false) ? 0.7 : 1,
      gravity: kept.get(vehicle, 'gravity', 9.8) / 9.8,
      fastest: kept.get(vehicle, 'fastest', 0),
      flat: parts.burstTyres.size === 0 ? [] : TYRES.map((tyre) => parts.burstTyres.has(tyre)),
    }
  }

  /** Os veículos e objetos em que ele pode bater. */
  #near(vehicle: ClientEntity): Obstacle[] {
    const found: Obstacle[] = []
    for (const other of this.#client.world!.entities) {
      if (other === vehicle || !other.collision || other.attachedTo !== undefined) continue
      const type = entityTypeOf(other.type)
      if (type === EntityType.ped || Math.abs(other.x - vehicle.x) > NEAR || Math.abs(other.y - vehicle.y) > NEAR) continue
      const box = this.#boxOf(other)
      if (box === undefined) continue
      if (type === EntityType.object && (box[3] - box[0]) * (box[4] - box[1]) * (box[5] - box[2]) < SMALL) continue
      const pushed = type === EntityType.vehicle && !other.frozen
      const known = this.of(other)
      found.push({
        at: [other.x, other.y, other.z],
        rotation: other.rotation,
        box,
        velocity: known?.velocity ?? (type === EntityType.vehicle ? apply(other.rotation, 0, other.speed, 0) : [0, 0, 0]),
        mass: pushed ? (known?.mass ?? (handlingOf(other.model).fields.get('fMass') as number)) : Infinity,
        // O de outro client só ele empurra: lá, este carro também bate no dele.
        hit: (impulse) => this.#wake(other)?.push(impulse),
      })
    }
    return found
  }

  #hurt(vehicle: ClientEntity, body: Driving): void {
    const { parts } = vehicle
    if (kept.get(vehicle, 'invincible', false) || !kept.get(vehicle, 'damageable', true)) return
    const get = (name: string) => Math.max(0, (this.#moving.get(vehicle)!.own.get(name) as number | undefined) ?? 1)
    const by = (body.impact - SOFT) * HURTS * get('fCollisionDamageMult')
    parts.bodyHealth = Math.max(0, parts.bodyHealth - by)
    if (body.frontal) parts.engineHealth = Math.max(-4000, parts.engineHealth - by * 0.5 * get('fEngineDamageMult'))
  }

  #natives(): void {
    const set = setterOf(this.#client)
    const world = this.#client.world!
    const vehicleOf = (handle: number) => {
      const found = world.byHandle(handle)
      return found !== undefined && entityTypeOf(found.type) === EntityType.vehicle ? found : undefined
    }
    const FIELD = 'Vehicle vehicle, char* class_, char* field'
    const read = (handle: number, field: string | null) => {
      const vehicle = vehicleOf(handle)
      if (vehicle === undefined || field === null) return 0
      return changed(handlingOf(vehicle.model).fields, vehicle).get(field) ?? 0
    }
    const number = (handle: number, _class: string | null, field: string | null) => {
      const value = read(handle, field)
      return typeof value === 'number' ? value : 0
    }
    set('GetVehicleHandlingFloat', 'float', FIELD, number)
    set('GetVehicleHandlingInt', 'int', FIELD, (...args: [number, string | null, string | null]) => Math.trunc(number(...args)))
    set('GetVehicleHandlingVector', 'Vector3', FIELD, (handle: number, _class: string | null, field: string | null) => {
      const value = read(handle, field)
      return vector(typeof value === 'number' ? [0, 0, 0] : value)
    })
    const change = (handle: number, _class: string | null, field: string | null, value: number | Vec) => {
      const vehicle = vehicleOf(handle)
      if (vehicle === undefined || field === null) return
      kept.set(vehicle, 'handling', new Map(kept.get<Handling>(vehicle, 'handling', new Map())).set(field, value))
      kept.set(vehicle, 'handlingChanges', kept.get(vehicle, 'handlingChanges', 0) + 1)
    }
    set('SetVehicleHandlingFloat', 'void', `${FIELD}, float value`, change)
    set('SetVehicleHandlingInt', 'void', `${FIELD}, int value`, change)
    set('SetVehicleHandlingField', 'void', `${FIELD}, float value`, change)
    set('SetVehicleHandlingVector', 'void', `${FIELD}, Vector3 value`, (handle: number, name: string | null, field: string | null, { x, y, z }: { x: number; y: number; z: number }) => change(handle, name, field, [x, y, z]))

    set('SetVehicleEnginePowerMultiplier', 'void', 'Vehicle vehicle, float value', (handle: number, value: number) => kept.set(vehicleOf(handle), 'power', value))
    set('SetVehicleEngineTorqueMultiplier', 'void', 'Vehicle vehicle, float value', (handle: number, value: number) => kept.set(vehicleOf(handle), 'torque', [value, this.#frame]))
    set('SetVehicleReduceGrip', 'void', 'Vehicle vehicle, BOOL on', (handle: number, on: boolean) => kept.set(vehicleOf(handle), 'reduceGrip', on))

    /** Uma native que já existe, com a resposta da física para o veículo que anda. */
    const refine = (name: string, result: 'float' | 'int' | 'BOOL' | 'Vector3', params: string, run: (body: Driving, ...args: never[]) => unknown) => {
      const before = callerOf(this.#client, name)
      contextSetterOf(this.#client)(name, result, params, (ctx, handle: number, ...args: never[]) => {
        const found = world.byHandle(handle)
        const body = this.of(found?.vehicle ?? found)
        return body === undefined ? (before(ctx, handle, ...args) ?? (result === 'Vector3' ? vector([0, 0, 0]) : 0)) : run(body, ...args)
      })
    }
    const local = (body: Driving) => {
      const [m, v] = [body.rotation, body.velocity]
      return vector([0, 1, 2].map((axis) => m[axis]! * v[0] + m[axis + 3]! * v[1] + m[axis + 6]! * v[2]))
    }
    refine('GetEntitySpeed', 'float', 'Entity entity', ({ velocity }) => Math.hypot(...velocity))
    refine('GetEntityVelocity', 'Vector3', 'Entity entity', ({ velocity }) => vector(velocity))
    refine('GetEntitySpeedVector', 'Vector3', 'Entity entity, BOOL relative', (body, relative) => (relative ? local(body) : vector(body.velocity)))
    refine('GetEntityRotationVelocity', 'Vector3', 'Entity entity', ({ spin }) => vector(spin))
    refine('GetVehicleCurrentRpm', 'float', 'Vehicle vehicle', ({ rpm }) => Math.fround(rpm))
    refine('GetVehicleCurrentGear', 'int', 'Vehicle vehicle', ({ gear }) => gear)
    refine('GetVehicleSteeringAngle', 'float', 'Vehicle vehicle', ({ steer }) => (steer * 180) / Math.PI)
    refine('IsVehicleOnAllWheels', 'BOOL', 'Vehicle vehicle', ({ grounded, wheels }) => grounded === wheels.length)
    refine('IsEntityInAir', 'BOOL', 'Entity entity', ({ grounded, rotation, asleep }) => !asleep && grounded === 0 && rotation[8]! > 0.3)
    refine('HasEntityCollidedWithAnything', 'BOOL', 'Entity entity', ({ touching }) => touching)
    const wheel = (name: string, run: (body: Driving, index: number) => number) => refine(name, 'float', 'Vehicle vehicle, int wheel', (body, index) => run(body, index))
    wheel('GetVehicleWheelSpeed', (body) => body.forward)
    wheel('GetVehicleWheelSuspensionCompression', (body, index) => body.wheels[index]?.squeeze ?? 0)
    set('GetVehicleNumberOfWheels', 'int', 'Vehicle vehicle', (handle: number) => {
      const vehicle = vehicleOf(handle)
      return vehicle === undefined ? 0 : BIKES.has(vehicleModel(vehicle.model)?.kind ?? 'CAR') ? 2 : 4
    })
    const gravity = (handle: number, value: number) => kept.set(vehicleOf(handle), 'gravity', value)
    set('SetVehicleGravityAmount', 'void', 'Vehicle vehicle, float gravity', gravity)
    set('GetVehicleGravityAmount', 'float', 'Vehicle vehicle', (handle: number) => kept.get(vehicleOf(handle), 'gravity', 9.8))
  }

  /** Dá a um veículo uma velocidade, em m/s; `false` se a física não vale para ele. */
  fling(vehicle: ClientEntity, velocity: Vec): boolean {
    const body = this.#wake(vehicle)
    if (body === undefined || !velocity.every(Number.isFinite)) return false
    body.velocity = velocity
    body.wake()
    this.#moving.get(vehicle)!.speed = vehicle.speed = body.forward
    return true
  }

  /** Empurra um veículo: `by` em m/s que ele ganha, num ponto a partir da origem dele. */
  shove(vehicle: ClientEntity, by: Vec, offset?: Vec): boolean {
    const body = this.#wake(vehicle)
    if (body === undefined || ![...by, ...(offset ?? [])].every(Number.isFinite)) return false
    const { mass } = body
    body.push([by[0] * mass, by[1] * mass, by[2] * mass], offset)
    this.#moving.get(vehicle)!.speed = vehicle.speed = body.forward
    return true
  }
}

type Vec6 = readonly [number, number, number, number, number, number]

/** Um handling com o que os scripts mudaram nele. */
function changed(fields: Handling, vehicle: ClientEntity): Handling {
  const own = kept.get<Handling | undefined>(vehicle, 'handling', undefined)
  return own === undefined ? fields : new Map([...fields, ...own])
}
