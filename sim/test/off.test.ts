// node --test sim/test/off.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Off } from '../src/off.ts'

test('o que foi parado volta na próxima vez, e um arquivo estragado não segura nada', () => {
  const dir = mkdtempSync(join(tmpdir(), 'off-'))
  const file = join(dir, 'off.json')
  const off = new Off(file)
  off.set([])
  assert.deepEqual(readdirSync(dir), [])
  off.set(['hud', 'garagem'])
  assert.deepEqual([new Off(file).names, new Off(file).has('hud'), readdirSync(dir)], [['garagem', 'hud'], true, ['off.json']])
  writeFileSync(file, '[1, "hud", {')
  assert.deepEqual(new Off(file).names, [])
  writeFileSync(file, '[1, "hud"]')
  assert.deepEqual(new Off(file).names, ['hud'])
})
