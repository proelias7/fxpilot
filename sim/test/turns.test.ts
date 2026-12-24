// node --test sim/test/turns.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { turns } from '../src/turns.ts'

/** Os quadros de uma página que pede um atrás do outro por `seconds`, num monitor de `hz`, com timers que atrasam até 1 ms. */
function frames(hz: number, fps: number, seconds: number, stall = 0): number[] {
  // A página já está aberta há um tempo quando pede o primeiro quadro.
  const start = 1000
  let now = start
  let wake: { at: number; run: () => void } | undefined
  let asked: ((now: number) => void)[] = []
  const seen: number[] = []
  let seed = 1
  const late = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const root = { __pace: 1000 / fps, performance: { now: () => now }, setTimeout: (run: () => void, ms: number) => void (wake = { at: now + Math.max(0, ms) + late(), run }) }
  const native = (run: (now: number) => void) => asked.push(run)
  const turn = turns(root, native)
  const go = () => native((at) => { seen.push(at); turn(go) })
  turn(go)
  for (let i = 1; (i * 1000) / hz < seconds * 1000; i++) {
    const refresh = start + (i * 1000) / hz
    while (wake !== undefined && wake.at < refresh) {
      const { at, run } = wake
      wake = undefined
      now = at
      run()
    }
    now = refresh
    if (stall > 0 && refresh > 2000 && refresh < 2000 + stall) continue
    const all = asked
    asked = []
    for (const run of all) run(refresh)
  }
  return seen
}

for (const hz of [60, 59.94, 60.05, 75, 100, 120, 144, 165, 200, 240]) {
  for (const fps of [30, 60]) {
    test(`${fps} FPS num monitor de ${hz} Hz é um teto, sem tremida`, () => {
      const seen = frames(hz, fps, 20)
      const rate = ((seen.length - 1) * 1000) / (seen.at(-1)! - seen[0]!)
      assert.ok(rate <= fps + 0.3 && rate > Math.min(fps, hz) - 0.6, `${rate.toFixed(2)} quadros por segundo`)
      // Nenhum quadro foge do intervalo por mais que uma atualização do monitor e o atraso do timer.
      const gaps = seen.slice(1).map((at, i) => at - seen[i]!)
      const off = gaps.filter((gap) => Math.abs(gap - 1000 / fps) > 1000 / hz + 1)
      assert.deepEqual(off, [])
    })
  }
}

test('depois de uma parada, os quadros perdidos não voltam numa rajada', () => {
  const after = frames(200, 60, 5, 500).filter((at) => at > 2500 && at < 3500)
  assert.ok(after.length <= 61, String(after.length))
})
