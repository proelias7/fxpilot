import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wornFigure } from '../src/page/figure.js'
import { POSED, restOf } from '../src/skeleton.ts'

const rest = restOf()
const [ARM, HAND, LEFT, RIGHT] = [40269, 57005, 14201, 52301].map((bone) => POSED.indexOf(bone)) as [number, number, number, number]
/** Onde os ossos de um ped com o corpo de verdade ficam. */
const bodyAt = (actor: object) => {
  const { bones } = wornFigure({ type: 'ped', walked: 0, sway: 0, rush: 0, whole: true, ...actor } as never, [{ slot: 0, rest, sleeves: [0, 0] }] as never)
  return (bone: number) => [0, 1, 2].map((row) => {
    const at = bone * 12 + row * 4
    return bones[at + 3]! + [0, 1, 2].reduce((sum, axis) => sum + bones[at + axis]! * rest.places[bone * 3 + axis]!, 0)
  }) as [number, number, number]
}

test('quem anda pisa no chão com um dos pés e quase não ergue as mãos, e quem corre dobra os braços', () => {
  const still = bodyAt({})
  const floor = still(LEFT)[2]
  for (let walked = 0; walked < 2.4; walked += 0.1) {
    const [walking, running] = [0, 1].map((rush) => bodyAt({ walked, sway: 1, rush })) as [typeof still, typeof still]
    assert.ok(Math.abs(Math.min(walking(LEFT)[2], walking(RIGHT)[2]) - floor) < 0.01, `pé fora do chão em ${walked}`)
    assert.ok(walking(ARM)[2] - walking(HAND)[2] > 0.38, `mão erguida em ${walked}`)
    assert.ok(running(ARM)[2] - running(HAND)[2] < 0.38, `braço esticado em ${walked}`)
  }
})
