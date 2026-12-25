import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import { pack } from '../../engine/src/core/engine/msgpack.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf } from '../../engine/src/core/engine/world/entity.ts'
import { toEuler } from '../../engine/src/core/engine/world/rotation.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import { type Box, coatsOf, type VehicleKind, vehicleBox, vehicleModel, vehicleModels, vehicleTitle } from '../models.ts'
import { kept, quiet, setterOf, vector } from '../natives.ts'
import { hash } from './arsenal.ts'

type Vec = readonly [number, number, number]

export const DEFAULT_BOX: Box = [-1, -2.3, -0.6, 1, 2.3, 0.9]
export const TWO_WHEELS = new Set<VehicleKind>(['BIKE', 'BICYCLE'])

/**
 * As partes de um veículo, na ordem dos índices delas aqui, com o lugar de cada uma em frações da caixa do modelo
 * (esquerda a direita, trás a frente, baixo a cima). O modelo não é lido: o lugar é o de um carro comum.
 */
const PARTS: readonly (readonly [name: string, at: Vec, bike?: Vec])[] = [
  ['chassis', [0.5, 0.5, 0.4], [0.5, 0.5, 0.5]],
  ['bodyshell', [0.5, 0.5, 0.4]],
  ['bonnet', [0.5, 0.78, 0.55]],
  ['boot', [0.5, 0.08, 0.6]],
  ['engine', [0.5, 0.82, 0.45], [0.5, 0.5, 0.35]],
  ['petrolcap', [0.02, 0.25, 0.55], [0.5, 0.55, 0.65]],
  ['petroltank', [0.1, 0.25, 0.4], [0.5, 0.55, 0.65]],
  ['windscreen', [0.5, 0.62, 0.8]],
  ['windscreen_r', [0.5, 0.22, 0.8]],
  ['door_dside_f', [0.02, 0.58, 0.5]], ['door_pside_f', [0.98, 0.58, 0.5]], ['door_dside_r', [0.02, 0.38, 0.5]], ['door_pside_r', [0.98, 0.38, 0.5]],
  ['handle_dside_f', [0, 0.5, 0.55]], ['handle_pside_f', [1, 0.5, 0.55]], ['handle_dside_r', [0, 0.32, 0.55]], ['handle_pside_r', [1, 0.32, 0.55]],
  ['window_lf', [0.05, 0.55, 0.8]], ['window_rf', [0.95, 0.55, 0.8]], ['window_lr', [0.05, 0.38, 0.8]], ['window_rr', [0.95, 0.38, 0.8]],
  ['seat_dside_f', [0.3, 0.5, 0.45], [0.5, 0.42, 0.7]], ['seat_pside_f', [0.7, 0.5, 0.45], [0.5, 0.25, 0.72]],
  ['seat_dside_r', [0.3, 0.32, 0.45]], ['seat_pside_r', [0.7, 0.32, 0.45]],
  ['wheel_lf', [0.08, 0.8, 0.15], [0.5, 0.88, 0.25]], ['wheel_rf', [0.92, 0.8, 0.15]],
  ['wheel_lr', [0.08, 0.2, 0.15], [0.5, 0.12, 0.25]], ['wheel_rr', [0.92, 0.2, 0.15]],
  ['steeringwheel', [0.3, 0.6, 0.6], [0.5, 0.75, 0.9]],
  ['headlight_l', [0.15, 0.98, 0.45], [0.5, 0.95, 0.65]], ['headlight_r', [0.85, 0.98, 0.45]],
  ['taillight_l', [0.12, 0.02, 0.5], [0.5, 0.03, 0.6]], ['taillight_r', [0.88, 0.02, 0.5]],
  ['bumper_f', [0.5, 1, 0.3]], ['bumper_r', [0.5, 0, 0.3]],
  ['exhaust', [0.25, 0, 0.15], [0.7, 0.1, 0.35]], ['exhaust_2', [0.75, 0, 0.15]],
  ['numberplate', [0.5, 0, 0.45], [0.5, 0.02, 0.5]], ['platelight', [0.5, 0, 0.5]],
  ['overheat', [0.4, 0.95, 0.5]], ['overheat_2', [0.6, 0.95, 0.5]], ['interiorlight', [0.5, 0.5, 0.9]],
]
/** Os blindados do jogo. */
const ARMOURED = new Set(
  'kuruma2 baller5 baller6 cog552 cognoscenti2 schafter5 schafter6 xls2 paragon2 stockade insurgent insurgent2 insurgent3 menacer nightshark riot'.split(' ').map(hash),
)

/** Se um ponto da lataria, nos eixos do carro, é de um vidro: o comum deixa passar uma bala, e o blindado a para enquanto está inteiro. */
export function glassAt(vehicle: ClientEntity, [, , z]: Vec): 'plain' | 'proof' | undefined {
  const box = vehicleBox(vehicle.model) ?? DEFAULT_BOX
  if (TWO_WHEELS.has(vehicleModel(vehicle.model)?.kind ?? 'CAR') || z <= box[2] + (box[5] - box[2]) * 0.55 || z >= box[5] - 0.02) return undefined
  const { smashedWindows, rolledDownWindows, brokenDoors } = vehicle.parts
  return ARMOURED.has(vehicle.model >>> 0) && smashedWindows.size + rolledDownWindows.size + brokenDoors.size === 0 ? 'proof' : 'plain'
}

const PART = new Map(PARTS.map(([name], index) => [name, index]))

/** O índice de uma parte num veículo, ou -1 para uma que ele não tem. */
export function partOf(entity: ClientEntity, name: string): number {
  const index = PART.get(name.toLowerCase())
  if (index === undefined) return -1
  const kind = vehicleModel(entity.model)?.kind
  return kind !== undefined && TWO_WHEELS.has(kind) && PARTS[index]![2] === undefined ? -1 : index
}

/** O lugar de uma parte, a partir da origem do veículo. */
export function placeOfPart(entity: ClientEntity, index: number): Vec {
  const [x0, y0, z0, x1, y1, z1] = vehicleBox(entity.model) ?? DEFAULT_BOX
  const kind = vehicleModel(entity.model)?.kind
  const [, car, bike] = PARTS[index] ?? PARTS[0]!
  const [x, y, z] = (kind !== undefined && TWO_WHEELS.has(kind) ? bike : undefined) ?? car
  return [x0 + (x1 - x0) * x, y0 + (y1 - y0) * y, z0 + (z1 - z0) * z]
}

const SEATS = ['seat_dside_f', 'seat_pside_f', 'seat_dside_r', 'seat_pside_r']
/** Onde fica, a partir da origem do veículo, quem vai num banco dele. */
export const placeOfSeat = (entity: ClientEntity, seat: number): Vec => placeOfPart(entity, Math.max(0, partOf(entity, SEATS[seat + 1] ?? '')))

/** As natives de veículos que o motor não tem: o que é cada modelo, onde ficam as partes dele e o que os scripts mudam nele. */
export function vehicles(client: ResourceManager): void {
  const set = setterOf(client)
  const world = client.world!
  const vehicleOf = (handle: number) => {
    const found = world.byHandle(handle)
    return found !== undefined && entityTypeOf(found.type) === EntityType.vehicle ? found : undefined
  }
  const modelOf = (handle: number) => vehicleModel(vehicleOf(handle)?.model ?? 0)

  // O motor só sabe que um modelo é veículo depois que alguém cria um.
  const kindOf = world.kindOf.bind(world)
  world.kindOf = (model) => kindOf(model) || (vehicleModel(model) === undefined ? EntityType.none : EntityType.vehicle)
  const label = world.text.label.bind(world.text)
  world.text.label = (name) => label(name) ?? vehicleTitle(name)

  // O motor não lê modelos, e para ele todo veículo nasce preto.
  const add = world.add.bind(world)
  world.add = (entity) => {
    const [primaryColour = 0, secondaryColour = 0, pearlescentColour = 0, wheelColour = 0, interiorColour = 0, dashboardColour = 0] = coatsOf(entity.model)
    if (entityTypeOf(entity.type) === EntityType.vehicle) Object.assign(entity.parts, { primaryColour, secondaryColour, pearlescentColour, wheelColour, interiorColour, dashboardColour })
    return add(entity)
  }

  // Um que só se sabe que é veículo porque alguém o criou passa por carro.
  const whatIs = (model: number) => vehicleModel(model)?.kind ?? (kindOf(model) === EntityType.vehicle ? 'CAR' : undefined)
  const isKind = (name: string, ...kinds: (VehicleKind | undefined)[]) => set(name, 'BOOL', 'Hash model', (model: number) => kinds.includes(whatIs(model)))
  isKind('IsThisModelACar', 'CAR', 'AMPHIBIOUS_AUTOMOBILE', 'SUBMARINECAR')
  isKind('IsThisModelABike', 'BIKE', 'BICYCLE')
  isKind('IsThisModelABicycle', 'BICYCLE')
  isKind('IsThisModelAQuadbike', 'QUADBIKE', 'AMPHIBIOUS_QUADBIKE')
  isKind('IsThisModelABoat', 'BOAT')
  isKind('IsThisModelAHeli', 'HELI', 'BLIMP')
  isKind('IsThisModelAPlane', 'PLANE')
  isKind('IsThisModelATrain', 'TRAIN')
  const rides = (name: string, ...kinds: VehicleKind[]) =>
    set(name, 'BOOL', 'Ped ped', (ped: number) => kinds.includes(vehicleModel(world.byHandle(ped)?.vehicle?.model ?? 0)?.kind as VehicleKind))
  rides('IsPedOnAnyBike', 'BIKE', 'BICYCLE')
  rides('IsPedInAnyBoat', 'BOAT')
  rides('IsPedInAnySub', 'SUBMARINE', 'SUBMARINECAR')
  rides('IsPedInAnyTrain', 'TRAIN')
  rides('IsPedInAnyHeli', 'HELI', 'BLIMP')
  rides('IsPedInAnyPlane', 'PLANE')
  rides('IsPedInFlyingVehicle', 'HELI', 'BLIMP', 'PLANE')

  set('GetDisplayNameFromVehicleModel', 'char*', 'Hash model', (model: number) => vehicleModel(model)?.label ?? 'CARNOTFOUND')
  set('GetAllVehicleModels', 'object', '', () => pack(vehicleModels()))
  set('GetVehicleClass', 'int', 'Vehicle vehicle', (vehicle: number) => modelOf(vehicle)?.type ?? 0)
  set('GetVehicleClassFromName', 'int', 'Hash model', (model: number) => vehicleModel(model)?.type ?? 0)
  const spec = (name: string, key: 'speed' | 'acceleration' | 'braking') => {
    set(`GetVehicleModel${name}`, 'float', 'Hash model', (model: number) => vehicleModel(model)?.[key] ?? 0)
    set(`GetVehicle${name}`, 'float', 'Vehicle vehicle', (vehicle: number) => modelOf(vehicle)?.[key] ?? 0)
  }
  spec('EstimatedMaxSpeed', 'speed')
  spec('Acceleration', 'acceleration')
  spec('MaxBraking', 'braking')
  set('GetVehicleModelNumberOfSeats', 'int', 'Hash model', (model: number) => vehicleModel(model)?.seats ?? 0)
  const passengers = (vehicle: number) => Math.max(0, (modelOf(vehicle)?.seats ?? (vehicleOf(vehicle) ? 4 : 0)) - 1)
  set('GetVehicleMaxNumberOfPassengers', 'int', 'Vehicle vehicle', passengers)
  set('AreAnyVehicleSeatsFree', 'BOOL', 'Vehicle vehicle', (vehicle: number) => (vehicleOf(vehicle)?.occupants.size ?? Infinity) < passengers(vehicle) + 1)
  set('GetLastDrivenVehicle', 'Vehicle', '', () => world.playerPed.lastVehicle?.handle ?? 0)

  // Partes: o índice é o de PARTS, e as natives de lugar de osso (sim/src/scene.ts) o entendem.
  set('GetEntityBoneIndexByName', 'int', 'Entity entity, char* name', (handle: number, name: string | null) => {
    const vehicle = vehicleOf(handle)
    return vehicle === undefined ? -1 : partOf(vehicle, name ?? '')
  })
  set('GetWorldRotationOfEntityBone', 'Vector3', 'Entity entity, int bone', (handle: number) => {
    const found = world.byHandle(handle)
    return vector(found === undefined ? [0, 0, 0] : toEuler(found.rotation, 2))
  })

  /** Para que lado e quanto cada um anda, que os velocímetros leem. */
  const going = (vehicle: number) => Math.abs(vehicleOf(vehicle)?.speed ?? 0) / (modelOf(vehicle)?.speed ?? 50)
  set('GetVehicleCurrentRpm', 'float', 'Vehicle vehicle', (vehicle: number) => {
    if (!vehicleOf(vehicle)?.parts.engineOn) return 0
    // Cinco marchas: o giro sobe dentro de cada uma. Parado, o motor fica em 0,2.
    const inGear = Math.min(1, going(vehicle)) * 5
    return Math.fround(Math.min(1, 0.2 + (inGear >= 5 ? 1 : inGear % 1) * 0.8))
  })
  set('GetVehicleCurrentGear', 'int', 'Vehicle vehicle', (vehicle: number) => {
    const speed = vehicleOf(vehicle)?.speed ?? 0
    return speed < 0 ? 0 : speed === 0 ? 1 : Math.min(5, 1 + Math.floor(Math.min(1, going(vehicle)) * 5))
  })
  set('GetVehicleDashboardSpeed', 'float', 'Vehicle vehicle', (vehicle: number) => Math.abs(vehicleOf(vehicle)?.speed ?? 0))
  // Só um veículo com o player ao volante anda aqui: a velocidade de outro ficaria nele para sempre.
  const push = (vehicle: number, speed: number) => {
    const found = vehicleOf(vehicle)
    if (found !== undefined && found.occupants.get(-1) === world.playerPed) found.speed = speed
  }
  set('SetVehicleForwardSpeed', 'void', 'Vehicle vehicle, float speed', push)
  set('SetEntityVelocity', 'void', 'Entity entity, float x, float y, float z', (vehicle: number, x: number, y: number) => {
    const m = vehicleOf(vehicle)?.rotation
    if (m !== undefined) push(vehicle, x * m[1]! + y * m[4]!)
  })

  // O que explode fica parado e sem conserto, como no jogo.
  const explode = (vehicle: number) => {
    const found = vehicleOf(vehicle)
    if (found === undefined) return false
    Object.assign(found.parts, { engineOn: false, engineHealth: -4000, bodyHealth: 0, petrolTankHealth: -1000, undriveable: true })
    found.health = 0
    for (const ped of found.occupants.values()) ped.health = 0
    return true
  }
  set('ExplodeVehicle', 'void', 'Vehicle vehicle, BOOL audible, BOOL invisible', (vehicle: number) => void explode(vehicle))
  set('NetworkExplodeVehicle', 'BOOL', 'Vehicle vehicle, BOOL audible, BOOL invisible, int net', explode)
  set('StartVehicleAlarm', 'void', 'Vehicle vehicle', (vehicle: number) => {
    const found = vehicleOf(vehicle)
    if (found !== undefined) found.parts.alarm = true
  })
  set('GetNumberOfVehicleNumberPlates', 'int', '', () => 13)

  set('IsVehicleDamaged', 'BOOL', 'Vehicle vehicle', (vehicle: number) => {
    const parts = vehicleOf(vehicle)?.parts
    return parts !== undefined && (parts.bodyHealth < 1000 || parts.brokenDoors.size + parts.smashedWindows.size + parts.burstTyres.size > 0)
  })
  set('GetTyreHealth', 'float', 'Vehicle vehicle, int wheel', (vehicle: number, wheel: number) => {
    const burst = vehicleOf(vehicle)?.parts.burstTyres.get(wheel)
    return burst === undefined ? 1000 : burst ? 0 : 350
  })
  const lock = (vehicle: number, on: boolean) => kept.set(vehicleOf(vehicle), 'locked', on)
  set('SetVehicleDoorsLockedForPlayer', 'void', 'Vehicle vehicle, Player player, BOOL on', (vehicle: number, _player: number, on: boolean) => lock(vehicle, on))
  set('SetVehicleDoorsLockedForAllPlayers', 'void', 'Vehicle vehicle, BOOL on', lock)
  set('GetVehicleDoorsLockedForPlayer', 'BOOL', 'Vehicle vehicle, Player player', (vehicle: number) => kept.get(vehicleOf(vehicle), 'locked', false))

  const pair = (setter: string, getter: string, type: 'BOOL' | 'float' | 'int', initial: unknown) => {
    set(setter, 'void', `Vehicle vehicle, ${type} value`, (vehicle: number, value: unknown) => kept.set(vehicleOf(vehicle), getter, value))
    set(getter, type, 'Vehicle vehicle', (vehicle: number) => kept.get(vehicleOf(vehicle), getter, initial))
  }
  pair('SetDriftTyresEnabled', 'GetDriftTyresEnabled', 'BOOL', false)
  pair('ModifyVehicleTopSpeed', 'GetVehicleTopSpeedModifier', 'float', 0)
  pair('SetVehicleSteeringAngle', 'GetVehicleSteeringAngle', 'float', 0)

  for (const [n, extra] of [['1', ', int pearl'], ['2', '']] as const) {
    set(`SetVehicleModColor_${n}`, 'void', `Vehicle vehicle, int paint, int colour${extra}`, (vehicle: number, ...paint: number[]) => kept.set(vehicleOf(vehicle), `modColor${n}`, paint))
    const read = (vehicle: number, ...out: NativePointer<number>[]) => {
      const paint = kept.get<number[]>(vehicleOf(vehicle), `modColor${n}`, [])
      out.forEach((pointer, i) => pointer.set(paint[i] ?? 0))
    }
    set(`GetVehicleModColor_${n}`, 'void', `Vehicle vehicle, int* paint, int* colour${extra.replace('int', 'int*')}`, read)
  }

  // Reboques: o que está preso anda junto.
  set('AttachVehicleToTrailer', 'void', 'Vehicle vehicle, Vehicle trailer, float radius', (vehicle: number, trailer: number) => {
    const [truck, load] = [vehicleOf(vehicle), vehicleOf(trailer)]
    if (truck === undefined || load === undefined) return
    const back = (vehicleBox(truck.model) ?? DEFAULT_BOX)[1] - (vehicleBox(load.model) ?? DEFAULT_BOX)[4]
    load.rotation = truck.rotation
    load.attachTo(truck, 0, back, 0)
    kept.set(truck, 'trailer', load)
  })
  const trailerOf = (vehicle: number) => {
    const truck = vehicleOf(vehicle)
    const load = kept.get<ClientEntity | undefined>(truck, 'trailer', undefined)
    return load !== undefined && load.attachedTo === truck ? load : undefined
  }
  set('DetachVehicleFromTrailer', 'void', 'Vehicle vehicle', (vehicle: number) => trailerOf(vehicle)?.detach())
  set('IsVehicleAttachedToTrailer', 'BOOL', 'Vehicle vehicle', (vehicle: number) => trailerOf(vehicle) !== undefined)
  set('GetVehicleTrailerVehicle', 'BOOL', 'Vehicle vehicle, Vehicle* trailer', (vehicle: number, out: NativePointer<number>) => {
    const load = trailerOf(vehicle)
    out.set(load?.handle ?? 0)
    return load !== undefined
  })

  quiet(client, `
    SetVehicleCanBeVisiblyDamaged SetVehicleEngineCanDegrade SetVehicleEnginePowerMultiplier SetVehicleEngineTorqueMultiplier SetVehicleCanBreak SetVehicleWheelsCanBreak
    SetVehicleReduceGrip SetVehicleRocketBoostActive SetVehicleExclusiveDriver SetVehicleExclusiveDriver_2 SetVehicleHasMutedSirens SetVehicleLightMultiplier SetVehicleCanBeTargetted
    SetVehicleExplodesOnHighExplosionDamage EnableVehicleExhaustPops SetHeliBladesSpeed SetGlobalPassengerMassMultiplier
  `)
}
