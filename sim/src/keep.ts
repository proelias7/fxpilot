/**
 * As contas e os personagens dos players de teste. O banco é uma cópia nova a cada início: o que eles criam aqui fica
 * num arquivo do fxpilot e volta para a cópia seguinte. O banco de verdade não muda.
 *
 * Nada diz de quem é uma linha. Ela é de um player se traz um identificador dele, ou o número de algo que já é dele
 * (o personagem, a conta do banco). Para um número não querer dizer duas coisas, os personagens seguem a numeração da
 * cidade a partir do primeiro número que nada nela cita, e as outras tabelas de contas numeram numa faixa só delas.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

import type { DatabaseClient, DatabaseConnection } from '../engine/src/core/db/client.ts'
import { type Database, insert, quoted, type Table, tableOf } from './database.ts'
import { type Column, holding, IDENTITY, type Layout, layoutsOf, marks, rowsOf, telling, TELLING } from './layout.ts'
import { equip } from './starter.ts'

/** Uma coluna que diz de quem é a linha. */
const PERSON = /passport|user_?id|owner|char(acter)?_?id|citizen|player_?id|account_?id|license|steam|discord|fivem|identifier/i
/** A numeração dos personagens vem primeiro: é a que se vê no jogo. */
const PEOPLE = /char|player|user|citizen/i
const WRITES = /^\W*(insert|replace|update|delete|load|with|create|alter|drop|rename|truncate)\b/i
const RESHAPES = /^\W*(create|alter|drop|rename)\b/i
/** O que pode ser o nome de uma tabela. Uma palavra a mais não faz mal: só as que existem contam. */
const NAMED = /\b(?:into|insert|replace|update|from|join|table|ignore|exists|low_priority|delayed)\s+(?=(?:`?[\w$]+`?\s*\.\s*)?`?([\w$]+))/gi
/** Depois de uma escrita, quanto esperar pelas próximas, em ms. */
const PATIENCE = 3000
/** Quantos passos seguir de uma linha à outra: conta, personagem, conta do banco, extrato dela. */
const STEPS = 4

interface Saved {
  readonly version: 1
  readonly tables: readonly Table[]
}

const VERSION = 1

/** Quantos números seguidos têm de estar livres para os personagens dos players de teste. */
const ROOM = 8
/** Até onde se procura por eles. Um guardado mais longe que isto muda de número: era como as versões de antes numeravam. */
const REACH = 100

const singular = (word: string) => word.replace(/ies$/i, 'y').replace(/s$/i, '')

/** Como outra tabela da mesma família cita esta: bank_accounts é `account_id` em bank_charts. */
function citedAs(name: string, other: Layout): RegExp {
  const words = name.split('_')
  const last = escaped(singular(words.at(-1)!))
  if (words.length === 1) return new RegExp(`^${last}_?id$`, 'i')
  const related = other.name.split('_')[0]!.toLowerCase() === words[0]!.toLowerCase()
  return new RegExp(`^(${escaped(singular(name))}${related ? `|${last}` : ''})_?id$`, 'i')
}

/** Quem são os donos, no meio de uma procura: o que já se sabe que é deles. */
interface Owned {
  /** Os identificadores deles. */
  readonly identities: readonly string[]
  /** Números das tabelas de contas e personagens, e os textos que não se repetem. */
  readonly ids: Set<string>
  /** Números que só valem para quem cita aquela tabela. */
  readonly others: Map<string, Set<string>>
}

export class Keeper {
  readonly #database: Database
  readonly #file: string | undefined
  /** Os identificadores de cada player de teste; o 1 é a pessoa da config, e dela só é daqui o que ela criou aqui. */
  readonly #players: ReadonlyMap<number, readonly string[]>
  readonly #log: (text: string) => void
  /** Tabelas em que algo foi escrito: só nelas pode haver algo novo. */
  readonly #touched = new Set<string>()
  /** O maior número que veio na cópia, por tabela de contas e personagens. */
  readonly #copied = new Map<string, number>()
  /** A tabela dos personagens: o número deles é o que se vê no jogo. */
  #people: Layout | undefined
  #layouts: Map<string, Layout> | undefined
  #timer: NodeJS.Timeout | undefined
  #cost = 0
  #written: string | undefined

  constructor(database: Database, file: string | undefined, players: ReadonlyMap<number, readonly string[]>, log: (text: string) => void) {
    this.#database = database
    this.#file = file
    this.#players = players
    this.#log = log
  }

  /** O mesmo banco, avisando das escritas. */
  watch<T extends DatabaseClient>(client: T): T {
    const seen = <R>(sql: string, run: () => R): R => {
      const result = run()
      this.wrote(sql)
      return result
    }
    const connection = (): DatabaseConnection => {
      const inner = client.connection()
      return {
        query: (sql, values) => seen(sql, () => inner.query(sql, values)),
        execute: (sql, values) => seen(sql, () => inner.execute(sql, values)),
        statement: (sql, values) => seen(sql, () => inner.statement(sql, values)),
        blocked: (sql) => inner.blocked(sql),
        release: () => inner.release(),
      }
    }
    return Object.assign({ version: client.version, connection, seed: client.seed.bind(client) }, 'seeded' in client ? { seeded: client.seeded } : {}) as unknown as T
  }

  wrote(sql: string): void {
    if (!WRITES.test(sql)) return
    if (RESHAPES.test(sql)) this.#layouts = undefined
    // Um INSERT pode trazer uma foto inteira: a tabela está no começo.
    for (const [, table] of sql.slice(0, 2000).matchAll(NAMED)) this.#touched.add(table!.toLowerCase())
    this.#later()
  }

  layouts(connection: DatabaseConnection): Map<string, Layout> {
    return (this.#layouts ??= layoutsOf(connection))
  }

  /** Com o banco recém-copiado e antes de qualquer script: separa a numeração e devolve o que estava guardado. */
  open(): void {
    try {
      this.#database.with((connection) => {
        this.#number(connection)
        this.#restore(connection)
        this.#follow(connection)
      })
    } catch (error) {
      // O servidor sobe sem eles, e o que estava guardado fica à parte: a próxima guarda não passa por cima.
      if (this.#file !== undefined && existsSync(this.#file)) renameSync(this.#file, `${this.#file}.old`)
      this.#written = undefined
      this.#log(`^1não devolvi os personagens dos players de teste (${messageOf(error)}): o que estava guardado ficou em ${this.#file}.old`)
    }
  }

  #number(connection: DatabaseConnection): void {
    const roots = [...this.layouts(connection).values()].filter(({ root }) => root)
    for (const { name, columns } of roots) {
      const auto = quoted(columns.find((column) => column.auto)!.name)
      this.#copied.set(name.toLowerCase(), Number(rowsOf(connection, `SELECT MAX(${auto}) FROM ${quoted(name)}`).rows[0]?.[0] ?? 0))
    }
    roots.sort((a, b) => rank(a.name) - rank(b.name))
    this.#people = roots[0] !== undefined && PEOPLE.test(roots[0].name) ? roots[0] : undefined
    const starts: number[] = []
    for (const { name } of roots) {
      let start = Math.ceil((this.#copied.get(name.toLowerCase())! + 500) / 1000) * 1000
      while (starts.includes(start)) start += 100
      starts.push(start)
      try {
        connection.query(`ALTER TABLE ${quoted(name)} AUTO_INCREMENT = ${start + 1}`)
      } catch {
        // Uma coluna pequena demais para o número: a tabela segue com a numeração dela.
      }
    }
  }

  /** Os próximos personagens vêm logo depois dos que já existem, com os guardados de volta. */
  #follow(connection: DatabaseConnection): void {
    if (this.#people === undefined) return
    const start = this.#free(connection, this.#people)
    if (start !== undefined) connection.query(`ALTER TABLE ${quoted(this.#people.name)} AUTO_INCREMENT = ${start}`)
  }

  /** O primeiro número de personagem depois dos que existem, com lugar para todos os players e que nenhuma linha cita: um
   *  personagem apagado pode ter deixado coisas com o número dele. Undefined se não há um por perto. */
  #free(connection: DatabaseConnection, people: Layout): number | undefined {
    const auto = quoted(people.columns.find((column) => column.auto)!.name)
    const top = Number(rowsOf(connection, `SELECT MAX(${auto}) FROM ${quoted(people.name)}`).rows[0]?.[0] ?? 0)
    const end = top + REACH
    const cited = new Set<number>()
    for (const layout of this.layouts(connection).values()) {
      for (const column of layout.columns) {
        const how = this.#cites(layout, column)
        if (how === undefined || (layout.name === people.name && column.auto)) continue
        const name = quoted(column.name)
        const where = column.type === 'integer' ? `${name} > ${top} AND ${name} <= ${end}` : `${name} REGEXP '[0-9]'`
        for (const [value] of rowsOf(connection, `SELECT DISTINCT ${name} FROM ${quoted(layout.name)} WHERE ${where}`).rows) {
          for (const number of how === 'whole' ? [value!] : value!.split(/[^0-9A-Za-z]+/)) if (/^\d+$/.test(number)) cited.add(Number(number))
        }
      }
    }
    for (let start = top + 1, room = 0, number = start; number <= end; number++) {
      if (cited.has(number)) [start, room] = [number + 1, 0]
      else if (++room === ROOM) return start
    }
    return undefined
  }

  /** Se a coluna pode trazer o número de um personagem: sozinho, ou no meio de uma chave composta à mão. */
  #cites(layout: Layout, column: Column): 'whole' | 'part' | undefined {
    if (column.type === 'other') return undefined
    // O account_id de bank_charts é de bank_accounts, que numera sozinha e não é uma conta de player.
    if (column.type === 'integer') return PERSON.test(column.name) && !this.#citesOther(layout, column) ? 'whole' : undefined
    if (IDENTITY.test(column.name)) return undefined
    return column.indexed ? 'part' : PERSON.test(column.name) ? 'whole' : undefined
  }

  #citesOther(layout: Layout, column: Column): boolean {
    return [...(this.#layouts?.values() ?? [])].some(
      (other) => other !== layout && !other.root && other.columns.some(({ auto }) => auto) && citedAs(other.name, layout).test(column.name),
    )
  }

  /** Os personagens guardados cujo número a cidade já usa, ou que vêm da numeração longe de antes, ganham os próximos
   *  números livres, e tudo o que os cita vai junto. */
  #renumbered(connection: DatabaseConnection, tables: readonly Table[]): readonly Table[] {
    const people = this.#people
    const own = people && tables.find(({ name }) => name.toLowerCase() === people.name.toLowerCase())
    if (people === undefined || own === undefined) return tables
    const auto = people.columns.find((column) => column.auto)!.name
    const at = own.columns.findIndex((column) => column.toLowerCase() === auto.toLowerCase())
    const start = this.#free(connection, people)
    if (at === -1 || start === undefined) return tables
    const numbers = own.rows.map((row) => Number(row[at])).sort((a, b) => a - b)
    const top = this.#copied.get(people.name.toLowerCase())!
    if (numbers.every((number) => number > top && number <= top + REACH)) return tables
    const given = new Map(numbers.map((number, i) => [String(number), String(start + i)]))
    this.#later(0)
    const inside = (text: string) => text.replace(/(?<![0-9A-Za-z])\d+(?![0-9A-Za-z])/g, (number) => given.get(number) ?? number)
    const named = (text: string) =>
      text.replace(/("([^"\\]*)"\s*:\s*"?)(\d+)(?=["\s,}])/g, (all, head: string, key: string, number: string) => (PERSON.test(key) && !/account/i.test(key) && given.has(number) ? head + given.get(number)! : all))
    return tables.map((table) => {
      const layout = this.layouts(connection).get(table.name.toLowerCase())!
      const changes = table.columns.map((name, i): ((value: string) => string) => {
        if (table === own) return i === at ? (value) => given.get(value) ?? value : (value) => value
        const column = layout.columns.find((each) => each.name.toLowerCase() === name.toLowerCase())
        const how = column && this.#cites(layout, column)
        if (how === 'whole') return (value) => given.get(value) ?? value
        if (how === 'part') return inside
        return column?.type === 'text' ? named : (value) => value
      })
      return { ...table, rows: table.rows.map((row) => row.map((value, i) => (typeof value === 'string' ? changes[i]!(value) : value))) }
    })
  }

  #restore(connection: DatabaseConnection): void {
    const read = this.#read()
    if (read === undefined) return
    const layouts = this.layouts(connection)
    connection.query('SET FOREIGN_KEY_CHECKS = 0')
    let left = 0
    try {
      for (const { name, create } of read.tables) {
        if (layouts.has(name.toLowerCase())) continue
        connection.query(create)
        this.#layouts = undefined
      }
      const tables = this.#renumbered(connection, read.tables)
      const moved = this.#moved(connection, tables)
      for (const { name, columns, rows } of tables) {
        const layout = this.layouts(connection).get(name.toLowerCase())!
        const kept = columns.flatMap((column, i) => {
          const now = layout.columns.find((each) => each.name.toLowerCase() === column.toLowerCase())
          if (now === undefined) return []
          const parent = now.auto ? name : now.type === 'integer' ? [...moved.keys()].find((other) => other !== name && citedAs(other, layout).test(now.name)) : undefined
          return [{ i, name: now.name, numbers: parent === undefined ? undefined : moved.get(parent) }]
        })
        const before = count(connection, name)
        const values = rows.map((row) => kept.map(({ i, numbers }) => numbers?.get(String(row[i])) ?? row[i]!))
        insert(connection, name, kept.map((column) => column.name), values, 'INSERT IGNORE')
        left += rows.length - (count(connection, name) - before)
        this.#touched.add(name.toLowerCase())
      }
    } finally {
      connection.query('SET FOREIGN_KEY_CHECKS = 1')
    }
    if (left > 0) this.#log(`^3${left} linhas guardadas dos players de teste não voltaram: o banco copiado já tem outras no lugar delas`)
  }

  /** O banco de verdade cresceu, e tem agora um carro com o número do que um player de teste comprou: o dele muda de número. */
  #moved(connection: DatabaseConnection, tables: readonly Table[]): Map<string, Map<string, string>> {
    const moved = new Map<string, Map<string, string>>()
    for (const { name, columns, rows } of tables) {
      const layout = this.layouts(connection).get(name.toLowerCase())!
      const auto = layout.columns.find((column) => column.auto && column.type === 'integer')?.name
      const at = columns.findIndex((column) => column.toLowerCase() === auto?.toLowerCase())
      if (auto === undefined || at === -1 || rows.length === 0) continue
      const numbers = rows.map((row) => String(row[at]))
      const column = quoted(auto)
      const taken = rowsOf(connection, `SELECT ${column} FROM ${quoted(name)} WHERE ${column} IN (${marks(numbers)})`, numbers).rows.map(([number]) => number!)
      if (taken.length === 0) continue
      if (layout.root) throw new Error(`o banco copiado já usa em ${name} os números deles`)
      let top = Math.max(...numbers.map(Number), Number(rowsOf(connection, `SELECT MAX(${column}) FROM ${quoted(name)}`).rows[0]![0]))
      moved.set(name, new Map(taken.map((number) => [number, String(++top)])))
    }
    return moved
  }

  #read(): Saved | undefined {
    if (this.#file === undefined) return undefined
    let text
    try {
      text = readFileSync(this.#file, 'utf8')
    } catch {
      return undefined
    }
    this.#written = text
    const saved = JSON.parse(text, (_key, value: unknown) => {
      const bytes = (value as { base64?: unknown } | null)?.base64
      return typeof bytes === 'string' ? Uint8Array.from(Buffer.from(bytes, 'base64')) : value
    }) as Saved
    return saved.version === VERSION ? saved : undefined
  }

  #later(delay = PATIENCE): void {
    if (this.#file === undefined || this.#timer !== undefined) return
    // Num banco grande a procura custa: ela nunca ocupa mais que um centésimo do tempo.
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.save()
    }, Math.max(delay, this.#cost * 100))
    this.#timer.unref()
  }

  /** Guarda agora o que é dos players de teste. */
  save(): void {
    if (this.#file === undefined || !this.#database.ready) return
    clearTimeout(this.#timer)
    this.#timer = undefined
    const start = performance.now()
    try {
      const tables = this.#database.with((connection) => {
        // No meio da transação de um script, o que se lê ainda pode ser desfeito.
        if (connection.blocked()) return undefined
        return this.#tables(connection, this.belongings(connection, [...this.#players.keys()]))
      })
      if (tables === undefined) return this.#later()
      this.#cost = performance.now() - start
      const text = JSON.stringify({ version: VERSION, tables } satisfies Saved, (_key, value: unknown) =>
        value instanceof Uint8Array ? { base64: Buffer.from(value).toString('base64') } : value,
      )
      if (text === this.#written || (tables.length === 0 && this.#written === undefined)) return
      // Quem for fechado no meio da escrita não pode perder o que já estava guardado.
      writeFileSync(`${this.#file}.new`, text)
      renameSync(`${this.#file}.new`, this.#file)
      this.#written = text
    } catch (error) {
      this.#log(`^1não guardei os personagens dos players de teste: ${messageOf(error)}`)
    }
  }

  #tables(connection: DatabaseConnection, found: ReadonlyMap<string, { where: string; values: readonly unknown[] }>): Table[] {
    return [...found].map(([name, { where, values }]) => tableOf(connection, name, where, values)).filter(({ rows }) => rows.length > 0)
  }

  /** As linhas dos players, como a condição que as acha em cada tabela mexida. */
  belongings(connection: DatabaseConnection, players: readonly number[]): Map<string, { where: string; values: unknown[] }> {
    const layouts = this.layouts(connection)
    const touched = [...this.#touched].flatMap((name) => layouts.get(name) ?? [])
    const found = new Map<string, { where: string; values: unknown[] }>()
    const identities = (numbers: readonly number[]) => telling(numbers.flatMap((number) => this.#players.get(number) ?? []))
    const owned: Owned = { identities: identities(players.filter((number) => number !== 1)), ids: new Set(), others: new Map() }
    const first = players.includes(1) ? identities([1]) : []
    for (let step = 0, size = -1; step < STEPS; step++) {
      const known = owned.ids.size + [...owned.others.values()].reduce((sum, { size }) => sum + size, 0)
      if (known === size) break
      size = known
      for (const layout of touched) {
        const search = this.#search(layout, owned, first)
        if (search === undefined) continue
        found.set(layout.name, search)
        this.#learn(connection, layout, search, owned)
      }
    }
    return found
  }

  #search(layout: Layout, owned: Owned, first: readonly string[]): { where: string; values: unknown[] } | undefined {
    const conditions: string[] = []
    const values: unknown[] = []
    const add = (sql: string, ...given: unknown[]) => {
      conditions.push(sql)
      values.push(...given)
    }
    const ids = [...owned.ids]
    for (const column of layout.columns) {
      const person = PERSON.test(column.name)
      if (column.type === 'text' && IDENTITY.test(column.name)) {
        if (owned.identities.length > 0) {
          const { sql, values } = holding(column, owned.identities)
          add(sql, ...values)
        }
        // O que a pessoa da config já tinha veio na cópia, e volta com ela.
        const auto = layout.columns.find(({ auto }) => auto)
        if (first.length > 0 && layout.root && auto !== undefined) {
          const { sql, values } = holding(column, first)
          add(`(${quoted(auto.name)} > ${this.#copied.get(layout.name.toLowerCase()) ?? 0} AND ${sql})`, ...values)
        }
      }
      if (ids.length > 0 && person && column.type !== 'other' && !(column.type === 'integer' && this.#citesOther(layout, column))) {
        const given = column.type === 'integer' ? ids.filter((id) => /^\d+$/.test(id)) : ids
        if (given.length > 0) add(`${quoted(column.name)} IN (${marks(given)})`, ...given)
      }
      // Uma chave composta à mão: Chest:1001, vault_1001.
      if (ids.length > 0 && column.type === 'text' && column.indexed) add(`${quoted(column.name)} REGEXP ?`, `(^|[^0-9A-Za-z])(${ids.map(escaped).join('|')})([^0-9A-Za-z]|$)`)
      for (const [name, numbers] of owned.others) {
        if (name === layout.name || column.type !== 'integer' || column.auto || !citedAs(name, layout).test(column.name)) continue
        add(`${quoted(column.name)} IN (${marks([...numbers])})`, ...numbers)
      }
    }
    return conditions.length === 0 ? undefined : { where: conditions.join(' OR '), values }
  }

  /** O que as linhas achadas dizem que também é deles. */
  #learn(connection: DatabaseConnection, layout: Layout, { where, values }: { where: string; values: readonly unknown[] }, owned: Owned): void {
    const auto = layout.columns.find((column) => column.auto && column.type === 'integer')
    const texts = layout.columns.filter((column) => column.unique && column.type === 'text' && !IDENTITY.test(column.name))
    const telling = [...(auto === undefined ? [] : [auto]), ...texts]
    if (telling.length === 0) return
    const { rows } = rowsOf(connection, `SELECT ${telling.map(({ name }) => quoted(name)).join(', ')} FROM ${quoted(layout.name)} WHERE ${where}`, values)
    if (rows.length === 0) return
    const others = owned.others.get(layout.name) ?? new Set<string>()
    for (const row of rows) {
      row.forEach((value, i) => {
        if (value === null) return
        if (telling[i] !== auto) {
          if (value.length >= TELLING) owned.ids.add(value)
        } else if (layout.root) owned.ids.add(value)
        else others.add(value)
      })
    }
    if (others.size > 0) owned.others.set(layout.name, others)
  }

  /** Dá um personagem pronto ao player que ainda não tem nenhum. */
  equip(player: number): boolean {
    if (player === 1 || !this.#database.ready) return false
    try {
      const written = this.#database.with((connection) =>
        connection.blocked() ? [] : equip(connection, this.layouts(connection), player, this.#players.get(player) ?? [], this.#players.get(1) ?? []),
      )
      for (const table of written) this.#touched.add(table.toLowerCase())
      if (written.length > 0) this.#later(0)
      return written.length > 0
    } catch (error) {
      this.#log(`^3o player ${player} entra sem personagem: não copiei o do player 1 (${messageOf(error)})`)
      return false
    }
  }

  /** Apaga tudo o que é do player: na próxima entrada ele é uma conta nova. */
  forget(player: number): void {
    this.#database.with((connection) => {
      const found = this.#tables(connection, this.belongings(connection, [player]))
      const layouts = this.layouts(connection)
      connection.query('SET FOREIGN_KEY_CHECKS = 0')
      try {
        for (const { name, columns, rows } of found) {
          const { primary } = layouts.get(name.toLowerCase())!
          const keys = columns.flatMap((column, i) => (primary.length === 0 || primary.includes(column) ? [i] : []))
          const sql = `DELETE FROM ${quoted(name)} WHERE ${keys.map((i) => `${quoted(columns[i]!)} <=> ?`).join(' AND ')}`
          for (const row of rows) connection.execute(sql, keys.map((i) => row[i]))
        }
      } finally {
        connection.query('SET FOREIGN_KEY_CHECKS = 1')
      }
    })
    this.#later(0)
  }
}

const count = (connection: DatabaseConnection, table: string) => Number(rowsOf(connection, `SELECT COUNT(*) FROM ${quoted(table)}`).rows[0]![0])
/** A tabela dos personagens primeiro: as contas (users) podem estar noutra, e as duas não dividem uma numeração. */
const rank = (name: string) => [/char/i, /citizen/i, /player/i, /user/i].findIndex((each) => each.test(name)) >>> 0
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
