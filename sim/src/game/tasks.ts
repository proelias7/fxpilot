import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf } from '../../engine/src/core/engine/world/entity.ts'
import { hashString } from '../../engine/src/core/natives/index.ts'
import { type GameMap, PED_HEIGHT } from '../geometry/map.ts'
import type { Vec3 } from '../geometry/rsc.ts'
import { kept, setterOf } from '../natives.ts'

/** A quantos metros vai cada trecho de quem passeia sem área, e o maior de quem foge onde há mapa. */
const [NEAREST, FARTHEST, STRETCH] = [8, 20, 10]
/** De quanto em quanto quem foge vira para longe de novo, em ms: quem o persegue se mexe. */
const AIM = 1000

/** O que as tasks daqui pedem a quem dá corpo ao mundo. */
export interface Legs {
  readonly map: GameMap
  /** Leva um ped a pé, em linha reta, até a altura `to` da origem dele. */
  goTo(ped: ClientEntity, to: Vec3, pace: number): void
  walking(ped: ClientEntity): boolean
  stop(ped: ClientEntity): void
  /** Confere paredes e chão de um veículo que saiu de `from`, como o do player. */
  drive(vehicle: ClientEntity, from: Vec3): void
}

interface Errand {
  /** O nome da task no jogo, que GetScriptTaskStatus recebe. */
  readonly task: number
  /** Um frame dela; false quando acabou. */
  step(now: number, seconds: number): boolean
  end(): void
}

/** As tasks de NPC que duram mais que um caminho: passear, fugir e dirigir até um lugar. */
export class Tasks {
  readonly #client: ResourceManager
  readonly #legs: Legs
  readonly #errands = new Map<ClientEntity, Errand>()

  constructor(client: ResourceManager, legs: Legs) {
    this.#client = client
    this.#legs = legs
    this.#natives()
  }

  /** O hash da task daqui que um ped está fazendo. */
  task(ped: ClientEntity): number | undefined {
    return this.#errands.get(ped)?.task
  }

  /** Se um NPC está levando o veículo a algum lugar. */
  leads(vehicle: ClientEntity): boolean {
    const driver = vehicle.occupants.get(-1)
    return driver !== undefined && driver !== this.#client.world!.playerPed && this.task(driver) !== undefined
  }

  /** Sem mapa, um veículo que veio dirigindo fica na altura em que parou: assentá-lo no chão de alguém o tiraria do alvo do script. */
  holds(vehicle: ClientEntity): boolean {
    const at = kept.get<Vec3 | undefined>(vehicle, 'parked', undefined)
    return this.#legs.map.empty && at !== undefined && at[0] === vehicle.x && at[1] === vehicle.y && at[2] === vehicle.z
  }

  cancel(ped: ClientEntity): void {
    const errand = this.#errands.get(ped)
    if (errand === undefined) return
    this.#errands.delete(ped)
    errand.end()
  }

  turn(seconds: number): void {
    const now = this.#client.time()
    for (const [ped, errand] of this.#errands) {
      if (this.#client.world!.byHandle(ped.handle) !== ped || ped.health < 100 || !errand.step(now, seconds)) this.cancel(ped)
    }
  }

  #start(handle: number, name: string, make: (ped: ClientEntity) => Omit<Errand, 'task'> | undefined): void {
    const ped = this.#client.world!.byHandle(handle)
    if (ped === undefined || entityTypeOf(ped.type) !== EntityType.ped || ped.owner !== undefined) return
    const errand = make(ped)
    if (errand === undefined) return
    this.cancel(ped)
    this.#legs.stop(ped)
    this.#errands.set(ped, { task: hashString(name) >>> 0, ...errand })
  }

  /** Até onde dá para ir em linha reta rumo a (x, y): sem mapa, até lá; com ele, até a parede ou a beirada. */
  #reach(ped: ClientEntity, x: number, y: number): { readonly to: Vec3; readonly length: number; readonly whole: boolean } {
    const { map } = this.#legs
    const straight = map.empty ? undefined : map.walk([ped.x, ped.y, ped.z - PED_HEIGHT], x, y)
    const [ax, ay, az] = straight?.at ?? [x, y, ped.z - PED_HEIGHT]
    return { to: [ax, ay, az + PED_HEIGHT], length: Math.hypot(ax - ped.x, ay - ped.y), whole: straight === undefined || (!straight.falling && Math.hypot(ax - x, ay - y) < 0.3) }
  }

  #wander(handle: number, area?: { readonly center: Vec3; readonly radius: number; readonly least: number; readonly rest: number }): void {
    this.#start(handle, 'SCRIPT_TASK_WANDER_STANDARD', (ped) => {
      let [going, next] = [false, 0]
      const pick = (): Vec3 | undefined => {
        let best: { to: Vec3; length: number } | undefined
        for (let i = 0; i < 8; i++) {
          const angle = Math.random() * 2 * Math.PI
          const far = area === undefined ? NEAREST + Math.random() * (FARTHEST - NEAREST) : Math.sqrt(Math.random()) * area.radius
          const [cx, cy] = area?.center ?? [ped.x, ped.y]
          const [x, y] = [cx + Math.cos(angle) * far, cy + Math.sin(angle) * far]
          if (i < 6 && Math.hypot(x - ped.x, y - ped.y) < (area?.least ?? 0)) continue
          const reached = this.#reach(ped, x, y)
          if (reached.whole) return reached.to
          if (reached.length > (best?.length ?? 1)) best = reached
        }
        return best?.to
      }
      return {
        step: (now) => {
          if (ped.vehicle !== undefined || ped.frozen) return false
          if (this.#legs.walking(ped)) return (going = true)
          if (going) [going, next] = [false, now + (area?.rest ?? 0)]
          if (now < next) return true
          const to = pick()
          if (to === undefined) next = now + AIM
          else this.#legs.goTo(ped, to, 1)
          return true
        },
        end: () => this.#legs.stop(ped),
      }
    })
  }

  #flee(handle: number, threat: () => Vec3 | undefined, distance: number, time: number): void {
    this.#start(handle, 'SCRIPT_TASK_SMART_FLEE_PED', (ped) => {
      let last = threat()
      if (last === undefined) return undefined
      const until = time < 0 ? Infinity : this.#client.time() + time
      let next = 0
      return {
        step: (now) => {
          const [tx, ty] = (last = threat() ?? last!)
          const away = Math.hypot(ped.x - tx, ped.y - ty)
          if (ped.vehicle !== undefined || ped.frozen || now >= until || away >= distance) return false
          if (now < next && this.#legs.walking(ped)) return true
          next = now + AIM
          const straight = away > 0.01 ? Math.atan2(ped.y - ty, ped.x - tx) : Math.random() * 2 * Math.PI
          const need = distance - away + 0.5
          const length = this.#legs.map.empty ? need : Math.min(need, STRETCH)
          let best: { to: Vec3; length: number } | undefined
          // Com uma parede atrás, sai pelo lado.
          for (const turn of [0, 1, -1, 2, -2]) {
            const angle = straight + (turn * Math.PI) / 4
            const reached = this.#reach(ped, ped.x + Math.cos(angle) * length, ped.y + Math.sin(angle) * length)
            if (reached.length > (best?.length ?? 0.3)) best = reached
            if (reached.whole) break
          }
          if (best !== undefined) this.#legs.goTo(ped, best.to, 3)
          return true
        },
        end: () => this.#legs.stop(ped),
      }
    })
  }

  #drive(handle: number, car: number, [tx, ty, tz]: Vec3, speed: number, within: number, name: string): void {
    this.#start(handle, name, (ped) => {
      const { world } = this.#client
      const vehicle = world!.byHandle(car)
      if (vehicle === undefined || ped === world!.playerPed || ped.vehicle !== vehicle || ped.seat !== -1 || vehicle.owner !== undefined) return undefined
      const { parts } = vehicle
      parts.engineOn = true
      const there = () => Math.hypot(tx - vehicle.x, ty - vehicle.y, tz - vehicle.z) < Math.max(1, within) || Math.hypot(tx - vehicle.x, ty - vehicle.y) < 0.05
      return {
        step: (_now, seconds) => {
          if (ped.vehicle !== vehicle || ped.seat !== -1 || world!.byHandle(car) !== vehicle || vehicle.owner !== undefined) return false
          if (vehicle.frozen || !parts.engineOn || parts.undriveable || parts.engineHealth <= 0 || there()) return false
          const left = Math.hypot(tx - vehicle.x, ty - vehicle.y)
          const fastest = kept.get(vehicle, 'fastest', 0)
          const step = Math.min(Math.max(0, fastest > 0 ? Math.min(speed, fastest) : speed) * seconds, left)
          vehicle.speed = 0
          if (step <= 0) return true
          const from: Vec3 = [vehicle.x, vehicle.y, vehicle.z]
          const part = step / left
          vehicle.face(tx, ty)
          vehicle.speed = step / seconds
          // Sem mapa, a altura vai junto até a do alvo; com ele, o chão manda.
          vehicle.moveTo(Math.fround(vehicle.x + (tx - vehicle.x) * part), Math.fround(vehicle.y + (ty - vehicle.y) * part), Math.fround(vehicle.z + (tz - vehicle.z) * part))
          this.#legs.drive(vehicle, from)
          kept.set(vehicle, 'parked', [vehicle.x, vehicle.y, vehicle.z])
          return !there()
        },
        end: () => void (vehicle.speed = 0),
      }
    })
  }

  #natives(): void {
    const set = setterOf(this.#client)
    const at = (handle: number): Vec3 | undefined => {
      const found = this.#client.world!.byHandle(handle)
      return found && [found.x, found.y, found.z]
    }
    set('TaskWanderStandard', 'void', 'Ped ped, float heading, int flags', (ped: number) => this.#wander(ped))
    set('TaskWanderInArea', 'void', 'Ped ped, float x, float y, float z, float radius, float minimalLength, float timeBetweenWalks', (ped: number, x: number, y: number, z: number, radius: number, least: number, rest: number) =>
      this.#wander(ped, { center: [x, y, z], radius, least, rest: rest * 1000 }),
    )
    set('TaskSmartFleePed', 'void', 'Ped ped, Ped target, float distance, int time, BOOL p4, BOOL p5', (ped: number, target: number, distance: number, time: number) =>
      this.#flee(ped, () => at(target), distance, time),
    )
    set('TaskSmartFleeCoord', 'void', 'Ped ped, float x, float y, float z, float distance, int time, BOOL p6, BOOL p7', (ped: number, x: number, y: number, z: number, distance: number, time: number) =>
      this.#flee(ped, () => [x, y, z], distance, time),
    )
    set('TaskVehicleDriveToCoord', 'void', 'Ped ped, Vehicle vehicle, float x, float y, float z, float speed, int p6, Hash model, int mode, float stop, float p10', (ped: number, vehicle: number, x: number, y: number, z: number, speed: number, _p6: number, _model: number, _mode: number, stop: number) =>
      this.#drive(ped, vehicle, [x, y, z], speed, stop, 'SCRIPT_TASK_VEHICLE_DRIVE_TO_COORD'),
    )
    set('TaskVehicleDriveToCoordLongrange', 'void', 'Ped ped, Vehicle vehicle, float x, float y, float z, float speed, int style, float stop', (ped: number, vehicle: number, x: number, y: number, z: number, speed: number, _style: number, stop: number) =>
      this.#drive(ped, vehicle, [x, y, z], speed, stop, 'SCRIPT_TASK_VEHICLE_DRIVE_TO_COORD_LONGRANGE'),
    )
  }
}
