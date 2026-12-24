import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clipOf, lengthsOf, PLACE, TURN } from '../src/geometry/clips.ts'
import { joaat } from '../src/geometry/meta.ts'
import { Rsc } from '../src/geometry/rsc.ts'
import { type Axis, ycd } from './ycd.ts'

const FRAMES = 40
const wave = (as: Exclude<Axis, number>['as'], size: number, phase: number): Axis => ({ as, values: Array.from({ length: FRAMES }, (_, i) => size * Math.sin(i / 5 + phase)) })
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 2e-3, `${what}: ${a}, e não ${b}`)

const file = (limit?: number) =>
  new Rsc(
    ycd(
      [
        {
          name: 'Aceno',
          frames: FRAMES,
          seconds: 1.3,
          tracks: [
            { bone: 0, kind: 0, axes: [wave('steps', 0.4, 0), wave('listed', 0.3, 1), -0.5] },
            { bone: 40269, kind: 1, axes: [wave('slopes', 0.5, 0), wave('raw', 0.4, 2), 0.1], missing: 3 },
            { bone: 28252, kind: 1, axes: [0.1, wave('slopes', 0.6, 1), 0.2], missing: 0 },
            { bone: 4089, kind: 1, axes: [0, 0, 0, 1] },
          ],
        },
        { name: 'parado', frames: 2, seconds: 1 / 30, tracks: [{ bone: 31086, kind: 1, axes: [0, 0, 0.6, 0.8] }], start: 0, end: 1 / 30, rate: 0.5 },
      ],
      limit,
    ),
  )

test('cada clipe de um .ycd tem a sua duração, com a pressa dele', () => {
  const lengths = lengthsOf(file())
  assert.equal(lengths.size, 2)
  near(lengths.get(joaat('aceno'))!, 1.3, 'aceno')
  near(lengths.get(joaat('parado'))!, 1 / 15, 'parado')
})

// Com 16 quadros por bloco, a animação é cortada em três.
for (const limit of [undefined, 16]) {
  test(`os ossos de um clipe saem quadro a quadro, de qualquer jeito que estejam gravados (${limit ?? 'um bloco'})`, () => {
    const clip = clipOf(file(limit), 'ACENO', new Set([0, 40269, 28252]))!
    const [{ frames, seconds, tracks }] = clip.layers as [(typeof clip.layers)[number]]
    assert.equal(frames, FRAMES)
    near(seconds, 1.3, 'segundos')
    // O dedo não foi pedido.
    assert.deepEqual(tracks.map(({ bone, kind }) => [bone, kind]), [[0, PLACE], [40269, TURN], [28252, TURN]])
    const [root, arm, elbow] = tracks.map(({ values }) => values) as [Float32Array, Float32Array, Float32Array]
    for (let i = 0; i < FRAMES; i++) {
      const at = (size: number, phase: number) => size * Math.sin(i / 5 + phase)
      ;[at(0.4, 0), at(0.3, 1), -0.5].forEach((value, k) => near(root[i * 3 + k]!, value, `raiz ${i}.${k}`))
      const [x, y] = [at(0.5, 0), at(0.4, 2)]
      ;[x, y, 0.1, Math.sqrt(1 - x * x - y * y - 0.01)].forEach((value, k) => near(arm[i * 4 + k]!, value, `braço ${i}.${k}`))
      const b = at(0.6, 1)
      ;[Math.sqrt(1 - 0.01 - b * b - 0.04), 0.1, b, 0.2].forEach((value, k) => near(elbow[i * 4 + k]!, value, `cotovelo ${i}.${k}`))
    }
  })
}

test('de um clipe que é um pedaço da animação só vem o trecho dele', () => {
  const tracks = [{ bone: 40269, kind: 1 as const, axes: [wave('steps', 0.5, 0), 0, 0], missing: 3 }]
  const rsc = new Rsc(ycd([{ name: 'meio', frames: FRAMES, seconds: 1.3, tracks, start: 0.6, end: 1 }], 16))
  const [{ first, tracks: [track] }] = clipOf(rsc, 'meio', new Set([40269]))!.layers as never as [{ first: number; tracks: [{ values: Float32Array }] }]
  // 0,6 s é o quadro 18, e 1 s, o 30.
  assert.deepEqual([first, track.values.length / 4], [18, 13])
  near(track.values[4 * 4]!, 0.5 * Math.sin(22 / 5), 'quadro 22')
})

test('o osso que não se mexe guarda um quadro só, e o clipe que não existe não dá nada', () => {
  assert.deepEqual([...clipOf(file(), 'parado', new Set([31086]))!.layers[0]!.tracks[0]!.values].map((value) => Math.round(value * 100) / 100), [0, 0, 0.6, 0.8])
  assert.equal(clipOf(file(), 'outro', new Set([31086])), undefined)
})
