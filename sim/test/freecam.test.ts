// node --test sim/test/freecam.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply, fromEuler } from '../engine/src/core/engine/world/rotation.ts'
import { FreeCam } from '../src/freecam.ts'

const near = (got: readonly number[], want: readonly number[]) => got.forEach((value, i) => assert.ok(Math.abs(value - want[i]!) < 0.01, `${got} != ${want}`))
/** Olhando para -x (heading 90), 30 graus para baixo. */
const from = { handle: 7, script: 'x', x: 10, y: 20, z: 30, rotation: fromEuler(-30, 0, 90, 2), fov: 40 }
const nowhere = () => undefined
const at = ({ x, y, z }: FreeCam) => [x, y, z] as const

/** Voa 2 s com as teclas, sem mapa e com o chão bem embaixo, e diz quanto andou. */
function fly(keys: readonly string[], camera = new FreeCam(from)) {
  const start = at(camera)
  for (const key of keys) camera.key(key, true)
  for (let i = 0; i < 40; i++) camera.advance(0.05, nowhere, -1000)
  return at(camera).map((value, i) => value - start[i]!)
}
const length = (keys: readonly string[]) => Math.hypot(...fly(keys))

test('começa onde a câmera está e olhando para o mesmo lado', () => {
  const { camera } = new FreeCam(from)
  near([camera.x, camera.y, camera.z], [10, 20, 30])
  near(camera.rotation, from.rotation)
})

test('W vai para onde se olha, D para a direita e E para cima', () => {
  const toward = (keys: string[]) => fly(keys).map((value) => value / length(keys))
  near(toward(['W']), apply(from.rotation, 0, 1, 0))
  near(toward(['S']), apply(from.rotation, 0, -1, 0))
  near(toward(['D']), [0, 1, 0])
  near(toward(['E']), [0, 0, 1])
  near(toward(['SPACE']), [0, 0, 1])
  near(toward(['Q']), [0, 0, -1])
})

test('o Shift vai mais depressa, e a diagonal não vai mais que a reta', () => {
  assert.ok(Math.abs(length(['W', 'LSHIFT']) / length(['W']) - 4) < 0.01)
  near([length(['W', 'D']), length(['W', 'D', 'E'])], [length(['W']), length(['W'])])
})

test('soltar as teclas a para', () => {
  const camera = new FreeCam(from)
  fly(['W'], camera)
  camera.release()
  for (let i = 0; i < 40; i++) camera.advance(0.05, nowhere, -1000)
  const stopped = at(camera)
  camera.advance(0.1, nowhere, -1000)
  assert.deepEqual(at(camera), stopped)
})

test('não passa de olhar a prumo', () => {
  const camera = new FreeCam(from)
  camera.look(0, -500, 1)
  near(camera.camera.rotation, fromEuler(89, 0, 90, 2))
  camera.look(0, 500, 1)
  near(camera.camera.rotation, fromEuler(-89, 0, 90, 2))
})

test('a roda muda a velocidade, dentro dos limites', () => {
  const speed = (zoom: number) => {
    const camera = new FreeCam(from)
    camera.look(0, 0, zoom)
    return Math.hypot(...fly(['D'], camera))
  }
  assert.ok(speed(1.2) < speed(1) && speed(1) < speed(0.8))
  near([speed(1000) / speed(1), speed(0.001) / speed(1)], [0.5 / 6, 80 / 6])
})

test('sem mapa embaixo ela não passa do chão; com mapa, passa', () => {
  const down = (under: () => number | undefined) => {
    const camera = new FreeCam(from)
    camera.key('Q', true)
    for (let i = 0; i < 100; i++) camera.advance(0.1, under, 25)
    return camera.z
  }
  near([down(nowhere)], [25.3])
  assert.ok(down(() => 5) < 0)
})

test('o chão desenhado não sobe', () => {
  const camera = new FreeCam(from)
  let ground = 12
  camera.key('W', true)
  assert.equal(camera.advance(0.1, () => ground, 25), 12)
  ground = 18
  assert.equal(camera.advance(0.1, () => ground, 25), 12)
  ground = 4
  assert.equal(camera.advance(0.1, () => ground, 25), 4)
  assert.equal(camera.advance(0.1, nowhere, 25), 4)
})
