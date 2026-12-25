// node --test sim/test/camera.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply } from '../engine/src/core/engine/world/rotation.ts'
import { type Angle, aim, ANGLES, middle, orbit, type Subject, type Vec3 } from '../src/camera.ts'

const near = (got: readonly number[], want: readonly number[]) => got.forEach((value, i) => assert.ok(Math.abs(value - want[i]!) < 0.01, `${got} != ${want}`))
const car: Subject = { at: [10, 20, 30], yaw: 90, box: [-1, -2, 0, 1, 2, 1] }

test('o meio da caixa vira com o heading', () => {
  near(middle(car), [10, 20, 30.5])
  near(middle({ ...car, box: [-1, 0, 0, 1, 4, 1] }), [8, 20, 30.5])
})

test('cada lado é do alvo, não do mundo', () => {
  // Heading 90: a frente dele é -x, a direita é +y.
  const side = (angle: Angle) => orbit(car, angle, 50, 10).eye.map((value, i) => value - middle(car)[i]!)
  assert.ok(side('front')[0]! < -9)
  assert.ok(side('back')[0]! > 9)
  assert.ok(side('right')[1]! > 9)
  assert.ok(side('left')[1]! < -9)
  near(side('top'), [0, 0, 10])
})

test('sem distância, a caixa inteira cabe na imagem', () => {
  const tall = Math.tan((25 * Math.PI) / 180)
  for (const angle of Object.keys(ANGLES) as Angle[]) {
    const { eye, rotation } = orbit(car, angle, 50)
    const axes = [apply(rotation, 1, 0, 0), apply(rotation, 0, 1, 0), apply(rotation, 0, 0, 1)]
    for (let corner = 0; corner < 8; corner++) {
      // Heading 90 leva (x, y) a (-y, x).
      const [x, y, z] = [car.box[corner & 1 ? 3 : 0], car.box[corner & 2 ? 4 : 1], car.box[corner & 4 ? 5 : 2]] as const
      const from: Vec3 = [car.at[0] - y - eye[0], car.at[1] + x - eye[1], car.at[2] + z - eye[2]]
      const [right, ahead, up] = axes.map((axis) => axis[0] * from[0] + axis[1] * from[1] + axis[2] * from[2]) as [number, number, number]
      assert.ok(ahead > 0 && Math.abs(up) <= ahead * tall && Math.abs(right) <= ahead * tall * (16 / 9), `${angle}: canto ${corner} fora`)
    }
  }
})

test('a prumo, o alto da tela é o yaw dado', () => {
  near(apply(aim([0, 0, 5], [0, 0, 0], 90), 0, 0, 1), [-1, 0, 0])
})
