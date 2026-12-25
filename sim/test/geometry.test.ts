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

test('a colisão sai da memória onde ninguém passa e é lida de novo quando alguém volta', (t) => {
  const far = new GameMap()
  const reads = [0, 0, 0]
  // Três chãos de 16 MB cada, longe um do outro.
  const floor = (at: number) => Float32Array.from({ length: 9 * 440_000 }, (_, i) => [at, 0, 5, at + 10, 0, 5, at, 10, 5][i % 9]!)
  for (const n of [0, 1, 2]) far.add(floor(n * 1000), () => (reads[n]!++, floor(n * 1000)))
  let now = 0
  t.mock.method(performance, 'now', () => (now += 6000))
  assert.deepEqual(reads, [0, 0, 0])
  for (const n of [0, 1, 2, 2, 0]) assert.equal(far.ground(n * 1000 + 1, 1, 8), 5)
  assert.deepEqual(reads, [2, 1, 1])
})

/** Caixa fechada, com as faces para fora como as do jogo. */
const solid = ([x0, y0, z0]: Vec3, [x1, y1, z1]: Vec3) => [
  ...quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
  ...quad([x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]),
  ...quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]),
  ...quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]),
  ...quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]),
  ...quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
]
const block = new GameMap()
block.add(
  Float32Array.from([
    ...solid([0, 0, 4], [30, 30, 5]),
    // Um prédio maciço, sem nada dentro, e uma mesa.
    ...solid([10, 10, 5], [16, 16, 12]),
    ...solid([4, 4, 5], [5, 5, 6]),
  ]),
)

test('coordenada livre, na altura do chão ou na de um ped', () => {
  assert.deepEqual(block.spot(3, 8, 5), { status: 'free', ground: 5, above_ground: 0 })
  assert.equal(block.spot(3, 8, 6).status, 'free')
})

test('coordenada na parede, dentro do sólido, no ar e enterrada', () => {
  assert.equal(block.spot(9.9, 12, 5).reason, 'wall')
  assert.equal(block.spot(13, 13, 5).reason, 'solid')
  assert.equal(block.spot(3, 8, 9).reason, 'in_air')
  // Um chão sem espessura, como o de quase toda rua, visto por baixo.
  assert.equal(map.spot(3, 3, 2).reason, 'below_ground')
  // Embaixo de uma laje pode haver o chão do mapa base.
  assert.equal(block.spot(3, 8, 3).status, 'unknown')
})

test('sem geometria é desconhecido, nunca livre', () => {
  assert.deepEqual(block.spot(100, 100, 5), { status: 'unknown', reason: 'no_geometry' })
  assert.equal(block.spot(3, 8, 90).status, 'unknown')
  assert.equal(new GameMap().spot(0, 0, 0).status, 'unknown')
  assert.equal(block.nearest(100, 100, 5, 15), undefined)
})

test('a posição livre mais perto sai da parede e não sobe na mesa', () => {
  for (const [x, y] of [[13, 13], [9.9, 12], [4.5, 4.5]] as const) {
    const near = block.nearest(x, y, 5, 15)!
    assert.equal(near.z, 5)
    assert.equal(block.spot(near.x, near.y, near.z).status, 'free')
    assert.ok(near.distance < 4, `${near.distance} m`)
  }
})
