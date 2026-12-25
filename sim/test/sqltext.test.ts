// node --test sim/test/sqltext.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sqlOf } from '../src/sqltext.ts'

test('Lua: aspas, colchetes, literais ligados e placeholders com nome', () => {
  const source = `
    -- MySQL.query('SELECT * FROM comentada')
    --[[ MySQL.query('SELECT * FROM bloco') ]]
    MySQL.query('SELECT * FROM a WHERE x = :x AND y = @y AND z = \\'@z\\'')
    MySQL.query("INSERT INTO b (c) " .. "VALUES (?)")
    MySQL.query([==[
      UPDATE c SET d = 1]==])
    print('nada aqui')
  `
  assert.deepEqual(
    sqlOf(source, 'lua').map((sql) => sql.trim()),
    ["SELECT * FROM a WHERE x = ? AND y = ? AND z = '@z'", 'INSERT INTO b (c) VALUES (?)', 'UPDATE c SET d = 1'],
  )
})

test('Lua: o que é montado em pedaços fica de fora', () => {
  const source = `
    q('SELECT * FROM ' .. nome)
    q('SELECT * FROM a WHERE id = ' .. id .. ' LIMIT 1')
    q(('SELECT * FROM %s'):format(nome))
    q(string.format('SELECT * FROM a WHERE id = %d', id))
    q(prefixo .. 'DELETE FROM a')
  `
  assert.deepEqual(sqlOf(source, 'lua'), [])
})

test('JS', () => {
  const source = `
    // query('SELECT * FROM comentada')
    query('SELECT * FROM a'); query(\`DELETE FROM b
      WHERE id = ?\`); query("SELECT * FROM " + nome); query(\`SELECT * FROM \${nome}\`)
  `
  assert.deepEqual(sqlOf(source, 'js'), ['SELECT * FROM a', 'DELETE FROM b\n      WHERE id = ?'])
})
