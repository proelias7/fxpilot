import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { LuaRuntime } from '../engine/src/core/lua/index.ts'
import { countAtJumps } from '../watchdog.mjs'

const original = readFileSync(new URL('../engine/src/core/lua/cfxlua.wasm', import.meta.url))
const runtime = await LuaRuntime.create(await WebAssembly.compile(countAtJumps(original)))
const watched = () => runtime.newState({ watchdog: { timeoutMs: 40 } })

const LOOPS = [
  'while true do end',
  'repeat until false',
  '::again:: goto again',
  'for _ = 1, math.maxinteger do end',
  'for _ = 1.0, math.huge do end',
  'for _ in function() return 1 end do end',
  'local function again() return again() end again()',
  'coroutine.wrap(function() while true do end end)()',
]

for (const loop of LOOPS) {
  test(`o vigia pega: ${loop}`, () => {
    const lua = watched()
    assert.throws(() => lua.run(`local n = 0\n${loop}`, '=teste'), /teste:2: script ran for more than 40 ms without yielding/)
    // O que vem depois roda como antes.
    assert.deepEqual(lua.run('local n = 0 for i = 1, 100000 do n = n + i end return n', '=teste'), [5000050000])
  })
}
