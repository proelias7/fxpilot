import assert from 'node:assert/strict'
import { test } from 'node:test'

import table from '../src/weapons.json' with { type: 'json' }
import { damageOf, hitBody, type Pose, scattered } from '../src/game/hits.ts'

/** O que acerta, em que altura, quem atira de 10 metros à frente, um pouco para o lado `x`. */
const at = (h: number, pose: Pose = 'standing', x = 0) => hitBody([x, 10, h], [0, -20, 0], pose)?.part

test('a bala acerta a cabeça, o tronco ou a perna conforme a altura, e passa por cima e entre as pernas', () => {
  assert.deepEqual([0.68, 0.35, 0.05].map((h) => at(h)), ['head', 'torso', 'torso'])
  assert.deepEqual([at(-0.5, 'standing', 0.1), at(0, 'standing', 0.26), at(1), at(-0.6), at(0.35, 'standing', 0.5)], ['limb', 'limb', undefined, undefined, undefined])
  // Agachado, a cabeça desce; deitado, o que passa na altura do peito não pega em nada.
  assert.deepEqual([at(0.68, 'low'), at(0.32, 'low')], [undefined, 'head'])
  assert.deepEqual([at(0.35, 'down'), hitBody([0, 0.3, 3], [0, 0, -6], 'down')?.part], [undefined, 'torso'])
})

test('o que está mais perto de quem atira é o que leva', () => {
  const side = hitBody([5, 0, 0.3], [-10, 0, 0], 'standing')
  assert.deepEqual([side?.part, side?.component], ['limb', 15])
  assert.ok(Math.abs(side!.at - (5 - 0.28) / 10) < 0.01)
  // Um tiro curto não chega.
  assert.equal(hitBody([0, 5, 0.3], [0, -4, 0], 'standing'), undefined)
})

test('o dano muda com a parte do corpo e a distância', () => {
  const gun = { damage: 30, head: 2, npcHead: 18, headRange: 40, limb: 0.8, near: 50, far: 150, fade: 0.4 }
  assert.deepEqual([damageOf(gun, 10, 'torso', true, true), damageOf(gun, 10, 'head', true, true), damageOf(gun, 10, 'head', false, true), damageOf(gun, 10, 'limb', true, true)], [30, 60, 540, 24])
  // SetPedSuffersCriticalHits(false), e a cabeça longe demais: dói como no peito.
  assert.deepEqual([damageOf(gun, 10, 'head', true, false), damageOf(gun, 45, 'head', true, true)], [30, 30])
  assert.deepEqual([50, 100, 150, 400].map((far) => Math.round(damageOf(gun, far, 'torso', true, true))), [30, 21, 12, 12])
})

test('o tiro sem mirar sai no máximo até o ângulo pedido, e com ele zero sai reto', () => {
  const ahead = [0.6, 0.8, 0] as const
  assert.deepEqual(scattered(ahead, 0), [0.6, 0.8, 0])
  for (const [far, turn] of [[1, 0], [1, 0.3], [0.5, 0.7]]) {
    const next = [far!, turn!]
    const out = scattered(ahead, 0.05, () => next.shift()!)
    const angle = Math.acos(out[0] * 0.6 + out[1] * 0.8)
    assert.ok(Math.abs(Math.hypot(...out) - 1) < 1e-9 && angle <= 0.0501, String(angle))
  }
})

test('toda arma de fogo do jogo tem dano, cadência, alcance e pente, menos a tranquilizante e a de um script da Rockstar', () => {
  const guns = Object.entries(table as unknown as Record<string, unknown[]>).filter(([, row]) => (row[7] as unknown[] | undefined)?.[4] === 'hit' && row[2] !== '')
  assert.ok(guns.length > 60, String(guns.length))
  const bad = guns.filter(([, row]) => {
    const [damage, pause, range, bullets] = row[7] as number[]
    return !(damage! > 0 && pause! > 0 && range! > 0 && bullets! > 0 && (row[4] as number) > 0)
  })
  assert.deepEqual(bad.map(([name]) => name), ['weapon_remotesniper', 'weapon_tranquilizer'])
})
