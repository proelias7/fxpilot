import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf, NetObjType } from '../../engine/src/core/engine/world/entity.ts'
import { apply, fromHeading, fromQuaternion, toEuler, toQuaternion } from '../../engine/src/core/engine/world/rotation.ts'
import type { LuaVector } from '../../engine/src/core/lua/index.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import type { Box } from '../models.ts'
import { callerOf, contextSetterOf, kept, quiet, setterOf, vector } from '../natives.ts'
import type { Scene } from '../scene.ts'

/** O que as natives daqui precisam saber de cada entidade. */
export interface Shapes {
  boxOf(entity: ClientEntity): Box
  nameOf(model: number): string | undefined
}

type Point = readonly [number, number, number]

/** Se um ponto está na área entre dois pontos, `width` de largura: uma caixa que pode estar girada. */
function inAngledArea([x, y, z]: Point, a: Point, b: Point, width: number, tall: boolean): boolean {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const length = Math.hypot(dx, dy)
  if (length === 0 || (tall && (z < Math.min(a[2], b[2]) || z > Math.max(a[2], b[2])))) return false
  const along = ((x - a[0]) * dx + (y - a[1]) * dy) / length
  const aside = Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / length
  return along >= 0 && along <= length && aside <= width / 2
}

/** Se as caixas de duas entidades se tocam, vistas de cima e na altura. */
function touches(a: ClientEntity, b: ClientEntity, boxOf: Shapes['boxOf']): boolean {
  const corners = (entity: ClientEntity) => {
    const [x0, y0, , x1, y1] = boxOf(entity)
    return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => {
      const [dx, dy] = apply(entity.rotation, x, y, 0)
      return [entity.x + dx, entity.y + dy] as const
    })
  }
  const [boxA, boxB] = [boxOf(a), boxOf(b)]
  if (a.z + boxA[2] > b.z + boxB[5] || b.z + boxB[2] > a.z + boxA[5]) return false
  const [ca, cb] = [corners(a), corners(b)]
  // Um eixo em que as sombras delas não se encontram as separa.
  return [a, b].every(({ rotation: m }) =>
    [[m[0]!, m[3]!], [m[1]!, m[4]!]].every(([x, y]) => {
      const shadow = (points: typeof ca) => points.map((point) => point[0] * x! + point[1] * y!)
      const [sa, sb] = [shadow(ca), shadow(cb)]
      return Math.max(...sa) >= Math.min(...sb) && Math.max(...sb) >= Math.min(...sa)
    }),
  )
}

/** As natives de entidades de qualquer tipo que o motor não tem: como estão viradas, onde estão, o que tocam e o que sofreram. */
export function entities(client: ResourceManager, scene: Scene, { boxOf, nameOf }: Shapes): void {
  const set = setterOf(client)
  const world = client.world!
  const of = (handle: number) => world.byHandle(handle)
  const place = ({ x, y, z }: ClientEntity): Point => [x, y, z]

  // Rotação.
  set('SetEntityQuaternion', 'void', 'Entity entity, float x, float y, float z, float w', (handle: number, x: number, y: number, z: number, w: number) => {
    const entity = of(handle)
    if (entity !== undefined) entity.rotation = fromQuaternion(x, y, z, w)
  })
  set('GetEntityQuaternion', 'void', 'Entity entity, float* x, float* y, float* z, float* w', (handle: number, ...out: NativePointer<number>[]) => {
    const entity = of(handle)
    const turn = entity === undefined ? [0, 0, 0, 1] : toQuaternion(entity.rotation)
    out.forEach((pointer, i) => pointer.set(Math.fround(turn[i]!)))
  })
  const AXIS = (name: string) => `float ${name}X, float ${name}Y, float ${name}Z`
  set('SetEntityMatrix', 'void', `Entity entity, ${['forward', 'right', 'up', 'at'].map(AXIS).join(', ')}`, (handle: number, ...m: number[]) => {
    const entity = of(handle)
    if (entity === undefined) return
    const [fx, fy, fz, rx, ry, rz, ux, uy, uz, x, y, z] = m as [number, number, number, number, number, number, number, number, number, number, number, number]
    entity.rotation = [rx, fx, ux, ry, fy, uy, rz, fz, uz]
    entity.moveTo(x, y, z)
  })
  set('GetEntityPitch', 'float', 'Entity entity', (handle: number) => (of(handle) ? toEuler(of(handle)!.rotation, 2)[0] : 0))
  set('GetEntityRoll', 'float', 'Entity entity', (handle: number) => (of(handle) ? toEuler(of(handle)!.rotation, 2)[1] : 0))
  const upright = (handle: number) => of(handle)?.rotation[8] ?? 0
  set('GetEntityUprightValue', 'float', 'Entity entity', upright)
  set('IsEntityUpright', 'BOOL', 'Entity entity, float angle', (handle: number, angle: number) => upright(handle) >= Math.cos((angle * Math.PI) / 180))
  set('IsEntityUpsidedown', 'BOOL', 'Entity entity', (handle: number) => upright(handle) < -0.5)
  set('GetEntityForwardX', 'float', 'Entity entity', (handle: number) => of(handle)?.rotation[1] ?? 0)
  set('GetEntityForwardY', 'float', 'Entity entity', (handle: number) => of(handle)?.rotation[4] ?? 0)
  set('GetEntitySpeedVector', 'Vector3', 'Entity entity, BOOL relative', (handle: number, relative: boolean) => {
    const mover = of(handle)?.vehicle ?? of(handle)
    if (mover === undefined) return vector([0, 0, 0])
    return vector(relative ? [0, mover.speed, 0] : apply(mover.rotation, 0, mover.speed, 0))
  })
  set('GetOffsetFromCoordAndHeadingInWorldCoords', 'Vector3', 'float x, float y, float z, float heading, float ox, float oy, float oz', (x: number, y: number, z: number, heading: number, ...offset: [number, number, number]) => {
    const [dx, dy, dz] = apply(fromHeading(heading), ...offset)
    return vector([x + dx, y + dy, z + dz])
  })

  // Lugar.
  const within = ({ x, y, z }: ClientEntity, a: Point, b: Point, tall: boolean) =>
    x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) && y >= Math.min(a[1], b[1]) && y <= Math.max(a[1], b[1]) && (!tall || (z >= Math.min(a[2], b[2]) && z <= Math.max(a[2], b[2])))
  const SEGMENT = 'float x1, float y1, float z1, float x2, float y2, float z2'
  set('IsEntityAtCoord', 'BOOL', 'Entity entity, float x, float y, float z, float w, float l, float h, BOOL highlight, BOOL tall, int transport', (handle: number, x: number, y: number, z: number, w: number, l: number, h: number, _highlight: boolean, tall: boolean) => {
    const entity = of(handle)
    return entity !== undefined && within(entity, [x - w, y - l, z - h], [x + w, y + l, z + h], tall)
  })
  set('IsEntityInArea', 'BOOL', `Entity entity, ${SEGMENT}, BOOL highlight, BOOL tall, int transport`, (handle: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, _highlight: boolean, tall: boolean) => {
    const entity = of(handle)
    return entity !== undefined && within(entity, [x1, y1, z1], [x2, y2, z2], tall)
  })
  set('IsEntityInAngledArea', 'BOOL', `Entity entity, ${SEGMENT}, float width, BOOL highlight, BOOL tall, int transport`, (handle: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, width: number, _highlight: boolean, tall: boolean) => {
    const entity = of(handle)
    return entity !== undefined && inAngledArea(place(entity), [x1, y1, z1], [x2, y2, z2], width, tall)
  })
  set('IsPointInAngledArea', 'BOOL', `float x, float y, float z, ${SEGMENT}, float width, BOOL highlight, BOOL tall`, (x: number, y: number, z: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, width: number, _highlight: boolean, tall: boolean) =>
    inAngledArea([x, y, z], [x1, y1, z1], [x2, y2, z2], width, tall),
  )
  set('IsEntityOnScreen', 'BOOL', 'Entity entity', (handle: number) => {
    const entity = of(handle)
    return entity !== undefined && entity.visible && scene.project(...place(entity)).visible
  })
  set('IsSphereVisible', 'BOOL', 'float x, float y, float z, float radius', (x: number, y: number, z: number) => scene.project(x, y, z).visible)
  set('GetWorldCoordFromScreenCoord', 'void', 'float x, float y, Vector3* world, Vector3* normal', (x: number, y: number, at: NativePointer<LuaVector>, normal: NativePointer<LuaVector>) => {
    const { camera } = scene
    const ray = scene.ray(x, y)
    at.set(vector([camera.x + ray[0], camera.y + ray[1], camera.z + ray[2]]))
    normal.set(vector(ray))
  })
  set('IsEntityTouchingEntity', 'BOOL', 'Entity entity, Entity other', (a: number, b: number) => {
    const [first, second] = [of(a), of(b)]
    return first !== undefined && second !== undefined && first !== second && touches(first, second, boxOf)
  })
  set('DoesEntityHaveDrawable', 'BOOL', 'Entity entity', (handle: number) => of(handle) !== undefined)
  set('GetEntityArchetypeName', 'char*', 'Entity entity', (handle: number) => (of(handle) && nameOf(of(handle)!.model)) ?? '')
  set('GetEntityPopulationType', 'int', 'Entity entity', (handle: number) => (of(handle) === undefined ? 0 : of(handle)?.script === undefined ? 0 : 7))
  const closest = callerOf(client, 'GetClosestObjectOfType')
  contextSetterOf(client)('DoesObjectOfTypeExistAtCoords', 'BOOL', 'float x, float y, float z, float radius, Hash model, BOOL p5', (ctx, x, y, z, radius, model) => closest(ctx, x, y, z, radius, model, false, false, false) !== 0)
  // Leva um objeto até o lugar, um passo por chamada, e diz quando chegou.
  set('SlideObject', 'BOOL', 'Object object, float x, float y, float z, float sx, float sy, float sz, BOOL collision', (handle: number, ...move: number[]) => {
    const object = of(handle)
    if (object === undefined) return false
    const to = place(object).map((from, i) => from + Math.sign(move[i]! - from) * Math.min(Math.abs(move[i]! - from), Math.abs(move[i + 3]!)))
    object.moveTo(...(to.map(Math.fround) as [number, number, number]))
    return to.every((value, i) => Math.abs(value - move[i]!) < 1e-3)
  })
  quiet(client, 'GetWaterHeight GetEntitySubmergedLevel TestVerticalProbeAgainstAllWater TestProbeAgainstWater IsEntityOccluded IsEntityWaitingForWorldCollision')

  // Dano e estados que um script põe e outro lê.
  const flag = (setter: string, getter: string, key: string, initial: boolean) => {
    set(setter, 'void', 'Entity entity, BOOL on', (handle: number, on: boolean) => kept.set(of(handle), key, on))
    set(getter, 'BOOL', 'Entity entity', (handle: number) => kept.get(of(handle), key, initial))
  }
  flag('SetEntityCanBeDamaged', 'GetEntityCanBeDamaged', 'damageable', true)
  set('SetEntityInvincible', 'void', 'Entity entity, BOOL on', (handle: number, on: boolean) => {
    kept.set(of(handle), 'invincible', on)
    if (of(handle) === world.playerPed) world.playerInvincible = on
  })
  set('HasEntityBeenDamagedByEntity', 'BOOL', 'Entity entity, Entity by, BOOL p2', (handle: number, by: number) => {
    const from = kept.get<ClientEntity | undefined>(of(handle), 'hurtBy', undefined)
    return from !== undefined && from === of(by)
  })
  const hurtWith = (handle: number, weapon: number) => {
    const from = kept.get(of(handle), 'hurtWith', 0)
    return from !== 0 && (weapon === 0 || from === weapon >>> 0)
  }
  set('HasEntityBeenDamagedByWeapon', 'BOOL', 'Entity entity, Hash weapon, int type', hurtWith)
  set('HasPedBeenDamagedByWeapon', 'BOOL', 'Ped ped, Hash weapon, int type', hurtWith)
  set('HasEntityBeenDamagedByAnyPed', 'BOOL', 'Entity entity', (handle: number) => {
    const by = kept.get<ClientEntity | undefined>(of(handle), 'hurtBy', undefined)
    return by !== undefined && entityTypeOf(by.type) === EntityType.ped
  })
  set('ClearEntityLastDamageEntity', 'void', 'Entity entity', (handle: number) => kept.set(of(handle), 'hurtBy', undefined))
  set('ClearEntityLastWeaponDamage', 'void', 'Entity entity', (handle: number) => kept.set(of(handle), 'hurtWith', 0))
  set('StartEntityFire', 'FireId', 'Entity entity', (handle: number) => {
    kept.set(of(handle), 'fire', true)
    return handle
  })
  set('StopEntityFire', 'void', 'Entity entity', (handle: number) => kept.set(of(handle), 'fire', false))
  set('IsEntityOnFire', 'BOOL', 'Entity entity', (handle: number) => kept.get(of(handle), 'fire', false))
  set('StopFireInRange', 'void', 'float x, float y, float z, float radius', (x: number, y: number, z: number, radius: number) => {
    for (const entity of world.entities) if (Math.hypot(entity.x - x, entity.y - y, entity.z - z) <= radius) kept.set(entity, 'fire', false)
  })
  const fastest = (handle: number, speed: number) => kept.set(of(handle), 'fastest', speed)
  set('SetEntityMaxSpeed', 'void', 'Entity entity, float speed', fastest)
  set('SetVehicleMaxSpeed', 'void', 'Vehicle vehicle, float speed', fastest)

  const collide = callerOf(client, 'SetEntityCollision')
  contextSetterOf(client)('SetEntityCompletelyDisableCollision', 'void', 'Entity entity, BOOL toggle, BOOL keepPhysics', collide)

  // Limpar uma área tira o que está solto nela: as entidades de missão, como as dos scripts, ficam, como no jogo.
  const player = (entity: ClientEntity) => entity === world.playerPed || entity.type === NetObjType.player
  const clear = (kinds: readonly number[], x: number, y: number, z: number, radius: number) => {
    for (const entity of [...world.entities]) {
      if (!kinds.includes(entityTypeOf(entity.type)) || Math.hypot(entity.x - x, entity.y - y, entity.z - z) > radius) continue
      if (entity.script !== undefined || entity.owner !== undefined || entity.attachedTo !== undefined || player(entity) || [...entity.occupants.values()].some(player)) continue
      world.remove(entity)
    }
  }
  const AREA = 'float x, float y, float z, float radius'
  const every = [EntityType.vehicle, EntityType.ped, EntityType.object]
  set('ClearAreaOfVehicles', 'void', `${AREA}, BOOL p4, BOOL p5, BOOL p6, BOOL p7, BOOL p8`, (x: number, y: number, z: number, radius: number) => clear([EntityType.vehicle], x, y, z, radius))
  set('ClearAreaOfPeds', 'void', `${AREA}, BOOL network`, (x: number, y: number, z: number, radius: number) => clear([EntityType.ped], x, y, z, radius))
  set('ClearAreaOfObjects', 'void', `${AREA}, int flags`, (x: number, y: number, z: number, radius: number) => clear([EntityType.object], x, y, z, radius))
  set('ClearArea', 'void', `${AREA}, BOOL p4, BOOL ignoreCopCars, BOOL ignoreObjects, BOOL p7`, (x: number, y: number, z: number, radius: number, _p4: boolean, _cops: boolean, ignoreObjects: boolean) =>
    clear(ignoreObjects ? [EntityType.vehicle, EntityType.ped] : every, x, y, z, radius),
  )
  set('ClearAreaOfEverything', 'void', `${AREA}, BOOL p4, BOOL p5, BOOL p6, BOOL p7`, (x: number, y: number, z: number, radius: number) => clear(every, x, y, z, radius))

  let ghost = false
  const ghosts = new WeakSet<ClientEntity>()
  set('SetLocalPlayerAsGhost', 'void', 'BOOL on, BOOL p1', (on: boolean) => void (ghost = on))
  set('IsEntityGhostedToLocalPlayer', 'BOOL', 'Entity entity', (handle: number) => (of(handle) === world.playerPed ? ghost : ghosts.has(of(handle) ?? world.playerPed)))
  // Um some aos poucos e fica escondido; o outro o traz de volta.
  set('NetworkFadeOutEntity', 'void', 'Entity entity, BOOL normal, BOOL slow', (handle: number) => {
    if (of(handle) !== undefined) of(handle)!.visible = false
  })
  set('NetworkFadeInEntity', 'void', 'Entity entity, BOOL state, int p2', (handle: number) => {
    if (of(handle) !== undefined) of(handle)!.visible = true
  })

  quiet(client, `
    SetEntityLodDist SetEntityLocallyInvisible SetEntityLocallyVisible SetEntityNoCollisionEntity SetGhostedEntityAlpha SetEntityHasGravity SetEntityAngularVelocity
    SetEntityProofs SetEntityLights SetEntityAlwaysPrerender SetObjectLightColor SetEntityCanBeDamagedByRelationshipGroup NetworkAllowLocalEntityAttachment
    ForceRoomForEntity ForceRoomForGameViewport ClearRoomForGameViewport ClearHdArea ClearAllBrokenGlass NetworkIsEntityFading
  `)
}
