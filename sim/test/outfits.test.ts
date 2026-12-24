import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PedAppearance } from '../engine/src/core/engine/world/appearance.ts'
import { Outfits } from '../src/outfits.ts'

const dress = (ped: PedAppearance, pieces: Record<number, number>) => {
  for (const [slot, drawable] of Object.entries(pieces)) ped.components.set(+slot, [drawable, 0, 0])
}
const ENTRY = { 3: 1, 4: 10, 6: 5, 8: 15, 11: 7 }

test('a roupa de entrada chega aos poucos e continua a número 0', () => {
  const [outfits, ped] = [new Outfits(), new PedAppearance()]
  outfits.wear(1, ped, 0)
  dress(ped, ENTRY)
  outfits.wear(1, ped, 9000)
  dress(ped, { 7: 3 })
  outfits.wear(1, ped, 9500)
  assert.equal(outfits.of(1), 0)
  dress(ped, { 11: 8 })
  outfits.wear(1, ped, 20_000)
  assert.equal(outfits.of(1), 1)
})

test('uma peça de cada vez já conta, mesmo sem roupa de entrada, e cada roupa lembra o número dela', () => {
  const [outfits, ped] = [new Outfits(), new PedAppearance()]
  outfits.wear(1, ped, 0)
  const numbers = [5, 6, 5, 0].map((drawable) => {
    dress(ped, { 11: drawable })
    outfits.wear(1, ped, 100)
    return outfits.of(1)
  })
  assert.deepEqual(numbers, [1, 2, 1, 0])
  assert.equal(outfits.of(2), 0)
})

test('um modelo novo espera outra roupa de entrada', () => {
  const [outfits, ped, other] = [new Outfits(), new PedAppearance(), new PedAppearance()]
  outfits.wear(1, ped, 0)
  dress(ped, { 11: 5 })
  outfits.wear(1, ped, 100)
  outfits.wear(1, other, 5000)
  assert.equal(outfits.of(1), 0)
  dress(other, ENTRY)
  outfits.wear(1, other, 60_000)
  assert.equal(outfits.of(1), 0)
})
