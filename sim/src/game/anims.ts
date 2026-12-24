import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity, PedAnim } from '../../engine/src/core/engine/world/client.ts'
import { clips } from '../clips.ts'
import { after, setterOf, quiet, vector } from '../natives.ts'

/** Quanto dura um clipe que não dá para ler, como os do jogo base, em ms. */
const CLIP = 1000
const lengthOf = (dict: string, name: string): number => clips.lengthOf(dict, name) ?? CLIP

/** Um clipe tocando, com o que é preciso para o desenhar: desde quando, as flags de TaskPlayAnim e o ritmo. */
export interface Playing extends PedAnim {
  readonly start: number
  readonly flags: number
  readonly rate: number
}
/** O que a página precisa para desenhar um clipe: `at` são os ms desde o começo dele. */
export interface Shown {
  readonly dict: string
  readonly name: string
  readonly at: number
  readonly flags: number
  readonly rate: number
}
const [LOOPING, HOLDING] = [1, 2]
const flagsOf = (looped: boolean, held: boolean) => (looped ? LOOPING : 0) | (held ? HOLDING : 0)

/** Os clipes que um ped toca agora, o do corpo todo e o que vai por cima dele, com há quantos ms cada um começou. */
export function playing(ped: ClientEntity, now: number): { anim?: Shown; overlay?: Shown } {
  const of = (key: string, anim: PedAnim | undefined) => {
    if (anim === undefined || anim.until <= now) return {}
    const { dict, name, start = now, flags = 0, rate = 1 } = anim as Playing
    return { [key]: { dict, name, at: Math.max(0, Math.round(now - start)), flags, rate } }
  }
  return { ...of('anim', ped.anim), ...of('overlay', ped.secondaryAnim) }
}

/** Uma cena sincronizada: vários atores que tocam, juntos, cada um o seu clipe. */
interface Scene {
  /** Quando ela começou, ou undefined se NetworkStartSynchronisedScene ainda não a começou. */
  start: number | undefined
  looped: boolean
  /** Se fica no último quadro quando acaba. */
  held: boolean
  rate: number
  readonly cast: { entity: ClientEntity; dict: string; name: string }[]
}

/** As animações de entidades, e as cenas sincronizadas, de que o motor só tem as dos peds. */
export function anims(client: ResourceManager): void {
  const set = setterOf(client)
  const world = client.world!
  const now = () => client.time()
  const lower = (text: string | null) => (text ?? '').toLowerCase()

  const slotOf = (handle: number, dict: string | null, name: string | null) => {
    const entity = world.byHandle(handle)
    const plays = (anim: PedAnim | undefined) => anim !== undefined && anim.until > now() && anim.dict === lower(dict) && anim.name === lower(name)
    const slot = plays(entity?.anim) ? ('anim' as const) : plays(entity?.secondaryAnim) ? ('secondaryAnim' as const) : undefined
    return slot && { entity: entity!, slot, anim: entity![slot]! }
  }
  // Um clipe que repete volta ao começo: quem espera por um ponto dele sempre chega lá.
  const phaseOf = (anim: PedAnim) => {
    const { dict, name, start = now(), flags = 0, rate = 1 } = anim as Playing
    const at = ((now() - start) * rate) / lengthOf(dict, name)
    return (flags & LOOPING) !== 0 ? at % 1 : Math.min(1, at)
  }

  set('GetAnimDuration', 'float', 'char* dict, char* name', (dict: string | null, name: string | null) => lengthOf(lower(dict), lower(name)) / 1000)
  after(client, 'RequestAnimDict', (dict: string | null) => clips.request(lower(dict)))
  set('HasAnimDictLoaded', 'BOOL', 'char* dict', (dict: string | null) => world.assetLoaded('anim', lower(dict)) && clips.ready(lower(dict)))

  // O motor guarda só o clipe e até quando ele toca.
  const started = (handle: number, duration: number, flags: number, rate: number) => {
    const entity = world.byHandle(handle)
    for (const slot of ['anim', 'secondaryAnim'] as const) {
      const anim = entity?.[slot]
      if (anim === undefined || 'start' in anim) continue
      // Sem duração, um clipe que não repete nem para no fim toca uma vez só.
      const until = duration > 0 || anim.until === Infinity ? anim.until : now() + lengthOf(anim.dict, anim.name) / (rate || 1)
      entity![slot] = { ...anim, until, start: now(), flags, rate: rate || 1 } as Playing
    }
  }
  after(client, 'TaskPlayAnim', (ped: number, _dict: string, _name: string, _in: number, _out: number, duration: number, flags: number, rate: number) => started(ped, duration, flags, rate))
  after(client, 'TaskPlayAnimAdvanced', (ped: number, _dict: string, _name: string, _x: number, _y: number, _z: number, _rx: number, _ry: number, _rz: number, _in: number, _out: number, duration: number, flags: number) => started(ped, duration, flags, 1))

  const ANIM = 'Entity entity, char* dict, char* name'
  set('PlayEntityAnim', 'BOOL', 'Entity entity, char* name, char* dict, float blend, BOOL loop, BOOL stay, BOOL p6, float delta, int flags', (handle: number, name: string | null, dict: string | null, _blend: number, loop: boolean, stay: boolean) => {
    const entity = world.byHandle(handle)
    if (entity !== undefined) entity.anim = { dict: lower(dict), name: lower(name), until: loop || stay ? Infinity : now() + lengthOf(lower(dict), lower(name)), start: now(), flags: flagsOf(loop, stay), rate: 1 } as Playing
    return entity !== undefined
  })
  set('StopEntityAnim', 'BOOL', 'Entity entity, char* name, char* dict, float blend', (handle: number, name: string | null, dict: string | null) => {
    const found = slotOf(handle, dict, name)
    if (found !== undefined) found.entity[found.slot] = undefined
    return found !== undefined
  })
  set('GetEntityAnimCurrentTime', 'float', ANIM, (handle: number, dict: string | null, name: string | null) => {
    const found = slotOf(handle, dict, name)
    return found === undefined ? 0 : phaseOf(found.anim)
  })
  set('SetEntityAnimCurrentTime', 'void', `${ANIM}, float time`, (handle: number, dict: string | null, name: string | null, time: number) => {
    const found = slotOf(handle, dict, name)
    if (found === undefined) return
    const { rate = 1 } = found.anim as Playing
    const long = lengthOf(found.anim.dict, found.anim.name) / rate
    found.entity[found.slot] = { ...found.anim, until: found.anim.until === Infinity ? Infinity : now() + (1 - time) * long, start: now() - time * long } as PedAnim
  })
  set('GetEntityAnimTotalTime', 'float', ANIM, (_handle: number, dict: string | null, name: string | null) => lengthOf(lower(dict), lower(name)))
  set('HasAnimEventFired', 'BOOL', 'Entity entity, Hash event', () => false)
  quiet(client, 'SetEntityAnimSpeed SetFacialIdleAnimOverride ClearFacialIdleAnimOverride PlayFacialAnim')

  const scenes = new Map<number, Scene>()
  let last = 0
  const create = (start: number | undefined, looped = false, held = false) => {
    // Um script que nunca para as cenas dele não as acumula.
    if (scenes.size > 64) scenes.delete(scenes.keys().next().value!)
    scenes.set(++last, { start, looped, held, rate: 1, cast: [] })
    return last
  }
  /** Os clipes de uma cena duram o mesmo: vale o do primeiro ator. */
  const long = ({ cast: [first] }: Scene) => (first === undefined ? CLIP : lengthOf(first.dict, first.name))
  const progress = (scene: Scene) => {
    const { start, looped, rate } = scene
    const at = start === undefined ? 0 : ((now() - start) / long(scene)) * rate
    return looped ? at % 1 : Math.max(0, Math.min(1, at))
  }
  const perform = (scene: Scene) => {
    const until = scene.looped || scene.held ? Infinity : scene.start! + long(scene) / (scene.rate || 1)
    for (const { entity, dict, name } of scene.cast) entity.anim = { dict, name, until, start: scene.start!, flags: flagsOf(scene.looped, scene.held), rate: scene.rate || 1 } as Playing
  }
  const join = (id: number, handle: number, dict: string | null, name: string | null) => {
    const [scene, entity] = [scenes.get(id), world.byHandle(handle)]
    if (scene === undefined || entity === undefined) return false
    scene.cast.push({ entity, dict: lower(dict), name: lower(name) })
    if (scene.start !== undefined) perform(scene)
    return true
  }
  const change = (run: (scene: Scene, value: never) => void) => (id: number, value: never) => {
    const scene = scenes.get(id)
    if (scene !== undefined) run(scene, value)
    if (scene?.start !== undefined) perform(scene)
  }
  const AT = 'float x, float y, float z, float rx, float ry, float rz'
  set('CreateSynchronizedScene', 'int', `${AT}, int order`, () => create(now()))
  set('TaskSynchronizedScene', 'void', 'Ped ped, int scene, char* dict, char* name, float blendIn, float blendOut, int flags, int ragdoll, float delta, int ik', (ped: number, id: number, dict: string | null, name: string | null) => void join(id, ped, dict, name))
  set('PlaySynchronizedEntityAnim', 'BOOL', 'Entity entity, int scene, char* name, char* dict, float blendIn, float blendOut, int flags, float delta', (entity: number, id: number, name: string | null, dict: string | null) => join(id, entity, dict, name))
  set('IsSynchronizedSceneRunning', 'BOOL', 'int scene', (id: number) => {
    const scene = scenes.get(id)
    return scene?.start !== undefined && (scene.looped || scene.held || progress(scene) < 1)
  })
  set('GetSynchronizedScenePhase', 'float', 'int scene', (id: number) => (scenes.has(id) ? progress(scenes.get(id)!) : 0))
  set('SetSynchronizedScenePhase', 'void', 'int scene, float phase', change((scene, phase: number) => (scene.start = now() - (phase * long(scene)) / (scene.rate || 1))))
  set('SetSynchronizedSceneLooped', 'void', 'int scene, BOOL on', change((scene, on: boolean) => (scene.looped = on)))
  set('SetSynchronizedSceneRate', 'void', 'int scene, float rate', change((scene, rate: number) => (scene.rate = rate)))
  set('GetSynchronizedSceneRate', 'float', 'int scene', (id: number) => scenes.get(id)?.rate ?? 0)

  set('NetworkCreateSynchronisedScene', 'int', `${AT}, int order, BOOL hold, BOOL loop, float p9, float phase, float rate`, (_x: number, _y: number, _z: number, _rx: number, _ry: number, _rz: number, _order: number, hold: boolean, loop: boolean) => create(undefined, loop, hold))
  set('NetworkAddPedToSynchronisedScene', 'void', 'Ped ped, int scene, char* dict, char* name, float blendIn, float blendOut, int duration, int flag, float rate, int p9', (ped: number, id: number, dict: string | null, name: string | null) => void join(id, ped, dict, name))
  set('NetworkAddEntityToSynchronisedScene', 'void', 'Entity entity, int scene, char* dict, char* name, float blendIn, float blendOut, int flag', (entity: number, id: number, dict: string | null, name: string | null) => void join(id, entity, dict, name))
  set('NetworkStartSynchronisedScene', 'void', 'int scene', change((scene) => (scene.start ??= now())))
  set('NetworkStopSynchronisedScene', 'void', 'int scene', (id: number) => {
    for (const { entity } of scenes.get(id)?.cast ?? []) entity.anim = undefined
    scenes.delete(id)
  })
  set('NetworkGetLocalSceneFromNetworkId', 'int', 'int scene', (id: number) => (scenes.has(id) ? id : -1))
  quiet(client, 'DetachSynchronizedScene AttachSynchronizedSceneToEntity')

  // Sem o clipe, o ator começa na origem da cena.
  const START = `char* dict, char* name, ${AT}, float phase, int order`
  set('GetAnimInitialOffsetPosition', 'Vector3', START, (_dict: string, _name: string, x: number, y: number, z: number) => vector([x, y, z]))
  set('GetAnimInitialOffsetRotation', 'Vector3', START, (_dict: string, _name: string, _x: number, _y: number, _z: number, ...turn: number[]) => vector(turn.slice(0, 3)))
}
