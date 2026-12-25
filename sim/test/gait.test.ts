import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Doing, Gait } from '../src/gait.ts'
import { type Clip, clipOf, lengthsOf } from '../src/geometry/clips.ts'
import { joaat } from '../src/geometry/meta.ts'
import { Rsc } from '../src/geometry/rsc.ts'
import { type TrackOf, ycd } from './ycd.ts'

const turn = (bone: number): TrackOf => ({ bone, kind: 1, axes: [0, 0, 0, 1] })
/** Um clipe que anda `metres` em `seconds`, com `steps` passos completos. */
const step = (name: string, seconds: number, metres: number, steps = 1) => ({
  name,
  frames: 41,
  seconds,
  tracks: [
    { bone: 58271, kind: 1 as const, axes: [0, 0, { as: 'raw' as const, values: Array.from({ length: 41 }, (_, i) => 0.4 * Math.cos((i / 40) * steps * 2 * Math.PI)) }], missing: 3 },
    { bone: 0, kind: 5 as const, axes: [0, { as: 'raw' as const, values: Array.from({ length: 41 }, (_, i) => (metres * i) / 40) }, 0] },
  ],
})
const still = (name: string, seconds = 1) => ({ name, frames: 2, seconds, tracks: [turn(24818)] })
const files: Record<string, Rsc> = {
  'move_m@generic': new Rsc(ycd([still('idle', 3), step('walk', 2, 3, 2), step('run', 0.75, 3), step('sprint', 0.5, 3.5)])),
  'move_strafe@generic': new Rsc(ycd([still('idle'), step('walk_fwd_90_loop', 1, 1.5), step('walk_fwd_0_loop', 1, 1.6), step('walk_fwd_45_loop', 1, 1.4)])),
  'weapons@pistol@': new Rsc(ycd(['idle', 'walk', 'run', 'aim_low_loop', 'aim_med_loop', 'aim_high_loop', 'fire_med', 'fire_high'].map((name, i) => still(name, 1.1 + i / 10)))),
  move_jump: new Rsc(ycd([still('jump_launch_l', 1.23)])),
  move_fall: new Rsc(ycd([still('fall_high', 3.9), still('low_land_stand', 1.17), still('low_land_run', 0.93)])),
  'veh@bike@sport@front@base': new Rsc(ycd([still('sit', 5)])),
}
/** Como sim/src/clips.ts, um clipe lido é sempre o mesmo. */
const read = new Map<string, Clip | undefined>()
const source = (names = Object.keys(files)) => ({
  has: (dict: string | number, name: string) => names.includes(String(dict)) && lengthsOf(files[dict]!).has(joaat(name)),
  of: (dict: string | number, name: string) => {
    const key = `${dict}/${name}`
    if (!read.has(key)) read.set(key, clipOf(files[dict]!, name, new Set([58271, 24818])))
    return read.get(key)
  },
})
const clip = (dict: string, name: string) => source().of(dict, name)!

const standing: Doing = { at: [0, 0], heading: 0, speed: 0, sway: 0, air: 0, crouched: false, female: false, clipset: undefined }
const gait = new Gait(source())
const near = (a: number, b: number, by = 1e-3) => assert.ok(Math.abs(a - b) < by, `${a} não é ${b}`)

test('sem a pasta exportada não há clipe nenhum, e a tela faz o passo', () => {
  assert.deepEqual(new Gait(source([])).of({}, 0, standing), [])
})

test('com ela, quem está parado toca o de parado, e quem anda, o passo da velocidade dele', () => {
  const [idle] = gait.of({}, 4000, standing)
  assert.equal(idle!.clip, clip('move_m@generic', 'idle'))
  near(idle!.seconds, 1)
  const walking = gait.of({}, 0, { ...standing, sway: 1, speed: 1.5 })
  assert.equal(walking[1]!.clip, clip('move_m@generic', 'walk'))
  near(walking[1]!.clip.travel, 3)
  // A 5,5 m/s, no meio do caminho entre correr (4) e disparar (7), os dois tocam no mesmo ponto do ciclo.
  const between = gait.of({}, 0, { ...standing, sway: 1, speed: 5.5 })
  near(between[2]!.weight, 0.5, 0.01)
  near(between[1]!.seconds / 0.75, between[2]!.seconds / 0.5)
})

test('o ciclo do passo segue o chão percorrido, e os pés não escorregam', () => {
  const ped = {}
  const at = (now: number, y: number) => gait.of(ped, now, { ...standing, sway: 1, speed: 1.5, at: [0, y] }).at(-1)!.seconds
  const first = at(1000, 10)
  // O clipe de andar tem dois passos completos em 3 m: a metade dele são 1,5 m.
  near(at(1500, 10.75) - first, 0.5, 0.01)
  near(at(2000, 11.5) - first, 1, 0.01)
  // Parado, com o tempo passando, o passo não anda; e quem um script pôs longe também não o dá.
  near(at(9000, 11.5) - first, 1, 0.01)
  near(at(9100, 500) - first, 1, 0.01)
})

test('a feminina sem os clipes dela usa os do masculino, e quem agacha sem os de agachar fica com a tela', () => {
  assert.equal(gait.of({}, 0, { ...standing, female: true }).length, 1)
  assert.equal(gait.of({}, 0, { ...standing, crouched: true }).length, 0)
})

test('a arma vai por cima do corpo, e quem mira anda de lado com o tronco no alvo', () => {
  const weapon = { group: 'GROUP_PISTOL', model: 'w_pi_pistol' }
  const carrying = gait.of({}, 0, { ...standing, weapon })
  assert.deepEqual(carrying.map(({ clip: { seconds }, upper }) => [Math.round(seconds * 10) / 10, upper]), [[3, false], [1.1, true]])

  const ped = {}
  const aiming = (now: number, x: number) => gait.of(ped, now, { ...standing, at: [x, 0], weapon, aim: 32.5, sway: 1, speed: 1.5 })
  for (let i = 0; i < 20; i++) aiming(i * 50, i * 0.075)
  const playing = aiming(1000, 1.5)
  assert.ok(playing.some((one) => one.clip === clip('move_strafe@generic', 'walk_fwd_90_loop') && one.weight > 0.95))
  const high = playing.find((one) => one.clip === clip('weapons@pistol@', 'aim_high_loop'))!
  near(high.weight, 0.5, 0.01)
  assert.ok(high.upper && high.facing)
  // Uma arma sem clipe de mirar fica com a pose da tela.
  assert.deepEqual(gait.of({}, 0, { ...standing, weapon: { group: 'GROUP_RIFLE', model: 'w_ar_carbinerifle' }, aim: 0 }), [])
})

test('quem pula toca o salto, depois a queda, e dobra os joelhos quando pousa', () => {
  const ped = {}
  const at = (now: number, air: number) => gait.of(ped, now, { ...standing, air }).map((one) => one.clip)
  const [launch, fall, land] = [clip('move_jump', 'jump_launch_l'), clip('move_fall', 'fall_high'), clip('move_fall', 'low_land_stand')]
  at(0, 0)
  at(50, 0.1)
  assert.ok(at(150, 0.4).includes(launch))
  assert.ok(!at(200, 0.6).includes(fall))
  assert.ok(at(900, 0.9).includes(fall))
  assert.ok(at(1000, 0).includes(land))
  assert.deepEqual(at(3000, 0), [clip('move_m@generic', 'idle')])
})

test('na moto ele senta como o jogo senta', () => {
  assert.deepEqual(gait.of({}, 0, { ...standing, riding: 'veh@bike@sport@front@base' }).map((one) => one.clip), [clip('veh@bike@sport@front@base', 'sit')])
})
