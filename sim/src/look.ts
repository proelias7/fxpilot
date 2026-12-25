/**
 * O que o agente vê sem depender de foto (world_look) e as fotos com câmera livre (game_screenshot). Nada aqui roda
 * enquanto ninguém pede: não há hook por frame.
 */
import type { ResourceManager } from '../engine/src/core/engine/index.ts'
import { type Camera, DEFAULT_FOV } from '../engine/src/core/engine/world/cameras.ts'
import type { ClientEntity } from '../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf, NetObjType } from '../engine/src/core/engine/world/entity.ts'
import { headingOf, toEuler } from '../engine/src/core/engine/world/rotation.ts'
import { aim, type Angle, ANGLES, middle, orbit, type Subject, type Vec3 } from './camera.ts'
import { playing } from './game/anims.ts'
import { fallen } from './game/wounds.ts'
import { joaat } from './geometry/meta.ts'
import { PED_HEIGHT } from './geometry/map.ts'
import { vehicleBase } from './models.ts'
import { props } from './props.ts'
import { similar } from './resources.ts'
import type { Client, Simulator } from './simulator.ts'
import weapons from './weapons.json'
import { boxOf } from './world.ts'

const TYPES = ['player', 'ped', 'vehicle', 'object', 'blip', 'marker', 'text'] as const
type Kind = (typeof TYPES)[number]

/** Nomes que os scripts raramente escrevem, e os das armas do jogo. */
const NAMES = new Map(['mp_m_freemode_01', 'mp_f_freemode_01', 'player_zero', ...Object.keys(weapons).map((name) => name.toLowerCase())].map((name) => [joaat(name), name]))
const UNARMED = joaat('weapon_unarmed')

const cm = (value: number) => Math.round(value * 100) / 100
const turn = (degrees: number) => Math.round(((degrees % 360) + 360) % 360 * 10) / 10 % 360
const distanceOf = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const placeOf = ({ x, y, z }: { x: number; y: number; z: number }): Vec3 => [x, y, z]
const at = ([x, y, z]: Vec3) => ({ x: cm(x), y: cm(y), z: cm(z) })

/** Quem está com o foco da NUI: o motor só conta quando ele muda, e é raro. Liga antes de as resources subirem. */
export function watchFocus(manager: ResourceManager): () => string[] {
  const focused = new Set<string>()
  manager.nui!.onFrameFocus.connect((name, on) => {
    focused.delete(name)
    if (on) focused.add(name)
  })
  // Quem para com o foco não avisa; a última a pegar é a de cima.
  return () => (manager.nui!.focused ? [...focused].filter((name) => manager.getResource(name, false)?.state === 'started').reverse() : [])
}

const modelName = (simulator: Simulator, model: number) => simulator.nameOf(model) ?? props.modelName(model) ?? NAMES.get(model >>> 0) ?? `0x${(model >>> 0).toString(16).toUpperCase().padStart(8, '0')}`

function kindOf(entity: ClientEntity, self: ClientEntity): 'player' | 'ped' | 'vehicle' | 'object' {
  if (entity === self || entity.type === NetObjType.player) return 'player'
  const type = entityTypeOf(entity.type)
  return type === EntityType.ped ? 'ped' : type === EntityType.vehicle ? 'vehicle' : 'object'
}

/** Se a câmera a vê: dentro da tela e sem um mapa na frente. */
function onScreen({ map }: Simulator, { body }: Client, entity: ClientEntity): boolean {
  if (body.scene.hides(entity)) return false
  const [, , low, , , high] = boxOf(entity)
  const camera = placeOf(body.scene.camera)
  return [(low + high) / 2, high * 0.9].some((up) => {
    const point: Vec3 = [entity.x, entity.y, entity.z + up]
    return body.scene.project(...point).visible && (map.empty || map.ray([...camera], [...point]) === undefined)
  })
}

export interface LookArgs {
  radius?: unknown
  types?: unknown
  resource?: unknown
  limit?: unknown
}

function numberIn(value: unknown, fallback: number, least: number, most: number, name: string): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !(value >= least)) throw new Error(`${name} é um número a partir de ${least}`)
  return Math.min(most, value)
}

/** O que existe em volta do player, do mais perto ao mais longe. */
export function look(simulator: Simulator, client: Client, args: LookArgs) {
  const radius = numberIn(args.radius, 50, 1, 500, 'radius')
  const limit = Math.floor(numberIn(args.limit, 40, 1, 200, 'limit'))
  const asked = (args.types ?? TYPES) as readonly string[]
  const wrong = Array.isArray(asked) ? asked.filter((type) => !(TYPES as readonly string[]).includes(type)) : [String(asked)]
  if (wrong.length > 0) throw new Error(`types não conhece ${wrong.join(', ')}: use ${TYPES.join(', ')}`)
  const wants = (kind: Kind) => asked.includes(kind)
  const { server } = simulator.engine
  const resource = typeof args.resource === 'string' && args.resource !== '' ? args.resource : undefined
  if (resource !== undefined && server.getResource(resource) === undefined) {
    throw new Error(`não há a resource ${resource}; parecidas: ${similar(resource, [...server.resources].map(({ name }) => name)).join(', ')}`)
  }

  const { manager, body, player } = client
  const world = manager.world!
  const ped = world.playerPed
  const here = placeOf(ped)
  const now = manager.time()
  const model = (value: number) => modelName(simulator, value)
  const { camera } = body.scene
  const [pitch, , yaw] = toEuler(camera.rotation, 2)
  const bucket = server.gameState?.bucketOf(player) ?? 0
  const focus = client.focus()
  const fade = cm(world.screen.level(now))
  const me = {
    ...at(here),
    heading: turn(headingOf(ped.rotation)),
    health: ped.health,
    ...(ped.armour > 0 ? { armour: ped.armour } : {}),
    ...(fallen(ped, now) ? { dead: true } : {}),
    ...(ped.vehicle === undefined ? {} : { vehicle: { handle: ped.vehicle.handle, model: model(ped.vehicle.model), seat: ped.seat } }),
    ...(ped.weapon !== 0 && ped.weapon >>> 0 !== UNARMED ? { weapon: model(ped.weapon) } : {}),
    ...(bucket !== 0 ? { bucket } : {}),
    ...(body.falling ? { falling: true } : {}),
    camera: { ...at(placeOf(camera)), heading: turn(yaw), pitch: cm(pitch), by: world.cameras.rendered?.script ?? 'game' },
    ...(focus.length > 0 ? { nui_focus: focus[0] } : {}),
    ...(body.pause.open ? { paused: true } : {}),
    ...(fade > 0 ? { fade } : {}),
  }

  const omitted: Record<string, number> = {}
  /** Os mais perto até `limit`; o resto conta em `omitted`. */
  const nearest = <T>(list: { item: T; kind: string; distance: number }[]) => {
    list.sort((a, b) => a.distance - b.distance)
    for (const { kind } of list.slice(limit)) omitted[kind] = (omitted[kind] ?? 0) + 1
    return list.slice(0, limit)
  }

  // O dono de uma entidade do servidor só se sabe pelo hash do nome.
  const owners = new Map([...server.resources].map(({ name }) => [joaat(name), name]))
  const names = new Map([...world.players.values()].map(({ netId, name }) => [world.pedOf(netId), name]))
  const found: { item: { entity: ClientEntity; resource: string | undefined; side: string }; kind: string; distance: number }[] = []
  for (const entity of world.entities) {
    if (entity === ped) continue
    const kind = kindOf(entity, ped)
    const distance = distanceOf(here, placeOf(entity))
    if (!wants(kind) || distance > radius) continue
    const synced = entity.objectId === undefined ? undefined : server.gameState?.byObjectId(entity.objectId)
    const owner = entity.script ?? (synced?.state.scriptHash ? owners.get(synced.state.scriptHash >>> 0) : undefined)
    if (resource !== undefined && owner !== resource) continue
    const side = synced !== undefined && (synced.firstOwner === undefined || entity.creationToken !== undefined) ? 'server' : 'client'
    found.push({ item: { entity, resource: owner, side }, kind, distance })
  }
  const entities = nearest(found).map(({ item: { entity, resource, side }, kind, distance }) => {
    const { anim } = playing(entity, now)
    const shown = anim ?? playing(entity, now).overlay
    const solid = kind === 'vehicle' || kind === 'object'
    return {
      type: kind,
      handle: entity.handle,
      ...(entity.objectId === undefined ? {} : { net_id: entity.objectId }),
      ...(names.has(entity) ? { name: names.get(entity) } : {}),
      model: model(entity.model),
      ...at(placeOf(entity)),
      heading: turn(headingOf(entity.rotation)),
      distance: cm(distance),
      ...(resource === undefined ? {} : { resource }),
      ...(kind === 'player' ? {} : { side }),
      ...(entity.health < entity.maxHealth ? { health: entity.health } : {}),
      ...(kind === 'vehicle' && entity.plate.trim() !== '' ? { plate: entity.plate.trim() } : {}),
      ...(Math.abs(entity.speed) > 0.05 ? { speed: cm(entity.speed) } : {}),
      ...(entity.frozen ? { frozen: true } : {}),
      ...(entity.visible ? {} : { invisible: true }),
      ...(entity.alpha < 255 ? { alpha: entity.alpha } : {}),
      ...(entity.collision ? {} : { no_collision: true }),
      ...(!solid && fallen(entity, now) ? { dead: true } : {}),
      ...(entity.attachedTo === undefined ? {} : { attached_to: entity.attachedTo.handle }),
      ...(shown === undefined ? {} : { animation: { dict: shown.dict, name: shown.name } }),
      ...(entity.vehicle === undefined ? {} : { in_vehicle: entity.vehicle.handle, seat: entity.seat }),
      on_screen: onScreen(simulator, client, entity),
      ...(solid ? { drawn: props.boxOf(entity.model) === undefined ? 'box' : 'model' } : {}),
    }
  })

  const drawn = body.drawn.describe()
  const markers = !wants('marker') ? [] : nearest(
    drawn.markers
      .map(({ type, x, y, z, w, h }) => ({ item: { type, ...at([x, y, z]), size: cm(w), height: cm(h) }, kind: 'marker', distance: distanceOf(here, [x, y, z]) }))
      .filter(({ distance }) => distance <= radius),
  ).map(({ item, distance }) => ({ ...item, distance: cm(distance) }))

  // Os blips são do mapa inteiro: o raio não vale para eles.
  const blips = !wants('blip') ? [] : nearest(
    [...world.blips.all]
      .filter((blip) => blip !== body.radar.north && (resource === undefined || blip.script === resource))
      .map((blip) => ({ item: blip, kind: 'blip', distance: distanceOf(here, blip.coords) })),
  ).map(({ item: blip, distance }) => ({
    ...(blip.name === undefined ? {} : { name: blip.name }),
    sprite: blip.sprite,
    ...(blip.colour === 0 ? {} : { color: blip.colour }),
    ...at(blip.coords),
    ...(blip.shape.kind === 'radius' ? { radius: cm(blip.shape.radius) } : {}),
    ...(blip.shape.kind === 'entity' ? { entity: blip.shape.entity.handle } : {}),
    ...(blip.script === undefined ? {} : { resource: blip.script }),
    distance: cm(distance),
  }))

  const written = new Map<string, { item: object; kind: string; distance: number }>()
  if (wants('text')) {
    if (drawn.help !== '') written.set('help', { item: { kind: 'help', text: drawn.help }, kind: 'text', distance: 0 })
    drawn.notices.forEach((text, i) => written.set(`notice${i}`, { item: { kind: 'notice', text }, kind: 'text', distance: 0 }))
    for (const item of drawn.hud) {
      if (item.kind !== 'text') continue
      const distance = item.at === undefined ? 0 : distanceOf(here, item.at)
      if (distance > radius) continue
      written.set(`${item.text}|${item.at}`, {
        item: item.at === undefined ? { kind: 'screen', text: item.text, screen: [cm(item.x), cm(item.y)] } : { kind: 'world', text: item.text, ...at(item.at), distance: cm(distance) },
        kind: 'text',
        distance,
      })
    }
  }
  const texts = nearest([...written.values()]).map(({ item }) => item)

  const lists = Object.entries({ markers, blips, texts }).filter(([, list]) => list.length > 0)
  // Nada em volta também é resposta: a lista vazia aparece quando se pediu alguma entidade.
  const listed = entities.length > 0 || ['player', 'ped', 'vehicle', 'object'].some((kind) => asked.includes(kind))
  return { me, ...(listed ? { entities } : {}), ...Object.fromEntries(lists), ...(Object.keys(omitted).length > 0 ? { omitted } : {}) }
}

/** Uma foto a tirar: a câmera, o nome dela para o agente, o meio do que se fotografa e a altura do chão dali. */
export interface Shot {
  readonly label: string
  readonly camera: Camera
  readonly focus: Vec3
  readonly floor: number
}

export interface CameraArgs {
  target?: unknown
  angle?: unknown
  distance?: unknown
  at?: unknown
  look?: unknown
  fov?: unknown
}

/** Até onde a cena desenha os peds (scene.ts): mais longe que isto a foto sairia vazia. */
const FARTHEST = 60

function pointOf(value: unknown, name: string): Vec3 | undefined {
  if (value === undefined || value === null) return undefined
  const list = Array.isArray(value) ? value : typeof value === 'object' ? [(value as { x?: unknown }).x, (value as { y?: unknown }).y, (value as { z?: unknown }).z] : []
  if (list.length !== 3 || !list.every(Number.isFinite)) throw new Error(`camera.${name} é [x, y, z]`)
  return list as unknown as Vec3
}

/** O alvo das fotos: a entidade pedida ou um ponto. */
function subjectOf(simulator: Simulator, client: Client, target: unknown): { subject: Subject; floor: number; what: string } {
  const { manager, body } = client
  const world = manager.world!
  const { map } = simulator
  const ground = (x: number, y: number, z: number, otherwise: number) => map.ground(x, y, z) ?? otherwise
  if (Array.isArray(target) || (typeof target === 'object' && target !== null)) {
    const point = pointOf(target, 'target')!
    return { subject: { at: point, yaw: 0, box: [-1, -1, -1, 1, 1, 1] }, floor: ground(point[0], point[1], point[2] + 0.5, Math.min(point[2], body.floor)), what: `ponto ${point.map(cm).join(', ')}` }
  }
  const ped = world.playerPed
  let entity: ClientEntity | undefined
  if (target === undefined || target === null || target === 'player') entity = ped
  else if (target === 'vehicle') {
    entity = ped.vehicle
    if (entity === undefined) {
      const near = [...world.entities]
        .filter((other) => entityTypeOf(other.type) === EntityType.vehicle)
        .sort((a, b) => distanceOf(placeOf(ped), placeOf(a)) - distanceOf(placeOf(ped), placeOf(b)))[0]
      throw new Error(`o player não está num veículo: ${near === undefined ? 'e não há nenhum por perto' : `o mais perto é o handle ${near.handle}, passe-o em camera.target`}`)
    }
  } else {
    const handle = Number(target)
    entity = Number.isInteger(handle) ? world.byHandle(handle) : undefined
    if (entity === undefined) throw new Error(`camera.target é "player", "vehicle", um handle de entidade (veja world_look) ou [x, y, z]: não há ${JSON.stringify(target)}`)
  }
  // Quem vai num carro não é desenhado: a foto é do carro.
  if (entity.vehicle !== undefined) entity = entity.vehicle
  const type = entityTypeOf(entity.type)
  let [x0, y0, z0, x1, y1, z1] = boxOf(entity)
  // As rodas ficam abaixo da caixa do modelo.
  if (type === EntityType.vehicle) z0 = Math.min(z0, vehicleBase(entity.model) ?? z0)
  const kind = kindOf(entity, ped)
  const floor =
    type === EntityType.ped ? entity.z - PED_HEIGHT : type === EntityType.vehicle ? entity.z + z0 : ground(entity.x, entity.y, entity.z + 0.5, entity.z + z0)
  const what = `${{ player: 'player', ped: 'ped', vehicle: 'veículo', object: 'objeto' }[kind]} ${modelName(simulator, entity.model)} (handle ${entity.handle})${body.scene.hides(entity) ? ', escondido por um script' : ''}`
  return { subject: { at: placeOf(entity), yaw: headingOf(entity.rotation), box: [x0, y0, z0, x1, y1, z1] }, floor, what }
}

/** As fotos que `args` pede, na ordem. */
export function shots(simulator: Simulator, client: Client, args: CameraArgs): Shot[] {
  const fov = numberIn(args.fov, DEFAULT_FOV, 10, 120, 'camera.fov')
  const [eye, seen] = [pointOf(args.at, 'at'), pointOf(args.look, 'look')]
  const list = args.angle === undefined || args.angle === null ? undefined : Array.isArray(args.angle) ? args.angle : [args.angle]
  if (list !== undefined && (list.length === 0 || list.length > 4 || !list.every((angle) => typeof angle === 'string' && Object.hasOwn(ANGLES, angle)))) {
    throw new Error(`camera.angle é um de ${Object.keys(ANGLES).join(', ')}, ou uma lista de até 4`)
  }
  const camera = (place: Vec3, rotation: Camera['rotation']): Camera => ({ handle: 0, script: '', x: place[0], y: place[1], z: place[2], rotation, fov })
  if (eye !== undefined) {
    if (list !== undefined || args.distance != null) throw new Error('com camera.at a câmera é exata: não mande angle nem distance')
    if (seen === undefined && args.target == null) throw new Error('camera.at precisa de look: [x, y, z] ou target, para onde ela olha')
    const target = seen === undefined ? subjectOf(simulator, client, args.target) : undefined
    const focus = seen ?? middle(target!.subject)
    const floor = target?.floor ?? simulator.map.ground(focus[0], focus[1], focus[2] + 0.5) ?? Math.min(focus[2], client.body.floor)
    return [{ label: `câmera em ${eye.map(cm).join(', ')} olhando ${target?.what ?? focus.map(cm).join(', ')}`, camera: camera(eye, aim(eye, focus)), focus, floor }]
  }
  if (args.distance != null && !(typeof args.distance === 'number' && args.distance >= 0.3 && args.distance <= FARTHEST)) throw new Error(`camera.distance vai de 0.3 a ${FARTHEST} metros`)
  const { subject, floor, what } = subjectOf(simulator, client, seen ?? args.target)
  return ((list ?? ['three_quarter']) as Angle[]).map((angle) => {
    const from = orbit(subject, angle, fov, (args.distance as number | undefined) ?? undefined)
    const distance = Math.min(FARTHEST, from.distance)
    return { label: `${angle}: ${what}, a ${cm(distance)} m`, camera: camera(from.eye, from.rotation), focus: from.centre, floor }
  })
}

/**
 * O mundo como a câmera de uma foto o vê, para a página desenhar fora da tela. Sem HUD, radar, mira nem textos, e sem
 * mexer na câmera que os scripts leem: ela só vale durante esta leitura, em que nenhum script roda.
 */
export function staged(simulator: Simulator, client: Client, shot: Shot) {
  const world = simulator.world(client, shot)
  return {
    ...world,
    x: shot.focus[0],
    y: shot.focus[1],
    feet: shot.floor,
    paused: false,
    fade: 0,
    radar: undefined,
    sights: undefined,
    drawn: { ...world.drawn, hud: [], notices: [], help: '' },
    entities: world.entities.map((entity) => ({ ...entity, name: '' })),
  }
}
