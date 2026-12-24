import type { NativeContext, ResourceManager } from '../engine/src/core/engine/index.ts'
import type { Camera } from '../engine/src/core/engine/world/cameras.ts'
import type { ClientEntity, ClientWorld } from '../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf } from '../engine/src/core/engine/world/entity.ts'
import { apply, fromEuler } from '../engine/src/core/engine/world/rotation.ts'
import { LuaVector } from '../engine/src/core/lua/index.ts'
import { hashString } from '../engine/src/core/natives/index.ts'
import { vehicleBox } from './models.ts'
import { setterOf } from './natives.ts'

type Vec = readonly [number, number, number]

const RATIO = 1920 / 1080
/** Até onde a câmera de um script ainda está mostrando alguém, e não a paisagem. */
const REACH: Record<number, number> = { [EntityType.ped]: 14, [EntityType.vehicle]: 25 }

/**
 * Onde ficam os ossos de um ped em pé, a partir da origem dele (direita, frente, cima). O boneco da janela
 * usa as mesmas medidas (sim/src/page/scene.js), então a câmera que segue um osso enquadra a parte certa.
 */
const BONES: Record<number, Vec> = {
  31086: [0, 0.02, 0.66], 12844: [0, 0.02, 0.66], 65068: [0, 0.1, 0.66], 39317: [0, 0, 0.52],
  24818: [0, 0, 0.36], 24817: [0, 0, 0.22], 24816: [0, 0, 0.1], 23553: [0, 0, 0.03], 57597: [0, 0, 0], 11816: [0, 0, 0],
  10706: [0.08, 0, 0.44], 64729: [-0.08, 0, 0.44], 40269: [0.2, 0, 0.42], 45509: [-0.2, 0, 0.42],
  28252: [0.25, -0.01, 0.16], 61163: [-0.25, -0.01, 0.16], 57005: [0.27, 0.05, -0.08], 18905: [-0.27, 0.05, -0.08],
  28422: [0.275, 0.07, -0.15], 6286: [0.275, 0.07, -0.15], 60309: [-0.275, 0.07, -0.15], 36029: [-0.275, 0.07, -0.15],
  51826: [0.1, 0, -0.08], 58271: [-0.1, 0, -0.08], 36864: [0.11, 0, -0.48], 63931: [-0.11, 0, -0.48],
  52301: [0.11, -0.02, -0.9], 14201: [-0.11, -0.02, -0.9], 20781: [0.12, 0.12, -0.96], 2108: [-0.12, 0.12, -0.96],
}

const FEMALE = hashString('mp_f_freemode_01')
const FREEMODE = new Set([hashString('mp_m_freemode_01'), FEMALE])

/** Para onde uma câmera aponta ou a quem está presa. */
interface Link {
  at?: (() => Vec | undefined) | undefined
  on?: (() => Vec | undefined) | undefined
}

/** A câmera que um script põe no lugar da do jogo, e quem ela mostra: é o que a janela desenha atrás das telas de personagem e de garagem. */
export class Scene {
  /** Se é a câmera de um script que se vê, e não a do jogo. */
  shown = false
  readonly #world: ClientWorld
  readonly #links = new Map<Camera, Link>()

  constructor(client: ResourceManager) {
    this.#world = client.world!
    this.#natives(client)
  }

  /** Um frame: as câmeras presas a alguém vão atrás dele. */
  turn(): void {
    for (const [camera, link] of this.#links) {
      if (this.#world.cameras.get(camera.handle) !== camera) this.#links.delete(camera)
      else this.#follow(camera, link)
    }
    this.shown = this.#world.cameras.rendered !== undefined
  }

  #follow(camera: Camera, { at, on }: Link): void {
    const place = on?.()
    if (place !== undefined) [camera.x, camera.y, camera.z] = place
    const target = at?.()
    if (target === undefined) return
    const [dx, dy, dz] = [target[0] - camera.x, target[1] - camera.y, target[2] - camera.z]
    const flat = Math.hypot(dx, dy)
    if (flat + Math.abs(dz) < 1e-6) return
    const degrees = 180 / Math.PI
    camera.rotation = fromEuler(Math.atan2(dz, flat) * degrees, 0, Math.atan2(-dx, dy) * degrees, 2)
  }

  /** Um ponto do mundo na tela, em frações dela. */
  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const camera = this.#world.cameras.rendered
    if (camera === undefined) return { x: 0, y: 0, visible: false }
    const m = camera.rotation
    const [dx, dy, dz] = [x - camera.x, y - camera.y, z - camera.z]
    // A inversa de uma rotação é a transposta: direita, frente e cima da câmera.
    const right = m[0]! * dx + m[3]! * dy + m[6]! * dz
    const ahead = m[1]! * dx + m[4]! * dy + m[7]! * dz
    const up = m[2]! * dx + m[5]! * dy + m[8]! * dz
    if (ahead < 0.05) return { x: 0, y: 0, visible: false }
    const zoom = 0.5 / Math.tan((camera.fov * Math.PI) / 360)
    const at = { x: 0.5 + ((right / ahead) * zoom) / RATIO, y: 0.5 - (up / ahead) * zoom }
    return { ...at, visible: at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= 1 }
  }

  /** Quem a câmera do script mostra. Um personagem que o script escondeu também vem: a janela o desenha translúcido. */
  #actors(camera: Camera): ClientEntity[] {
    const seen = [...this.#world.entities].filter((entity) => {
      const type = entityTypeOf(entity.type)
      const reach = REACH[type]
      if (reach === undefined || entity.vehicle !== undefined || (hidden(entity) && type !== EntityType.ped)) return false
      if (Math.hypot(entity.x - camera.x, entity.y - camera.y, entity.z - camera.z) > reach) return false
      // De perto só um pedaço cabe na tela: vale qualquer altura do corpo.
      return [-0.9, -0.45, 0, 0.4, 0.66].some((up) => this.project(entity.x, entity.y, entity.z + up).visible)
    })
    return seen.slice(0, 24)
  }

  describe() {
    const camera = this.#world.cameras.rendered
    if (camera === undefined) return undefined
    const actors = this.#actors(camera)
    return {
      camera: { x: camera.x, y: camera.y, z: camera.z, m: camera.rotation, fov: camera.fov },
      floor: this.#floor(camera, actors[0]),
      actors: actors.map((entity) => {
        const place = {
          x: entity.x,
          y: entity.y,
          z: entity.z,
          m: entity.rotation,
          model: entity.model >>> 0,
          alpha: Math.round((entity.alpha / 255) * 100) / 100,
          hidden: hidden(entity),
        }
        if (entityTypeOf(entity.type) === EntityType.vehicle) {
          const { parts } = entity
          return {
            ...place,
            type: 'vehicle' as const,
            box: vehicleBox(entity.model) ?? [-1, -2.3, -0.6, 1, 2.3, 0.9],
            paint: parts.customPrimary,
            colour: parts.primaryColour,
            doors: [...parts.openDoors],
          }
        }
        const { components, props, overlays, hair, headBlend, eyes } = entity.appearance
        return {
          ...place,
          type: 'ped' as const,
          female: entity.model === FEMALE,
          freemode: FREEMODE.has(entity.model),
          components: Object.fromEntries([...components].map(([slot, [drawable, texture]]) => [slot, [drawable, texture]])),
          props: Object.fromEntries([...props].map(([slot, [drawable, texture]]) => [slot, [drawable, texture]])),
          beard: overlays.get(1)?.value ?? 255,
          beardColour: overlays.get(1)?.firstColour ?? 0,
          lips: overlays.get(8)?.value ?? 255,
          lipsColour: overlays.get(8)?.firstColour ?? 0,
          hair,
          eyes,
          skin: headBlend[7] > 0.5 ? headBlend[4] : headBlend[3],
        }
      }),
    }
  }

  /** A altura do chão que a câmera vê: a dos pés de quem está em cena, ou do player se ele está por perto. */
  #floor(camera: Camera, first: ClientEntity | undefined): number {
    if (first !== undefined) return entityTypeOf(first.type) === EntityType.ped ? first.z - 1 : first.z + (vehicleBox(first.model)?.[2] ?? -0.6)
    const ped = this.#world.playerPed
    if (Math.hypot(ped.x - camera.x, ped.y - camera.y) < 400) return ped.z - 1
    // Uma vista da cidade: a altura em que ficam quase todas as ruas dela.
    return Math.min(30, camera.z - 2)
  }

  #natives(client: ResourceManager): void {
    const set = setterOf(client)
    const { natives } = client
    const cameras = this.#world.cameras
    const link = (handle: number, change: Link) => {
      const camera = cameras.get(handle)
      if (camera === undefined) return
      const next = { ...this.#links.get(camera), ...change }
      this.#links.set(camera, next)
      // Já: o script pode ler a rotação na linha seguinte.
      this.#follow(camera, next)
    }
    /** Um lugar preso a uma entidade, ou a um osso dela; `relative` gira junto com ela. */
    const near = (handle: number, bone: number, x: number, y: number, z: number, relative: boolean) => () => {
      const entity = this.#world.byHandle(handle)
      if (entity === undefined) return undefined
      const at = bone === 0 ? ([0, 0, 0] as const) : boneOf(entity, bone)
      const [bx, by, bz] = apply(entity.rotation, ...at)
      const [ox, oy, oz] = relative ? apply(entity.rotation, x, y, z) : [x, y, z]
      return [entity.x + bx + ox, entity.y + by + oy, entity.z + bz + oz] as const
    }
    const OFFSET = 'float x, float y, float z, BOOL relative'
    set('PointCamAtCoord', 'void', 'Cam cam, float x, float y, float z', (cam: number, x: number, y: number, z: number) => link(cam, { at: () => [x, y, z] }))
    set('PointCamAtEntity', 'void', `Cam cam, Entity entity, ${OFFSET}`, (cam: number, entity: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { at: near(entity, 0, x, y, z, relative) }),
    )
    set('PointCamAtPedBone', 'void', `Cam cam, Ped ped, int bone, ${OFFSET}`, (cam: number, ped: number, bone: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { at: near(ped, bone, x, y, z, relative) }),
    )
    set('StopCamPointing', 'void', 'Cam cam', (cam: number) => link(cam, { at: undefined }))
    set('AttachCamToEntity', 'void', `Cam cam, Entity entity, ${OFFSET}`, (cam: number, entity: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { on: near(entity, 0, x, y, z, relative) }),
    )
    set('AttachCamToPedBone', 'void', `Cam cam, Ped ped, int bone, ${OFFSET}`, (cam: number, ped: number, bone: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { on: near(ped, bone, x, y, z, relative) }),
    )
    set('DetachCam', 'void', 'Cam cam', (cam: number) => link(cam, { on: undefined }))
    // Quem põe a rotação à mão não quer mais que a câmera aponte sozinha.
    const original = natives.byName('SetCamRot')!.impl as (ctx: NativeContext, ...args: unknown[]) => unknown
    natives.mock('SetCamRot', (ctx, ...args) => {
      link(args[0] as number, { at: undefined })
      return original(ctx, ...args)
    })

    const bone = (handle: number, id: number, x = 0, y = 0, z = 0) => {
      const at = near(handle, id, x, y, z, true)()
      return new LuaVector('vector3', ...((at ?? [0, 0, 0]).map(Math.fround) as [number, number, number]))
    }
    set('GetPedBoneCoords', 'Vector3', 'Ped ped, int bone, float x, float y, float z', bone)
    set('GetWorldPositionOfEntityBone', 'Vector3', 'Entity entity, int bone', (handle: number, id: number) => bone(handle, id))
    set('GetEntityBonePosition_2', 'Vector3', 'Entity entity, int bone', (handle: number, id: number) => bone(handle, id))
  }
}

const hidden = (entity: ClientEntity): boolean => !entity.visible || entity.alpha === 0

function boneOf(entity: ClientEntity, bone: number): Vec {
  return (entityTypeOf(entity.type) === EntityType.ped ? BONES[bone] : undefined) ?? [0, 0, 0]
}
