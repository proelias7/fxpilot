// node --test sim/test/props.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { joaat } from '../src/geometry/meta.ts'
import { Props } from '../src/props.ts'
import { boxYdr } from './ydr.ts'

const folder = mkdtempSync(join(tmpdir(), 'fxpilot-props-'))
after(() => rmSync(folder, { recursive: true, force: true }))
mkdirSync(join(folder, 'stream/maquinas'), { recursive: true })
writeFileSync(join(folder, 'stream/maquinas/Barraca.ydr'), boxYdr([-0.5, -0.25, 0], [0.5, 0.25, 2], 0xf800))
writeFileSync(join(folder, 'stream/comunidade.ydr'), boxYdr([-0.5, -0.25, 0], [0.5, 0.25, 2], 0xf800, true))
writeFileSync(join(folder, 'stream/ponteiro.ydr'), 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 10\n')
writeFileSync(join(folder, 'stream/torto.ydr'), boxYdr([0, 0, 0], [1, 1, 1], 0).subarray(0, 60))
const props = new Props()
props.learn(() => [folder])

test('a caixa é a do modelo, qualquer que seja a pasta e as maiúsculas', () => {
  assert.deepEqual(props.boxOf(joaat('barraca')), [-0.5, -0.25, 0, 0.5, 0.25, 2])
})

test('sem o modelo, ou com um que não dá para ler, não há caixa nem forma', () => {
  for (const name of ['prop_atm_01', 'ponteiro', 'torto']) {
    assert.equal(props.boxOf(joaat(name)), undefined)
    assert.equal(props.shapeOf(joaat(name)), undefined)
  }
})

test('a forma traz os pontos, os índices e a textura da seção física', () => {
  const shape = Buffer.from(props.shapeOf(joaat('barraca'))!)
  const length = shape.readUInt32LE(0)
  const { parts, textures } = JSON.parse(shape.subarray(4, 4 + length).toString())
  const piece = ([from, size]: [number, number]) => shape.subarray(4 + ((length + 3) & ~3) + from).subarray(0, size)
  assert.equal(parts.length, 1)
  assert.deepEqual([parts[0].texture, parts[0].blend, parts[0].indices[1]], [0, 'opaque', 72])
  const points = piece(parts[0].points)
  assert.equal(points.length, 24 * 24)
  // O primeiro ponto: posição, textura e a normal para trás de x.
  assert.deepEqual([0, 4, 8, 12, 16].map((at) => points.readFloatLE(at)), [-0.5, -0.25, 0, 0, 0])
  assert.deepEqual([20, 21, 22].map((at) => points.readInt8(at)), [-127, 0, 0])
  assert.deepEqual([textures[0].format, textures[0].width, piece(textures[0].data).readUInt16LE(0)], ['dxt1', 4, 0xf800])
})

test('os pontos podem estar no segundo lugar, como em muitos modelos da comunidade', () => {
  const [one, two] = ['barraca', 'comunidade'].map((name) => {
    const shape = Buffer.from(props.shapeOf(joaat(name))!)
    return shape.subarray(4 + ((shape.readUInt32LE(0) + 3) & ~3))
  })
  assert.deepEqual(two, one)
})
