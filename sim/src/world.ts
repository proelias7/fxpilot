import type { Engine, NativeContext, ResourceManager } from '../engine/src/core/engine/index.ts'
import type { ClientEntity, ClientWorld } from '../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf, NetObjType } from '../engine/src/core/engine/world/entity.ts'
import { fromSector } from '../engine/src/core/engine/world/quantize.ts'
import { apply, fromHeading, headingOf } from '../engine/src/core/engine/world/rotation.ts'
import { LuaVector } from '../engine/src/core/lua/index.ts'
import { parseParam } from '../engine/src/core/natives/registry.ts'
import type { NativePointer, ResultType } from '../engine/src/core/natives/types.ts'
import type { Hit } from './geometry/collision.ts'
import { type GameMap, PED_HEIGHT } from './geometry/map.ts'
import type { Vec3 } from './geometry/rsc.ts'

const MOVE_X = 30
const MOVE_Y = 31
const GRAVITY = 9.8
/** Metros por segundo de cada ritmo das tasks: 1 anda, 2 corre, 3 dispara. */
const PACES = [1.4, 1.4, 5, 7]
/** Flags dos shape tests: o que o raio pode acertar. */
const FLAG = { world: 1, vehicle: 2, ped: 4 | 8, object: 16 } as const
/** Meia largura, meio comprimento, base e topo da caixa de cada tipo, a partir da origem. Não há modelos para medir. */
const BOXES: Record<number, readonly [number, number, number, number]> = {
  [EntityType.ped]: [0.3, 0.3, -1, 0.9],
  [EntityType.vehicle]: [1, 2.3, -0.6, 0.9],
  [EntityType.object]: [0.4, 0.4, -0.1, 0.9],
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
  readonly #client: ResourceManager
  readonly #world: ClientWorld
  readonly #map: GameMap
  readonly #tasks = new Map<ClientEntity, Task>()
  readonly #rays = new Map<number, RayHit | undefined>()
  #lastRay = 0
  /** Controles de SetControlNormal: valem para o frame seguinte ao que os pôs, como os do jogo. */
  #next = new Map<number, number>()
  #controls = new Map<number, number>()
  #previous = new Map<number, number>()
  /** Para onde a câmera olhava quando o movimento injetado começou: "frente" é em relação a ela. */
  #camera = 0
  #fall = 0
  #last = 0
  /** Duração do último frame. */
  #seconds = 1 / 60

  constructor(client: ResourceManager, map: GameMap) {
    this.#client = client
    this.#world = client.world!
    this.#map = map
    this.#controlsOf()
    this.#natives()
    const tick = this.#world.tick.bind(this.#world)
    this.#world.tick = (now, keysInGame) => this.#tick(now, () => tick(now, keysInGame))
  }

  /** Se o ped do player está no ar. */
  get falling(): boolean {
    return this.#fall > 0
  }

  #controlsOf(): void {
    const { input } = this.#world
    const { normal, pressed, justPressed, justReleased } = {
      normal: input.normal.bind(input),
      pressed: input.pressed.bind(input),
      justPressed: input.justPressed.bind(input),
      justReleased: input.justReleased.bind(input),
    }
    const held = (controls: ReadonlyMap<number, number>, control: number) => Math.abs(controls.get(control) ?? 0) > 0.5
    const allowed = (control: number, disabled: boolean) => disabled || input.enabled(control)
    input.normal = (control, disabled) => {
      if (!allowed(control, disabled)) return 0
      return this.#controls.get(control) ?? normal(control, disabled)
    }
    input.pressed = (control, disabled) =>
      (allowed(control, disabled) && held(this.#controls, control)) || pressed(control, disabled)
    input.justPressed = (control, disabled) =>
      (allowed(control, disabled) && held(this.#controls, control) && !held(this.#previous, control)) || justPressed(control, disabled)
    input.justReleased = (control, disabled) =>
      (allowed(control, disabled) && !held(this.#controls, control) && held(this.#previous, control)) || justReleased(control, disabled)
  }

  #tick(now: number, tick: () => void): void {
    const seconds = Math.min((now - this.#last) / 1000, 0.1)
    this.#last = now
    this.#seconds = seconds
    const ped = this.#world.playerPed
    this.#previous = this.#controls
    this.#controls = this.#next
    this.#next = new Map()
    const [x, y] = [this.#controls.get(MOVE_X) ?? 0, this.#controls.get(MOVE_Y) ?? 0]
    const steering = x !== 0 || y !== 0
    if (steering) {
      const before = (this.#previous.get(MOVE_X) ?? 0) !== 0 || (this.#previous.get(MOVE_Y) ?? 0) !== 0
      if (!before) this.#camera = headingOf(ped.rotation)
      // O motor anda com o norte para cima: gira o vetor para a câmera.
      const [wx, wy] = apply(fromHeading(this.#camera), x, -y, 0)
      this.#controls.set(MOVE_X, wx)
      this.#controls.set(MOVE_Y, -wy)
      this.#tasks.delete(ped)
    }
    const mover = ped.vehicle ?? ped
    const from: Vec3 = [mover.x, mover.y, mover.z]
    tick()
    // Scripts deste frame leem o controle como foi pedido, não girado.
    if (steering) {
      this.#controls.set(MOVE_X, x)
      this.#controls.set(MOVE_Y, y)
    }
    const walking = mover.x !== from[0] || mover.y !== from[1]
    if (walking) {
      if (mover === ped) this.#walk(ped, from, mover.x, mover.y)
      else this.#drive(mover, from)
    }
    for (const [entity, task] of this.#tasks) this.#follow(entity, task, seconds)
    if (mover === ped) this.#drop(ped, seconds)
  }

  /** Leva o ped de `from` a (x, y) com colisão. */
  #walk(ped: ClientEntity, from: Vec3, x: number, y: number): void {
    const feet: Vec3 = [from[0], from[1], from[2] - PED_HEIGHT]
    if (this.#map.empty || !ped.collision) return ped.moveTo(Math.fround(x), Math.fround(y), Math.fround(from[2]))
    const { at } = this.#map.walk(feet, x, y)
    ped.moveTo(Math.fround(at[0]), Math.fround(at[1]), Math.fround(at[2] + PED_HEIGHT))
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
    if (ground !== undefined) vehicle.moveTo(vehicle.x, vehicle.y, Math.fround(ground + 0.6))
  }

  #follow(ped: ClientEntity, task: Task, seconds: number): void {
    if (this.#world.byHandle(ped.handle) !== ped || ped.health < 100 || ped.vehicle !== undefined || ped.frozen) {
      this.#stop(ped)
      return
    }
    ped.speed = task.speed
    let left = task.speed * seconds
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

  #drop(ped: ClientEntity, seconds: number): void {
    if (this.#map.empty || ped.frozen || !ped.collision || ped.attachedTo !== undefined) {
      this.#fall = 0
      return
    }
    const feet = ped.z - PED_HEIGHT
    const ground = this.#map.ground(ped.x, ped.y, feet + 0.55)
    // Sem chão conhecido embaixo (o mapa base do GTA não está aqui), fica na altura em que o script o pôs.
    if (ground === undefined || feet - ground < 0.02) {
      if (ground !== undefined && ground !== feet) ped.moveTo(ped.x, ped.y, Math.fround(ground + PED_HEIGHT))
      this.#fall = 0
      return
    }
    this.#fall += GRAVITY * seconds
    ped.moveTo(ped.x, ped.y, Math.fround(Math.max(ground, feet - this.#fall * seconds) + PED_HEIGHT))
  }

  #goTo(ped: ClientEntity | undefined, to: Vec3, pace: number, find: boolean): void {
    if (ped === undefined) return
    const feet: Vec3 = [ped.x, ped.y, ped.z - PED_HEIGHT]
    const target: Vec3 = [to[0], to[1], this.#map.ground(to[0], to[1], to[2] + 0.5) ?? to[2] - PED_HEIGHT]
    const speed = PACES[Math.max(0, Math.min(3, Math.round(pace)))]!
    this.#tasks.set(ped, { points: find && !this.#map.empty ? this.#map.path(feet, target) : [target], speed })
  }

  /** O que o segmento acerta primeiro: mapa ou entidade, conforme as flags. */
  #cast(from: Vec3, to: Vec3, flags: number, ignore: number): RayHit | undefined {
    const map = flags & FLAG.world ? this.#map.ray(from, to) : undefined
    let best: RayHit | undefined = map === undefined ? undefined : { ...map, entity: 0 }
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
    const length = Math.hypot(...d)
    for (const entity of this.#world.entities) {
      if (entity.handle === ignore || !entity.collision) continue
      const type = entityTypeOf(entity.type)
      const flag = type === EntityType.ped ? FLAG.ped : type === EntityType.vehicle ? FLAG.vehicle : FLAG.object
      if ((flags & flag) === 0) continue
      const s = rayBox(entity, BOXES[type]!, from, d)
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
    const { natives } = this.#client
    const world = this.#world
    const entity = (handle: unknown) => world.byHandle(handle as number)
    // O catálogo do motor dá como int todo parâmetro das natives que ele não implementa: um float chegaria
    // como os bits dele. Por isso cada uma daqui diz os seus tipos.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (name: string, result: ResultType, params: string, run: (...args: any[]) => unknown) => {
      const native = natives.byName(name)
      if (native === undefined) throw new Error(`o motor não conhece a native ${name}`)
      natives.register({
        name: native.name,
        hash: native.hash,
        result,
        params: params === '' ? [] : params.split(', ').map(parseParam),
        luaName: native.luaName,
        aliases: native.aliases,
        impl: (_ctx: NativeContext, ...args: unknown[]) => run(...args),
      })
    }
    const TO = 'float x, float y, float z'
    const SEGMENT = 'float x1, float y1, float z1, float x2, float y2, float z2'
    /** Roda `run` antes do que o motor já faz na native. */
    const before = (name: string, run: (handle: number) => void) => {
      const original = natives.byName(name)?.impl as ((ctx: NativeContext, ...args: unknown[]) => unknown) | undefined
      natives.mock(name, (ctx, ...args) => {
        run(args[0] as number)
        return original?.(ctx, ...args)
      })
    }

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
    for (const name of ['ClearPedTasks', 'ClearPedTasksImmediately', 'SetEntityCoords', 'SetEntityCoordsNoOffset']) {
      before(name, (handle) => {
        const ped = entity(handle)
        if (ped !== undefined) this.#stop(ped)
      })
    }

    const ground = (x: number, y: number, z: number, out: NativePointer<number>, normal?: NativePointer<LuaVector>) => {
      // Sem mapa ali, o chão é onde o script pergunta: é o que deixa os scripts seguirem.
      const found = this.#map.ground(x, y, z)
      out.set(Math.fround(found ?? z))
      normal?.set(new LuaVector('vector3', 0, 0, 1))
      return true
    }
    set('GetGroundZFor_3dCoord', 'BOOL', `${TO}, float* ground, BOOL water`, (x: number, y: number, z: number, out: NativePointer<number>) => ground(x, y, z, out))
    set('GetGroundZAndNormalFor_3dCoord', 'BOOL', `${TO}, float* ground, Vector3* normal`, ground)
    set('PlaceObjectOnGroundProperly', 'BOOL', 'Object object', (handle: number) => {
      const object = entity(handle)
      const found = object && this.#map.ground(object.x, object.y, object.z + 1)
      if (object !== undefined && found !== undefined) object.moveTo(object.x, object.y, Math.fround(found))
      return object !== undefined
    })
    set('GetEntityHeightAboveGround', 'float', 'Entity entity', (handle: number) => {
      const found = entity(handle)
      const below = found && this.#map.ground(found.x, found.y, found.z)
      return found === undefined || below === undefined ? PED_HEIGHT : Math.fround(found.z - below)
    })
    // Scripts multiplicam por ela: com zero, a animação e o temporizador deles não andam.
    set('GetFrameTime', 'float', '', () => Math.fround(this.#seconds))
    set('GetPlayerMaxArmour', 'int', 'Player player', () => 100)
    set('GetPlayerMaxStamina', 'float', 'Player player', () => 100)
    set('IsPedFalling', 'BOOL', 'Ped ped', (handle: number) => entity(handle) === world.playerPed && this.falling)
    set('IsEntityInAir', 'BOOL', 'Entity entity', (handle: number) => entity(handle) === world.playerPed && this.falling)

    const start = (from: Vec3, to: Vec3, flags: number, ignore: number) => {
      // Um script que nunca lê o resultado não acumula raios.
      if (this.#rays.size > 256) this.#rays.delete(this.#rays.keys().next().value!)
      this.#rays.set(++this.#lastRay, this.#cast(from, to, flags, ignore))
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
      material?.set(0)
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
function rayBox(entity: ClientEntity, [w, l, low, high]: readonly [number, number, number, number], from: Vec3, d: Vec3): number | undefined {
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
  for (const [axis, min, max] of [[0, -w, w], [1, -l, l], [2, low, high]] as const) {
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

/** O que o desenho da planta precisa saber do mundo de um client. */
export function describeWorld(engine: Engine, client: ResourceManager, name: string, players: ReadonlyMap<number, string>, map: GameMap, radius: number) {
  const world = client.world!
  const ped = world.playerPed
  const feet = ped.z - PED_HEIGHT
  const names = new Map([...world.players.values()].map(({ netId, name }) => [world.pedOf(netId), name]))
  const KIND: Record<number, string> = { [EntityType.ped]: 'ped', [EntityType.vehicle]: 'vehicle', [EntityType.object]: 'object' }
  const entities = [...world.entities].map((entity) => ({
    type: KIND[entityTypeOf(entity.type)]!,
    self: entity === ped,
    x: entity.x,
    y: entity.y,
    heading: headingOf(entity.rotation),
    name: entity === ped ? name : (names.get(entity) ?? (entity.plate.trim() || undefined)),
  }))
  // O que o servidor conhece e está longe demais para este client (fora do escopo do OneSync).
  const near = new Set([...world.entities].map((entity) => entity.objectId))
  for (const entity of engine.server.gameState?.entities ?? []) {
    if (near.has(entity.objectId)) continue
    const [x, y] = fromSector(entity.state.position)
    const player = entity.type === NetObjType.player ? entity.owner && players.get(entity.owner.netId) : undefined
    entities.push({ type: KIND[entityTypeOf(entity.type)]!, self: false, x: x!, y: y!, heading: 0, name: player ?? (entity.state.plate?.trim() || undefined) })
  }
  // O player por último: fica por cima.
  entities.sort((a, b) => Number(a.self) - Number(b.self))
  return {
    x: ped.x,
    y: ped.y,
    z: ped.z,
    heading: headingOf(ped.rotation),
    time: Math.round(engine.clock.now),
    map: map.ground(ped.x, ped.y, ped.z) !== undefined,
    entities,
    blips: [...world.blips.all].map((blip) => ({ x: blip.coords[0], y: blip.coords[1], name: blip.name ?? '' })),
    ...map.plan(ped.x, ped.y, feet, radius),
  }
}
