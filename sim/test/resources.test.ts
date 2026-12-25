// node --test sim/test/resources.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { errorsIn, similar } from '../src/resources.ts'

test('o nome errado sugere os mais parecidos', () => {
  const names = ['inventory', 'ox_lib', 'oxmysql', 'vrp', 'hud']
  assert.equal(similar('oxlib', names, 1)[0], 'ox_lib')
  assert.equal(similar('invent', names, 1)[0], 'inventory')
  assert.equal(similar('x', names).length, 5)
})

test('só as linhas de erro, com as resources que cada uma cita', () => {
  const found = errorsIn([
    '[script:loja] tudo bem',
    '[script:loja] ^1falhou^7',
    '[resources] SCRIPT ERROR: @banco/server.lua:3: nil\n> linha da pilha',
    '[resources] Could not start dependency vrp for resource hud.',
  ])
  assert.deepEqual(found, [
    { resources: ['loja'], text: 'falhou' },
    { resources: ['banco'], text: 'SCRIPT ERROR: @banco/server.lua:3: nil' },
    { resources: ['vrp', 'hud'], text: 'Could not start dependency vrp for resource hud.' },
  ])
})
