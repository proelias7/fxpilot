import { type Bone, carriersOf, POSED, type Rest, restOf, sharersOf, standing, TRACKED } from '../skeleton.ts'
import { type Part, partsOf } from './drawable.ts'
import type { Rsc } from './rsc.ts'

/** Uma peça de roupa, ou do corpo de um ped, com os ossos que levam cada ponto. */
export interface Worn {
  readonly parts: Part[]
  readonly rest: Rest
  /** Até onde ela cobre o braço e o antebraço, de 0 a 1: do que sobra, o boneco mostra o dele. */
  readonly sleeves: readonly [upper: number, fore: number]
  /** A altura do ponto mais baixo dela, no ped em pé: a sola de um calçado. */
  readonly sole: number
}

/** Os ossos do modelo de um .yft de ped. */
export function bonesOf(rsc: Rsc): Bone[] {
  const drawable = rsc.pointer(0x30)
  const skeleton = drawable === undefined ? undefined : rsc.pointer(drawable + 0x18)
  const bones = skeleton === undefined ? undefined : rsc.pointer(skeleton + 0x20)
  if (bones === undefined) return []
  return Array.from({ length: rsc.u16(skeleton! + 0x5e) }, (_, i) => {
    const at = bones + i * 80
    return { tag: rsc.u16(at + 0x44), parent: rsc.i16(at + 0x32), turn: [rsc.f32(at), rsc.f32(at + 4), rsc.f32(at + 8), rsc.f32(at + 12)], place: rsc.vec3(at + 0x10) }
  })
}

/** De cada pedaço de braço, o osso dele e o do fim. */
const SLEEVES = [[[45509, 61163], [40269, 28252]], [[61163, 18905], [28252, 57005]]].map((pair) => pair.map((bones) => bones.map((bone) => POSED.indexOf(bone)) as [number, number]))
/** Uma ponta de manga conta com esta parte do peso num osso só. */
const MOSTLY = 128

/** A peça em `at`, feita para o esqueleto `bones`; sem ele, para o de quase todos os peds. */
export function wornOf(rsc: Rsc, at: number, bones: readonly Bone[]): Worn {
  const rest = restOf(bones)
  const carriers = bones.length === 0 ? carriersOf() : carriersOf(bones, rest.fingers === undefined ? POSED : TRACKED)
  const sharers = sharersOf(bones.length === 0 ? undefined : bones)
  const parts = partsOf(rsc, at, undefined, (bone) => [carriers[bone] ?? 0, sharers[bone]])
  const spot = (bone: number) => rest.places.slice(bone * 3, bone * 3 + 3)
  const reach = ([from, to]: readonly [number, number]) => {
    const [start, end] = [spot(from), spot(to)]
    const way = end.map((value, axis) => value - start[axis]!)
    const long = way.reduce((sum, value) => sum + value * value, 0)
    let most = 0
    for (const { points, bones: carried } of parts) {
      const data = new DataView(points.buffer, points.byteOffset, points.length)
      for (let i = 0; i * 24 < points.length; i++) {
        let weight = 0
        for (let k = 0; k < 4; k++) if (carried![i * 8 + k] === from) weight += carried![i * 8 + 4 + k]!
        if (weight < MOSTLY) continue
        most = Math.max(most, way.reduce((sum, value, axis) => sum + value * (data.getFloat32(i * 24 + axis * 4, true) - start[axis]!), 0) / long)
      }
    }
    return Math.min(1, Math.round(most * 100) / 100)
  }
  const [upper, fore] = SLEEVES.map(([left, right]) => Math.min(reach(left!), reach(right!))) as [number, number]
  const stand = standing(rest)
  let sole = Infinity
  for (const { points, bones: carried } of parts) {
    const data = new DataView(points.buffer, points.byteOffset, points.length)
    for (let i = 0; i * 24 < points.length; i++) {
      const weights = carried!.subarray(i * 8 + 4, i * 8 + 8)
      const bone = carried![i * 8 + weights.indexOf(Math.max(...weights))]!
      sole = Math.min(sole, stand(bone, [0, 4, 8].map((at) => data.getFloat32(i * 24 + at, true)) as [number, number, number])[2])
    }
  }
  return { parts, rest, sleeves: [upper, fore], sole: Math.round(sole * 1000) / 1000 }
}
