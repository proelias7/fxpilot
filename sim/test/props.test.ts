// node --test sim/test/props.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { joaat } from '../src/geometry/meta.ts'
import { Props } from '../src/props.ts'
import { readPaint, readShape } from '../src/shapes.ts'
import { boxYdr, carYft } from './ydr.ts'

const folder = mkdtempSync(join(tmpdir(), 'fxpilot-props-'))
after(() => rmSync(folder, { recursive: true, force: true }))
mkdirSync(join(folder, 'stream/maquinas'), { recursive: true })
writeFileSync(join(folder, 'stream/maquinas/Barraca.ydr'), boxYdr([-0.5, -0.25, 0], [0.5, 0.25, 2], 0xf800))
writeFileSync(join(folder, 'stream/comunidade.ydr'), boxYdr([-0.5, -0.25, 0], [0.5, 0.25, 2], 0xf800, true))
writeFileSync(join(folder, 'stream/ponteiro.ydr'), 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 10\n')
writeFileSync(join(folder, 'stream/torto.ydr'), boxYdr([0, 0, 0], [1, 1, 1], 0).subarray(0, 60))
const props = new Props()
props.learn([folder])
const shapeOf = (name: string) => readShape(props.shapeOrder(joaat(name)))
/** O cabeçalho, e os bytes de cada pedaço que ele diz. */
const opened = (bytes: Uint8Array) => {
  const data = Buffer.from(bytes)
  const length = data.readUInt32LE(0)
  return { head: JSON.parse(data.subarray(4, 4 + length).toString()), piece: ([from, size]: [number, number]) => data.subarray(4 + ((length + 3) & ~3) + from).subarray(0, size) }
}

test('a caixa é a do modelo, qualquer que seja a pasta e as maiúsculas', () => {
  assert.deepEqual(props.boxOf(joaat('barraca')), [-0.5, -0.25, 0, 0.5, 0.25, 2])
})

test('sem o modelo, ou com um que não dá para ler, não há caixa nem forma', () => {
  for (const name of ['prop_atm_01', 'ponteiro', 'torto']) {
    assert.equal(props.boxOf(joaat(name)), undefined)
    assert.equal(shapeOf(name), undefined)
  }
})

test('a forma traz os pontos, os índices e a textura da seção física', () => {
  const { head: { parts }, piece } = opened(shapeOf('barraca')!)
  assert.equal(parts.length, 1)
  assert.deepEqual([parts[0].blend, parts[0].indices[1]], ['opaque', 72])
  const points = piece(parts[0].points)
  assert.equal(points.length, 24 * 24)
  // O primeiro ponto: posição, textura e a normal para trás de x.
  assert.deepEqual([0, 4, 8, 12, 16].map((at) => points.readFloatLE(at)), [-0.5, -0.25, 0, 0, 0])
  assert.deepEqual([20, 21, 22].map((at) => points.readInt8(at)), [-127, 0, 0])
  // A textura é pedida depois, pelo nome que a forma dá a ela; o peso dela já se sabe.
  const paint = opened(readPaint(props.paintOrder(parts[0].paint)!)!)
  const color = paint.piece(paint.head.data)
  assert.deepEqual([paint.head.format, paint.head.width, color.readUInt16LE(0), color.length], ['dxt1', 4, 0xf800, parts[0].weight])
})

test('os pontos podem estar no segundo lugar, como em muitos modelos da comunidade', () => {
  const [one, two] = ['barraca', 'comunidade'].map((name) => {
    const shape = Buffer.from(shapeOf(name)!)
    return shape.subarray(4 + ((shape.readUInt32LE(0) + 3) & ~3))
  })
  assert.deepEqual(two, one)
})

test('só vale o que vem das pastas dadas, e uma que continua não é lida de novo', () => {
  const other = mkdtempSync(join(tmpdir(), 'fxpilot-props-'))
  after(() => rmSync(other, { recursive: true, force: true }))
  mkdirSync(join(other, 'stream'))
  writeFileSync(join(other, 'stream/barraca.ydr'), boxYdr([-2, -2, 0], [2, 2, 1], 0xf800))
  writeFileSync(join(other, 'stream/bancada.ydr'), boxYdr([-1, -1, 0], [1, 1, 1], 0xf800))
  const props = new Props()
  const boxes = () => ['barraca', 'bancada'].map((name) => props.boxOf(joaat(name))?.[3])
  assert.deepEqual(boxes(), [undefined, undefined])
  props.learn([folder, other])
  assert.deepEqual(boxes(), [0.5, 1])
  // A que sai leva o dela; o nome repetido passa a ser o da outra.
  props.learn([other])
  assert.deepEqual(boxes(), [2, 1])
  // Um arquivo novo só entra quando alguém diz que a pasta mudou.
  writeFileSync(join(other, 'stream/balcao.ydr'), boxYdr([-3, -3, 0], [3, 3, 1], 0xf800))
  props.learn([other])
  assert.equal(props.boxOf(joaat('balcao')), undefined)
  props.forget(other)
  props.learn([other])
  assert.equal(props.boxOf(joaat('balcao'))?.[3], 3)
  props.learn([])
  assert.deepEqual(boxes(), [undefined, undefined])
})

test('um .yft traz as rodas nos lugares delas, as do outro lado viradas, e a cor vem do veículo', () => {
  const other = mkdtempSync(join(tmpdir(), 'fxpilot-props-'))
  after(() => rmSync(other, { recursive: true, force: true }))
  mkdirSync(join(other, 'stream'))
  writeFileSync(join(other, 'stream/carrinho.yft'), carYft([-1, -2, -0.5], [1, 2, 1], 0xffff, 0.5, { wheel_lf: [-1, 1.5, -0.25], wheel_rf: [1, 1.5, -0.25], wheel_lr: [-1, -1.5, -0.25] }))
  const props = new Props()
  props.learn([other])
  const model = joaat('carrinho')
  assert.deepEqual([props.boxOf(model), props.bottomOf(model)], [[-1, -2, -0.5, 1, 2, 1], -0.75])
  const [body, wheel] = opened(readShape(props.shapeOrder(model))!).head.parts
  assert.deepEqual([body.coat, body.gloss, body.places, wheel.coat], [1, true, undefined, 1])
  assert.deepEqual(wheel.places, [[1, 0, 0, 0, 1, 0, 0, 0, 1, -1, 1.5, -0.25], [-1, 0, 0, 0, -1, 0, 0, 0, 1, 1, 1.5, -0.25], [1, 0, 0, 0, 1, 0, 0, 0, 1, -1, -1.5, -0.25]])
})

test('a textura de um veículo pode estar no .ytd de que o dele herda', () => {
  const props = new Props()
  props.learn([folder], { of: new Map([[1, 2]]), parents: new Map([[2, 3], [3, 2]]) })
  assert.equal(props.paintOrder('car-2-0/pintura'), undefined)
  assert.equal(props.shapeOrder(1).ytd, undefined)
})
