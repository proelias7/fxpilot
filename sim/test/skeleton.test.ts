import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Clip, TURN } from '../src/geometry/clips.ts'
import { boneIn, POSED, poseOf, TRACKED } from '../src/skeleton.ts'

const still = (turns: Record<number, readonly number[]>): Clip => ({
  seconds: 1,
  layers: [{ start: 0, end: 1, rate: 1, frames: 2, seconds: 1, first: 0, tracks: Object.entries(turns).map(([bone, turn]) => ({ bone: Number(bone), kind: TURN, values: Float32Array.from(turn) })) }],
})
const playing = (turns: Record<number, readonly number[]>, upper = false) => poseOf([{ clip: still(turns), seconds: 0, upper, weight: 1 }])!
const near = (got: readonly number[], want: readonly number[]) => got.forEach((value, i) => assert.ok(Math.abs(value - want[i]!) < 0.03, `${got}, e não ${want}`))

test('com a raiz do clipe sem giro, o ped olha para a frente dele, de pé', () => {
  const pose = playing({ 0: [0, 0, 0, 1] })
  POSED.forEach((_, i) => assert.ok(Math.abs(pose.parts[i * 7 + 3]!) > 0.999, `osso ${i}`))
  near(boneIn(pose, 31086).at, [0, 0.02, 0.66])
  near(boneIn(pose, 57005).at, [0.27, 0.05, -0.08])
})

test('o osso que gira leva os que vêm depois dele, e só da cintura para cima quando o clipe é dela', () => {
  // De braços abertos, como no esqueleto do jogo: a mão direita vai para o lado, e a esquerda fica.
  const arm = { 40269: [-0.0622, 0.3612, 0.1358, 0.9205], 51826: [0, 0.7, 0, 0.7] }
  const pose = playing(arm, true)
  assert.equal(pose.whole, false)
  assert.ok(boneIn(pose, 57005).at[0] > 0.4)
  near(boneIn(pose, 18905).at, [-0.27, 0.05, -0.08])
  near(boneIn(pose, 52301).at, [0.11, -0.02, -0.9])
  // O objeto preso à mão vai com ela.
  assert.ok(boneIn(pose, 28422).at[0] > 0.4)
  assert.equal(playing(arm).whole, true)
})

test('os dedos seguem o clipe, à parte dos ossos que o boneco tem', () => {
  const pose = playing({ 40269: [-0.0622, 0.3612, 0.1358, 0.9205], 58867: [0, 0, 0.6, 0.8] }, true)
  assert.equal(pose.parts.length, POSED.length * 7)
  assert.deepEqual(pose.fingers?.flatMap((turn, i) => (turn === null ? [] : [TRACKED[POSED.length + i]])), [58867])
  assert.equal(playing({ 40269: [0, 0, 0, 1] }).fingers, undefined)
})
