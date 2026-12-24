import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { apply, fromEuler, type Matrix } from '../../engine/src/core/engine/world/rotation.ts'
import { callerOf, contextSetterOf } from '../natives.ts'

/** Onde fica um osso, a partir da origem da entidade, e para onde os eixos dele estão virados nela. */
export interface Joint {
  readonly at: readonly [number, number, number]
  readonly turn: Matrix
}

/** Como uma entidade fica presa a outra: o osso, e de quanto ela está dele e girada, nos eixos dele. */
interface Hold {
  readonly bone: number
  readonly offset: readonly [number, number, number]
  readonly turn: Matrix
}

/** Um giro seguido de outro: cada coluna é para onde vai um eixo. */
function after(outer: Matrix, inner: Matrix): Matrix {
  const axes = [0, 1, 2].map((k) => apply(outer, inner[k]!, inner[k + 3]!, inner[k + 6]!))
  return [0, 1, 2].flatMap((row) => axes.map((axis) => axis[row]!))
}

/**
 * O que está preso a outra entidade gira com ela, com o giro que o script deu, e fica no osso pedido. O motor só guarda a
 * distância na hora em que prende.
 */
export class Attachments {
  readonly #world: NonNullable<ResourceManager['world']>
  readonly #boneOf: (entity: ClientEntity, bone: number) => Joint
  readonly #holds = new Map<ClientEntity, Hold>()

  constructor(client: ResourceManager, boneOf: (entity: ClientEntity, bone: number) => Joint) {
    this.#world = client.world!
    this.#boneOf = boneOf
    const attach = callerOf(client, 'AttachEntityToEntity')
    contextSetterOf(client)(
      'AttachEntityToEntity',
      'void',
      'Entity entity, Entity to, int bone, float x, float y, float z, float rx, float ry, float rz, BOOL p9, BOOL soft, BOOL collision, BOOL ped, int order, BOOL fixed',
      (ctx, handle: number, to: number, bone: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, ...rest: unknown[]) => {
        attach(ctx, handle, to, bone, x, y, z, rx, ry, rz, ...rest)
        const entity = this.#world.byHandle(handle)
        if (entity?.attachedTo === undefined) return
        this.#holds.set(entity, { bone, offset: [x, y, z], turn: fromEuler(rx, ry, rz, rest[4] as number) })
        // Já: o script pode ler o lugar na linha seguinte.
        this.#settle(entity, new Set())
      },
    )
  }

  /** Um frame: tudo o que está preso vai para onde deve. */
  turn(): void {
    if (this.#holds.size === 0) return
    const alive = new Set(this.#world.entities)
    for (const entity of this.#holds.keys()) if (!alive.has(entity) || entity.attachedTo === undefined) this.#holds.delete(entity)
    const settled = new Set<ClientEntity>()
    for (const entity of this.#holds.keys()) this.#settle(entity, settled)
  }

  /** Primeiro quem segura, depois quem está preso nele. */
  #settle(entity: ClientEntity, settled: Set<ClientEntity>): void {
    const [hold, parent] = [this.#holds.get(entity), entity.attachedTo]
    if (hold === undefined || parent === undefined || settled.has(entity)) return
    settled.add(entity)
    this.#settle(parent, settled)
    const bone = this.#boneOf(parent, hold.bone)
    const [ox, oy, oz] = apply(bone.turn, ...hold.offset)
    const [dx, dy, dz] = apply(parent.rotation, bone.at[0] + ox, bone.at[1] + oy, bone.at[2] + oz)
    entity.rotation = after(parent.rotation, after(bone.turn, hold.turn))
    const [x, y, z] = [parent.x + dx, parent.y + dy, parent.z + dz].map(Math.fround) as [number, number, number]
    if (x !== entity.x || y !== entity.y || z !== entity.z) entity.moveTo(x, y, z)
  }
}
