// node --test sim/test/keep.test.ts   (Node 22.18 ou mais novo, com o motor já baixado em sim/engine)
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { SqliteClient } from '../engine/src/core/db/client.ts'
import { localTimeZone } from '../engine/src/core/scripting/time.ts'
import { Database } from '../src/database.ts'
import { Keeper } from '../src/keep.ts'

const sqlite = await WebAssembly.compile(readFileSync(new URL('../engine/node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm', import.meta.url)))
const folder = mkdtempSync(join(tmpdir(), 'fxpilot-keep-'))
after(() => rmSync(folder, { recursive: true, force: true }))

const idsOf = (n: number) => [`license:${String(n).repeat(40)}`, `steam:11000010000000${n}`, `discord:10000000000000000${n}`, 'ip:127.0.0.1']
const PLAYERS = new Map([1, 2, 3].map((n) => [n, idsOf(n)]))
/** Como o ecco guarda: a licença sem o tipo, o personagem numa tabela e a aparência em outra, pelo número dele. */
const ECCO = `
CREATE TABLE accounts (id int(10) NOT NULL AUTO_INCREMENT, whitelist tinyint(1) DEFAULT 0, chars int(10) DEFAULT 1, discord varchar(50), license varchar(50), PRIMARY KEY (id), UNIQUE KEY license (license));
CREATE TABLE characters (id int(10) NOT NULL AUTO_INCREMENT, license varchar(50), phone varchar(10), name varchar(50) DEFAULT 'Individuo', name2 varchar(50) DEFAULT 'Indigente', bank int(20) DEFAULT 5000, deleted int(1) DEFAULT 0, PRIMARY KEY (id), KEY license (license));
CREATE TABLE playerdata (Passport int(11) NOT NULL, dkey varchar(100) NOT NULL, dvalue longtext, PRIMARY KEY (Passport, dkey));
CREATE TABLE entitydata (dkey varchar(100) NOT NULL, dvalue longtext, PRIMARY KEY (dkey));
CREATE TABLE vehicles (id int(11) NOT NULL AUTO_INCREMENT, Passport int(11) NOT NULL, vehicle varchar(100), plate varchar(10), PRIMARY KEY (id), KEY Passport (Passport));
CREATE TABLE bank_accounts (id bigint(20) NOT NULL AUTO_INCREMENT, user_id varchar(50), PRIMARY KEY (id), KEY user_id (user_id));
CREATE TABLE bank_charts (account_id bigint(20) NOT NULL, day int(11) NOT NULL, value int(11), PRIMARY KEY (account_id, day));
CREATE TABLE banneds (license varchar(50) NOT NULL, reason text, PRIMARY KEY (license));
CREATE TABLE visitas (id int(11) NOT NULL AUTO_INCREMENT, license varchar(50), PRIMARY KEY (id));
INSERT INTO visitas VALUES (61000, 'de-verdade');
CREATE TABLE fotos (id int(11) NOT NULL AUTO_INCREMENT, passport int(11), foto blob, PRIMARY KEY (id));
INSERT INTO accounts (id, chars, discord, license) VALUES (1, 1, '777777777777', '${'1'.repeat(40)}');
INSERT INTO characters (id, license, phone, name, name2, bank) VALUES (1, '${'1'.repeat(40)}', '575-837', 'Elias', 'Devdois', 900), (2, '${'1'.repeat(40)}', '695-521', 'Individuo', 'Indigente', 10);
INSERT INTO playerdata VALUES (1, 'Datatable', '{"Position":{"x":10.5},"Inventory":{"1":{"item":"water","name":"Agua"}}}'), (1, 'Clothings', '{"pants":4}'), (2, 'Datatable', '{}');
INSERT INTO vehicles VALUES (1, 1, 'panto', 'AAA1111');
INSERT INTO bank_accounts VALUES (1, '1');
INSERT INTO bank_charts VALUES (1, 1, 50);`

async function city(file: string, sql = ECCO) {
  const client = await SqliteClient.create(sqlite, { name: 'teste', zone: localTimeZone(), clock: Date.now })
  assert.deepEqual(client.seed([{ path: 'seed', sql }]), [])
  const database = new Database()
  database.opened(client)
  const said: string[] = []
  const keeper = new Keeper(database, join(folder, file), PLAYERS, (text) => void said.push(text))
  keeper.open()
  const connection = keeper.watch(client).connection()
  const rows = (sql: string, values?: unknown[]) => JSON.parse(JSON.stringify(connection.query(sql, values))) as Record<string, unknown>[]
  return { keeper, said, connection, rows, run: (sql: string, values: unknown[] = []) => connection.execute(sql, values) as { insertId: number } }
}

/** O que o servidor faz quando alguém cria um personagem, e um pouco do que ele joga depois. */
function create({ run }: Awaited<ReturnType<typeof city>>, n: number, name: string) {
  const license = String(n).repeat(40)
  run('INSERT INTO accounts (license) VALUES (?)', [license])
  const { insertId: id } = run('INSERT INTO characters (license, name) VALUES (?, ?)', [license, name])
  run('INSERT INTO playerdata (Passport, dkey, dvalue) VALUES (?, ?, ?)', [id, 'Clothings', '{"pants":9}'])
  run('REPLACE INTO entitydata (dkey, dvalue) VALUES (?, ?)', [`Trunkchest:${id}:panto`, '{"1":"agua"}'])
  run('INSERT INTO vehicles (Passport, vehicle, plate) VALUES (?, ?, ?)', [id, 'panto', 'BBB2222'])
  const { insertId: account } = run('INSERT INTO bank_accounts (user_id) VALUES (?)', [String(id)])
  run('INSERT INTO bank_charts VALUES (?, ?, ?)', [account, 1, 70])
  return id
}

test('o personagem criado volta depois do reinício, com o que é dele, e o que é dos outros não', async () => {
  const first = await city('volta.json')
  const id = create(first, 2, 'Bia')
  assert.equal(id, 3)
  first.run("UPDATE characters SET bank = 1 WHERE id = 1")
  first.run("INSERT INTO vehicles (Passport, vehicle, plate) VALUES (1, 'kuruma', 'CCC3333')")
  first.run('INSERT INTO fotos (passport, foto) VALUES (?, ?)', [id, Uint8Array.of(0, 255, 128)])
  first.keeper.save()

  const second = await city('volta.json')
  assert.deepEqual(second.rows('SELECT id, name, bank FROM characters ORDER BY id'), [
    { id: 1, name: 'Elias', bank: 900 },
    { id: 2, name: 'Individuo', bank: 10 },
    { id: 3, name: 'Bia', bank: 5000 },
  ])
  assert.deepEqual(second.rows('SELECT dkey, dvalue FROM playerdata WHERE Passport = 3'), [{ dkey: 'Clothings', dvalue: '{"pants":9}' }])
  assert.deepEqual(second.rows('SELECT dkey FROM entitydata'), [{ dkey: 'Trunkchest:3:panto' }])
  assert.deepEqual(second.rows('SELECT Passport, plate FROM vehicles ORDER BY id'), [{ Passport: 1, plate: 'AAA1111' }, { Passport: 3, plate: 'BBB2222' }])
  assert.deepEqual(second.rows('SELECT b.user_id, c.value FROM bank_accounts b JOIN bank_charts c ON c.account_id = b.id ORDER BY b.id'), [{ user_id: '1', value: 50 }, { user_id: '3', value: 70 }])
  assert.deepEqual(second.rows('SELECT HEX(foto) foto FROM fotos'), [{ foto: '00FF80' }])
  assert.deepEqual(second.said, [])
  // Quem vem depois não pega o número de ninguém, e a segunda guarda tem o mesmo que a primeira.
  assert.equal(create(second, 3, 'Caio'), 4)
  second.keeper.save()
  assert.equal((await city('volta.json')).rows('SELECT COUNT(*) n FROM characters')[0]!.n, 4)
})

test('sem personagem, o player entra com uma cópia do mais completo da pessoa da config', async () => {
  const one = await city('pronto.json')
  assert.equal(one.keeper.equip(1), false)
  assert.equal(one.keeper.equip(2), true)
  assert.equal(one.keeper.equip(2), false)
  const license = '2'.repeat(40)
  const [person] = one.rows('SELECT * FROM characters WHERE license = ?', [license])
  assert.deepEqual({ ...person, phone: undefined }, { id: 3, license, phone: undefined, name: 'Player', name2: '2', bank: 900, deleted: 0 })
  assert.match(String(person!.phone), /^\d{3}-\d{3}$/)
  assert.notEqual(person!.phone, '575-837')
  // A conta tem de ter lugar para ele criar outro, e o Discord do dono não pode ficar em duas.
  assert.deepEqual(one.rows('SELECT id, chars, discord, license FROM accounts ORDER BY id').slice(1), [{ id: 1101, chars: 2, discord: '100000000000000002', license }])
  assert.deepEqual(one.rows('SELECT Passport, dkey, dvalue FROM playerdata WHERE Passport > 2 ORDER BY dkey'), one.rows('SELECT 3 Passport, dkey, dvalue FROM playerdata WHERE Passport = 1 ORDER BY dkey'))
  // O carro e a conta no banco são só do dono.
  assert.equal(one.rows('SELECT COUNT(*) n FROM vehicles')[0]!.n, 1)
  one.keeper.save()

  const two = await city('pronto.json')
  assert.equal(two.keeper.equip(2), false)
  assert.equal(two.rows('SELECT COUNT(*) n FROM characters WHERE license = ?', [license])[0]!.n, 1)
  // Conta nova: some tudo dele, e nada dos outros.
  assert.equal(two.keeper.equip(3), true)
  two.keeper.forget(2)
  assert.deepEqual(two.rows('SELECT id, name2 FROM characters ORDER BY id'), [{ id: 1, name2: 'Devdois' }, { id: 2, name2: 'Indigente' }, { id: 4, name2: '3' }])
  assert.deepEqual(two.rows('SELECT DISTINCT Passport FROM playerdata ORDER BY 1'), [{ Passport: 1 }, { Passport: 2 }, { Passport: 4 }])
  two.keeper.save()
  assert.equal((await city('pronto.json')).rows('SELECT COUNT(*) n FROM accounts')[0]!.n, 2)
})

test('o ESX e o QBCore: licença com prefixo, texto no lugar do número e o nome dentro de um JSON', async () => {
  const one = await city('esx.json', `
CREATE TABLE users (identifier varchar(60) NOT NULL, firstname varchar(16), lastname varchar(16), skin longtext, accounts longtext, PRIMARY KEY (identifier));
CREATE TABLE owned_vehicles (owner varchar(60), plate varchar(12) NOT NULL, PRIMARY KEY (plate));
INSERT INTO users VALUES ('char1:${'1'.repeat(40)}', 'Ana', 'Lima', '{"sex":0}', '{"bank":5}');`)
  assert.equal(one.keeper.equip(2), true)
  const mine = `char1:${'2'.repeat(40)}`
  assert.deepEqual(one.rows('SELECT * FROM users WHERE identifier = ?', [mine]), [{ identifier: mine, firstname: 'Player', lastname: '2', skin: '{"sex":0}', accounts: '{"bank":5}' }])
  one.run('INSERT INTO owned_vehicles VALUES (?, ?)', [mine, 'ABC1234'])
  one.keeper.save()
  assert.deepEqual((await city('esx.json')).said, [])

  const qb = await city('qb.json', `
CREATE TABLE players (id int(11) NOT NULL AUTO_INCREMENT, citizenid varchar(50) NOT NULL, license varchar(255), charinfo text, PRIMARY KEY (citizenid), KEY id (id));
CREATE TABLE playerskins (id int(11) NOT NULL AUTO_INCREMENT, citizenid varchar(255), skin text, PRIMARY KEY (id), KEY citizenid (citizenid));
INSERT INTO players VALUES (7, 'ABC12345', 'license:${'1'.repeat(40)}', '{"firstname":"Ana","lastname":"Lima","phone":"5551234","gender":1}');
INSERT INTO playerskins VALUES (1, 'ABC12345', '{"hat":1}');`)
  assert.equal(qb.keeper.equip(2), true)
  const [player] = qb.rows('SELECT * FROM players WHERE license = ?', [`license:${'2'.repeat(40)}`])
  assert.match(String(player!.citizenid), /^[A-Z]{3}\d{5}$/)
  const info = JSON.parse(String(player!.charinfo)) as Record<string, unknown>
  assert.deepEqual([info.firstname, info.lastname, info.gender, info.phone === '5551234'], ['Player', '2', 1, false])
  assert.deepEqual(qb.rows('SELECT skin FROM playerskins WHERE citizenid = ?', [player!.citizenid]), [{ skin: '{"hat":1}' }])
  qb.keeper.save()
  const again = await city('qb.json', `CREATE TABLE players (id int(11) NOT NULL AUTO_INCREMENT, citizenid varchar(50) NOT NULL, license varchar(255), PRIMARY KEY (citizenid), KEY id (id));`)
  // O banco de verdade perdeu uma coluna e uma tabela: volta o que cabe.
  assert.deepEqual(again.rows('SELECT citizenid FROM players'), [{ citizenid: player!.citizenid }])
  assert.equal(again.rows('SELECT COUNT(*) n FROM playerskins')[0]!.n, 1)
})

test('o banco de verdade cresce: o que era do player muda de número, com quem o cita', async () => {
  const one = await city('cresceu.json')
  create(one, 2, 'Bia')
  one.keeper.save()
  const two = await city('cresceu.json', `${ECCO}
INSERT INTO vehicles VALUES (2, 1, 'kuruma', 'DDD4444');
INSERT INTO bank_accounts VALUES (2, '2');
INSERT INTO bank_charts VALUES (2, 1, 11);`)
  assert.deepEqual(two.said, [])
  assert.deepEqual(two.rows('SELECT id, Passport, plate FROM vehicles ORDER BY id').slice(1), [{ id: 2, Passport: 1, plate: 'DDD4444' }, { id: 3, Passport: 3, plate: 'BBB2222' }])
  assert.deepEqual(two.rows("SELECT c.value FROM bank_accounts b JOIN bank_charts c ON c.account_id = b.id WHERE b.user_id = '3'"), [{ value: 70 }])
})

test('o personagem guardado muda de número se a cidade já usa o dele, ou se era da numeração longe de antes', async () => {
  const one = await city('numero.json')
  create(one, 2, 'Bia')
  create(one, 3, 'Caio')
  one.run('INSERT INTO playerdata VALUES (3, ?, ?)', ['Carteira', '{"passport":3,"valor":3}'])
  one.keeper.save()
  const all = async (sql: string) => {
    const { rows, said, keeper } = await city('numero.json', sql)
    assert.deepEqual(said, [])
    keeper.save()
    return {
      people: rows('SELECT id, name FROM characters WHERE id > 2 ORDER BY id').map(({ id, name }) => [id, name]),
      data: rows('SELECT Passport, dvalue FROM playerdata WHERE Passport > 2 ORDER BY Passport, dkey').map(({ Passport, dvalue }) => [Passport, dvalue]),
      chests: rows('SELECT dkey FROM entitydata ORDER BY dkey').map(({ dkey }) => dkey),
      cars: rows('SELECT Passport FROM vehicles WHERE Passport > 2 ORDER BY Passport').map(({ Passport }) => Passport),
      banks: rows('SELECT user_id FROM bank_accounts WHERE id > 1 ORDER BY id').map(({ user_id }) => user_id),
    }
  }
  const at = (bia: number, caio: number, first: unknown[][] = []) => ({
    people: [...first, [bia, 'Bia'], [caio, 'Caio']],
    data: [[bia, `{"passport":${bia},"valor":3}`], [bia, '{"pants":9}'], [caio, '{"pants":9}']],
    chests: [`Trunkchest:${bia}:panto`, `Trunkchest:${caio}:panto`],
    cars: [bia, caio],
    banks: [String(bia), String(caio)],
  })
  assert.deepEqual(await all(ECCO), at(3, 4))
  // O 4 ficou para trás com um personagem apagado: nenhum dos dois o herda.
  assert.deepEqual(await all(`${ECCO}\nINSERT INTO characters (id, license, name) VALUES (3, 'de-verdade', 'Real');\nINSERT INTO taxas VALUES (4);\n`.replace('CREATE TABLE fotos', 'CREATE TABLE taxas (Passport int(11) NOT NULL, PRIMARY KEY (Passport));\nCREATE TABLE fotos')), at(5, 6, [[3, 'Real']]))

  // Como as versões de antes guardavam: 1001 e 1002.
  const file = join(folder, 'numero.json')
  const old = JSON.parse(readFileSync(file, 'utf8').replaceAll('Trunkchest:5', 'Trunkchest:1001').replaceAll('Trunkchest:6', 'Trunkchest:1002').replace('\\"passport\\":5', '\\"passport\\":1001')) as { tables: { name: string; columns: string[]; rows: unknown[][] }[] }
  for (const { name, columns, rows } of old.tables) {
    const i = columns.indexOf(name === 'characters' ? 'id' : name === 'bank_accounts' ? 'user_id' : 'Passport')
    if (i >= 0) for (const row of rows) row[i] = String(Number(row[i]) + 996)
  }
  writeFileSync(file, JSON.stringify(old))
  assert.deepEqual(await all(ECCO), at(3, 4))
})

test('o que não pode voltar não impede a partida, e fica guardado à parte', async () => {
  const one = await city('choque.json')
  create(one, 2, 'Bia')
  one.keeper.save()
  const two = await city('choque.json', `${ECCO}\nINSERT INTO accounts (id, license) VALUES (1101, 'de-verdade');`)
  assert.equal(two.rows('SELECT COUNT(*) n FROM characters')[0]!.n, 2)
  assert.equal(two.rows('SELECT COUNT(*) n FROM playerdata WHERE Passport > 2')[0]!.n, 0)
  assert.match(two.said.join(), /já usa em accounts/)
  assert.match(readFileSync(join(folder, 'choque.json.old'), 'utf8'), /Bia/)
  writeFileSync(join(folder, 'ruim.json'), '{"version":1,"tab')
  const three = await city('ruim.json')
  assert.match(three.said.join(), /não devolvi/)
  assert.equal(three.keeper.equip(2), true)
})
