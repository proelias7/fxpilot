// node --test sim/test/map.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { GameMap, hasMaps, indexMap, readCells, slice } from '../src/geometry/map.ts'
import { joaat } from '../src/geometry/meta.ts'
import { boxYbn, interior, ymap } from './meta.ts'
import { boxYdr } from './ydr.ts'

const root = mkdtempSync(join(tmpdir(), 'fxpilot-mapa-'))
after(() => rmSync(root, { recursive: true, force: true }))
const resource = (name: string, files: Record<string, Uint8Array | string>) => {
  const path = join(root, name)
  mkdirSync(join(path, 'stream'), { recursive: true })
  for (const [file, data] of Object.entries(files)) writeFileSync(join(path, 'stream', file), data)
  return { name, path }
}
const wall = boxYdr([-3, -0.25, 0], [3, 0.25, 4], 0x001f)
const near = (map: GameMap, x: number, y: number, margin = 0) => map.around(x, y, 10, margin).map(({ model, x, y }) => [model, Math.round(x * 100) / 100, Math.round(y * 100) / 100])
const names = (list: readonly (readonly number[])[]) => list.map(([model]) => ['parede', 'mesa', 'sofa'].find((name) => joaat(name) === model))

test('as peças de um mapa vêm das mais perto às mais longe, só até onde elas aparecem', () => {
  const map = new GameMap()
  map.fill(
    indexMap(
      [
        resource('rua', {
          'parede.ydr': wall,
          'protegida.ydr': 'FXAP e o resto cifrado',
          'rua.ymap': ymap([
            { model: 'parede', at: [50, 0, 10], reach: 100 },
            { model: 'parede', at: [10, 0, 10], reach: 100 },
            { model: 'parede', at: [30, 0, 10], reach: 5 },
            // O desenho simples de longe fica por cima da peça de verdade.
            { model: 'parede', at: [12, 0, 10], reach: 900, level: 1 },
            { model: 'protegida', at: [5, 0, 10], reach: 100 },
            { model: 'prop_do_jogo', at: [5, 0, 10], reach: 100 },
          ]),
        }),
      ],
      root,
    ),
  )
  const parede = joaat('parede')
  assert.deepEqual(near(map, 0, 0), [[parede, 10, 0], [parede, 50, 0]])
  assert.deepEqual(near(map, 28, 0), [[parede, 30, 0], [parede, 10, 0], [parede, 50, 0]].sort((a, b) => Math.abs(a[1]! - 28) - Math.abs(b[1]! - 28)))
  assert.deepEqual(near(map, 0, 5000), [])
  assert.equal(map.stamp, 1)
})

test('as peças de um interior giram com ele, e dos móveis só vêm os conjuntos ligados', () => {
  const map = new GameMap()
  map.fill(
    indexMap(
      [
        resource('casa', {
          'parede.ydr': wall,
          'mesa.ydr': boxYdr([-1, -1, 0], [1, 1, 1], 0xf800),
          'sofa.ydr': boxYdr([-1, -1, 0], [1, 1, 1], 0xf800),
          'casa.ytyp': interior('casa', [{ model: 'parede', at: [0, 5, 0], reach: 50 }], {
            rico: [{ model: 'sofa', at: [2, 0, 0], reach: 50 }],
            pobre: [{ model: 'mesa', at: [2, 0, 0], reach: 50 }],
          }),
          'casa.ymap': ymap([{ model: 'casa', at: [100, 200, 10], heading: 90, sets: ['pobre'] }]),
        }),
      ],
      root,
    ),
  )
  const list = near(map, 100, 200).sort((a, b) => b[2]! - a[2]!)
  assert.deepEqual(names(list), ['mesa', 'parede'])
  // Virado para o oeste, a frente dele é x para trás, e a direita é y para a frente.
  assert.deepEqual(list.map(([, x, y]) => [x, y]), [[100, 202], [95, 200]])
})

test('a colisão que as peças cobrem não se desenha, a de outro mapa sim, e as duas continuam valendo', () => {
  const map = new GameMap()
  const floor = resource('chao', { 'laje.ydr': boxYdr([-10, -10, -1], [10, 10, 0], 0x07e0), 'laje.ybn': boxYbn([-10, -10, 9], [10, 10, 10]), 'chao.ymap': ymap([{ model: 'laje', at: [0, 0, 10], reach: 100 }]) })
  const bare = resource('so_colisao', { 'patio.ybn': boxYbn([10, -10, 9], [30, 10, 10]) })
  map.fill(indexMap([floor, bare], root))
  assert.deepEqual([map.ground(0, 0, 12), map.ground(20, 0, 12)], [10, 10])
  const sides = (whole: boolean) => {
    const { floors } = slice(map.planOrder(10, 0, 10, 60, whole))
    return new Set(Array.from({ length: floors.length / 7 }, (_, i) => Math.sign((floors[i * 7]! + floors[i * 7 + 2]! + floors[i * 7 + 4]!) / 3 - 10)))
  }
  assert.deepEqual([sides(false), sides(true)], [new Set([1]), new Set([-1, 1])])
  assert.deepEqual([hasMaps(floor.path), hasMaps(root)], [true, false])
  // Lidos de novo sem nada, nada fica do que havia.
  map.fill(indexMap([], root))
  assert.deepEqual([map.around(0, 0, 10, 100), map.ground(0, 0, 12), map.stamp], [[], undefined, 2])
})

test('a colisão de quem chega perto é lida antes, uma vez só, e vale como a que se lê na hora', async () => {
  const map = new GameMap()
  map.fill(indexMap([resource('longe', { 'perto.ybn': boxYbn([-10, -10, 9], [10, 10, 10]), 'longe.ybn': boxYbn([500, -10, 9], [520, 10, 10]) })], root))
  const read: string[] = []
  const approach = () =>
    map.approach(30, 0, async (source) => {
      read.push(source.file.split(/[\\/]/).at(-1)!)
      return readCells(source)
    })
  approach()
  approach()
  await new Promise(setImmediate)
  // Daqui em diante o arquivo não faz falta.
  rmSync(join(root, 'longe/stream/perto.ybn'))
  approach()
  assert.deepEqual([read, map.ground(0, 0, 12)], [['perto.ybn'], 10])
  // Com alguém por perto ela fica; um minuto depois de ele ir embora, sai mesmo que caiba.
  const now = performance.now.bind(performance)
  try {
    performance.now = () => now() + 61_000
    approach()
    map.tidy()
    assert.equal(map.ground(0, 0, 12), 10)
    performance.now = () => now() + 130_000
    map.tidy()
    assert.equal(map.ground(0, 0, 12), undefined)
  } finally {
    performance.now = now
  }
})
