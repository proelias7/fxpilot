// node --test sim/test/geometry.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GameMap } from '../src/geometry/map.ts'

type P = readonly [number, number, number]
const quad = (a: P, b: P, c: P, d: P) => [...a, ...b, ...c, ...a, ...c, ...d]
/** Um chão de 20 x 20 m com uma parede em x = 10, de y = 0 a 15, e um degrau de 0,3 m depois de x = 16. */
const map = new GameMap()
map.add(
  Float32Array.from([
    ...quad([0, 0, 5], [16, 0, 5], [16, 20, 5], [0, 20, 5]),
    ...quad([16, 0, 5.3], [20, 0, 5.3], [20, 20, 5.3], [16, 20, 5.3]),
    ...quad([10, 0, 5], [10, 15, 5], [10, 15, 9], [10, 0, 9]),
  ]),
)

test('altura do chão', () => {
  assert.equal(map.ground(3, 3, 8), 5)
  assert.equal(map.ground(3, 3, 4), undefined)
  assert.equal(map.ground(50, 3, 8), undefined)
})

test('raio acerta a parede, com a normal para quem olha', () => {
  const hit = map.ray([2, 5, 6], [18, 5, 6])!
  assert.deepEqual([hit.point[0], hit.normal[0], hit.distance].map(Math.round), [10, -1, 8])
  assert.equal(map.ray([2, 18, 6], [18, 18, 6]), undefined)
})

test('andar para na parede e sobe o degrau', () => {
  const blocked = map.walk([2, 5, 5], 18, 5).at
  assert.ok(blocked[0] > 9 && blocked[0] < 10, `parou em x = ${blocked[0]}`)
  const climbed = map.walk([12, 5, 5], 18, 5).at
  assert.ok(Math.abs(climbed[2] - 5.3) < 1e-5 && Math.abs(climbed[0] - 18) < 1e-6)
})

test('o caminho dá a volta na parede', () => {
  const path = map.path([5, 5, 5], [15, 5, 5])
  assert.deepEqual(path.at(-1), [15, 5, 5])
  assert.ok(path.some(([, y]) => y > 15), 'passou por dentro da parede')
})

test('um alvo absurdo não prende o simulador', () => {
  const start = performance.now()
  map.path([5, 5, 5], [-980660224, 1160912896, 0])
  assert.ok(performance.now() - start < 50)
})
