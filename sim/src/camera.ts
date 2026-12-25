/** Onde pôr a câmera de uma captura (look.ts). Só contas, para os testes rodarem sem o motor. */
import { apply, fromEuler, fromHeading, type Matrix } from '../engine/src/core/engine/world/rotation.ts'

export type Vec3 = readonly [number, number, number]

/** De que lado do alvo a câmera fica, nos eixos dele (direita, frente, cima). Um pouco acima, para o chão se ver. */
export const ANGLES = {
  front: [0, 1, 0.12],
  back: [0, -1, 0.12],
  right: [1, 0, 0.12],
  left: [-1, 0, 0.12],
  top: [0, 0, 1],
  three_quarter: [0.7, 0.75, 0.42],
} as const
export type Angle = keyof typeof ANGLES

const DEGREES = 180 / Math.PI
const RATIO = 16 / 9

/** A rotação de quem olha de `from` para `to`; a prumo, o alto da tela é `yaw`. */
export function aim(from: Vec3, to: Vec3, yaw = 0): Matrix {
  const [dx, dy, dz] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
  const flat = Math.hypot(dx, dy)
  return fromEuler(Math.atan2(dz, flat) * DEGREES, 0, flat < 1e-6 ? yaw : Math.atan2(-dx, dy) * DEGREES, 2)
}

/** O que se fotografa: onde está, para onde vira (graus) e a caixa dele nos próprios eixos. */
export interface Subject {
  readonly at: Vec3
  readonly yaw: number
  readonly box: readonly [number, number, number, number, number, number]
}

/** O meio da caixa, no mundo. */
export function middle({ at, yaw, box }: Subject): Vec3 {
  const [x, y, z] = apply(fromHeading(yaw), (box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2)
  return [at[0] + x, at[1] + y, at[2] + z]
}

/** A câmera de um lado do alvo, olhando o meio dele; sem `distance`, a menor em que a caixa inteira cabe, com folga. */
export function orbit(subject: Subject, angle: Angle, fov: number, distance?: number) {
  const { yaw, box } = subject
  const centre = middle(subject)
  const turn = fromHeading(yaw)
  const side = apply(turn, ...(ANGLES[angle] as Vec3))
  const length = Math.hypot(...side)
  const toward = side.map((value) => value / length) as unknown as Vec3
  const rotation = aim(toward, [0, 0, 0], yaw)
  let far = distance
  if (far === undefined) {
    const tall = Math.tan(fov / 2 / DEGREES)
    const axes = [apply(rotation, 1, 0, 0), apply(rotation, 0, 1, 0), apply(rotation, 0, 0, 1)]
    const half = [0, 1, 2].map((axis) => (box[axis + 3]! - box[axis]!) / 2)
    far = 0
    for (let corner = 0; corner < 8; corner++) {
      const at = apply(turn, ...(half.map((value, axis) => (corner & (1 << axis) ? value : -value)) as [number, number, number]))
      const [right, ahead, up] = axes.map((axis) => axis[0] * at[0] + axis[1] * at[1] + axis[2] * at[2]) as [number, number, number]
      far = Math.max(far, Math.abs(right) / (tall * RATIO) - ahead, Math.abs(up) / tall - ahead)
    }
    far = Math.max(0.8, far * 1.2)
  }
  const eye: Vec3 = [centre[0] + toward[0] * far, centre[1] + toward[1] * far, centre[2] + toward[2] * far]
  return { eye, rotation, distance: far, centre }
}
