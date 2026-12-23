import { type Rsc, type Vec3 } from './rsc.ts'

/** Hash de nome do RAGE (joaat): o de assets, em minúsculas. */
export const joaat = (text: string): number => hashOf(text.toLowerCase())

function hashOf(text: string): number {
  let hash = 0
  for (const byte of Buffer.from(text)) {
    hash = (hash + byte) >>> 0
    hash = (hash + (hash << 10)) >>> 0
    hash = (hash ^ (hash >>> 6)) >>> 0
  }
  hash = (hash + (hash << 3)) >>> 0
  hash = (hash ^ (hash >>> 11)) >>> 0
  return (hash + (hash << 15)) >>> 0
}

/** Nomes de estrutura, ao contrário dos de assets, valem com as maiúsculas. */
const MLO = hashOf('CMloInstanceDef')

export interface MapEntity {
  /** Hash do nome do archetype. */
  readonly archetype: number
  readonly position: Vec3
  readonly rotation: readonly [number, number, number, number]
  readonly scaleXY: number
  readonly scaleZ: number
  /** Interior (MLO), cuja colisão é um .ybn com o nome do archetype. */
  readonly mlo: boolean
}

/** Entidades de um .ymap: um recurso META (versão 2) cuja raiz é um CMapData. */
export function readYmap(rsc: Rsc): MapEntity[] {
  const blocks = rsc.pointer(0x30)
  const count = rsc.u16(0x4c)
  if (blocks === undefined || count === 0) return []
  const block = (n: number) => {
    const at = blocks + (n - 1) * 16
    const data = n >= 1 && n <= count ? rsc.pointer(at + 8) : undefined
    return data === undefined ? undefined : { name: rsc.u32(at), data }
  }
  // Ponteiro do META: 12 bits de bloco (a partir de 1) e 20 de deslocamento nele.
  const resolve = (at: number) => {
    const pointer = rsc.u32(at)
    const found = block(pointer & 0xfff)
    return found === undefined ? undefined : { name: found.name, at: found.data + (pointer >>> 12) }
  }
  const root = block(rsc.u32(0x1c))
  if (root === undefined) return []
  const list = resolve(root.data + 96)
  if (list === undefined) return []
  const entities: MapEntity[] = []
  for (let i = 0; i < rsc.u16(root.data + 104); i++) {
    const entity = resolve(list.at + i * 8)
    if (entity === undefined) continue
    const { at } = entity
    const mlo = entity.name === MLO
    const [x, y, z, w] = [rsc.f32(at + 48), rsc.f32(at + 52), rsc.f32(at + 56), rsc.f32(at + 60)]
    entities.push({
      archetype: rsc.u32(at + 8),
      position: rsc.vec3(at + 32),
      // Só as entidades comuns gravam a rotação invertida.
      rotation: mlo ? [x, y, z, w] : [-x, -y, -z, w],
      scaleXY: rsc.f32(at + 64),
      scaleZ: rsc.f32(at + 68),
      mlo,
    })
  }
  return entities
}
