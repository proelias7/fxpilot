// node --test sim/test/guess.test.ts   (Node 22.18 ou mais novo, com o motor já baixado em sim/engine)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { evidence, learn, parse, render, shape, tablesOf } from '../src/guess.ts'

const none = () => undefined
function guess(table: string, script: readonly string[], values: readonly string[] = [], columnsOf: (table: string) => string[] | undefined = none) {
  const found = evidence()
  for (const sql of script) learn(parse(sql)!, table, found, false, columnsOf)
  for (const sql of values) learn(parse(sql)!, table, found, true, columnsOf)
  return render(table, shape(found))
}

test('tabelas de um comando, sem apelidos, WITH nem information_schema', () => {
  const sql = 'WITH w AS (SELECT * FROM a) SELECT * FROM w JOIN B x ON x.i = w.i WHERE EXISTS (SELECT 1 FROM c) AND 1 IN (SELECT 1 FROM information_schema.TABLES)'
  assert.deepEqual(tablesOf(parse(sql)!).sort(), ['B', 'a', 'c'])
})

test('o caso das skins: id citada e nunca inserida, tipos pelo nome', () => {
  const script = [
    'INSERT INTO skins_timed_grants (uid, skin_ref, expires_at) VALUES (?, ?, ?)',
    'DELETE FROM skins_timed_grants WHERE uid = ? AND (skin_ref = ? OR skin_ref = ? OR skin_ref = ?)',
    'SELECT id, uid, skin_ref FROM skins_timed_grants WHERE expires_at <= ? LIMIT 50',
    'DELETE FROM skins_timed_grants WHERE id = ?',
  ]
  assert.equal(
    guess('skins_timed_grants', script),
    'CREATE TABLE `skins_timed_grants` (\n  `id` BIGINT NOT NULL AUTO_INCREMENT,\n  `uid` BIGINT NULL,\n  `skin_ref` VARCHAR(255) NULL,\n  `expires_at` BIGINT NULL,\n  PRIMARY KEY (`id`)\n)',
  )
})

test('o valor de verdade vale mais que o literal e o nome, e só alarga', () => {
  const script = ["SELECT * FROM t WHERE uid = 'a'"]
  assert.match(guess('t', script), /`uid` VARCHAR\(255\)/)
  assert.match(guess('t', script, ['SELECT * FROM t WHERE uid = 1']), /`uid` BIGINT/)
  assert.match(guess('t', [], ['SELECT * FROM t WHERE uid = 1', 'SELECT * FROM t WHERE uid = 1.5']), /`uid` DOUBLE/)
  assert.match(guess('t', [], ["INSERT INTO t (a, b) VALUES ('2026-01-02 03:04:05', '{}')"]), /`a` DATETIME NULL,\n {2}`b` LONGTEXT/)
})

test('contas, chave única, datas e coluna de outra tabela', () => {
  const sql = guess('t', ['INSERT INTO t (nome, total) VALUES (?, ?) ON DUPLICATE KEY UPDATE total = total + VALUES(total)', 'SELECT created_at FROM t'])
  assert.match(sql, /`total` BIGINT DEFAULT 0/)
  assert.match(sql, /`created_at` DATETIME DEFAULT CURRENT_TIMESTAMP/)
  assert.match(sql, /UNIQUE KEY \(`nome`\)/)
  const joined = guess('t', ['SELECT nome, t.x, c.y, saldo AS s FROM t JOIN contas c ON c.id = t.dono ORDER BY s'], [], (table) => (table === 'contas' ? ['id', 'nome', 'saldo'] : undefined))
  assert.deepEqual([...joined.matchAll(/^ {2}`(\w+)`/gm)].map((match) => match[1]), ['x', 'dono'])
  assert.equal(guess('t', ['SELECT COUNT(*) FROM t']), 'CREATE TABLE `t` (\n  `id` BIGINT NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (`id`)\n)')
})
