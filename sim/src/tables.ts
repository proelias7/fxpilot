/**
 * As tabelas que os scripts usam e o banco não tem, criadas só na memória: a definição vem dos .sql, de um
 * CREATE TABLE num script ou, sem nenhum, de um palpite pelas queries. A cópia do banco real não muda.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import type { CreateTable, Statement } from '../engine/src/core/db/ast.ts'
import type { DatabaseClient, DatabaseConnection } from '../engine/src/core/db/client.ts'
import { parseScript } from '../engine/src/core/db/parser.ts'
import { format } from '../engine/src/core/db/sqlstring.ts'
import { type Database, insert, put, quoted, readable, save } from './database.ts'
import { type Evidence, evidence, isQuery, learn, parse, render, type Shape, shape, tablesOf, uniqueKey } from './guess.ts'
import { sqlOf } from './sqltext.ts'

/** Uma query pode citar várias tabelas que faltam, e um palpite pode pedir mais de um ajuste. */
const RETRIES = 8
/** Erros de um palpite que não bate com o que o script faz. */
const MISFIT = new Set([1054, 1264, 1292, 1366, 1406])
/** Já existe, ou já não existe: o .sql repete o que o CREATE TABLE trouxe. */
const HARMLESS = new Set([1050, 1060, 1061, 1062, 1091])
/** Um script maior que isto é pacote minificado, não o que alguém escreveu. */
const MAX_SCRIPT = 1024 * 1024
const SKIPPED = new Set(['node_modules', '.git', 'stream'])
/** O .js de uma pasta de interface roda na NUI, não no banco: o pacote do oxmysql cita `users`. */
const INTERFACE = /(^|[\\/])(web|ui|nui|html)[\\/]/i
const DEFINES = /\b(CREATE\s+(?:OR\s+REPLACE\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+(?:`?\w+`?\.)?`?([\w$]+)/gi

export interface Resource {
  readonly name: string
  readonly path: string
}

interface Source {
  readonly resource: string
  /** Como aparece para quem lê: resource/arquivo. */
  readonly label: string
  readonly path: string
}

interface SqlFile extends Source {
  readonly text: string
  /** Tabelas que o arquivo cria, em minúsculas. */
  readonly creates: ReadonlySet<string>
}

interface Query extends Source {
  readonly sql: string
  readonly statement: Statement
  /** As tabelas que lê ou escreve, em minúsculas. */
  readonly tables: ReadonlyMap<string, string>
}

interface Folder {
  readonly sql: readonly SqlFile[]
  readonly queries: readonly Query[]
}

type Definition =
  | { readonly origin: 'sql'; readonly file: SqlFile; readonly files: readonly SqlFile[] }
  | { readonly origin: 'script'; readonly query: Query }

interface Entry {
  readonly name: string
  readonly origin: 'sql' | 'script' | 'guess' | 'agent'
  readonly source?: string
  /** O que se sabe de uma tabela de palpite, e como ela está. */
  guess?: { readonly evidence: Evidence; shape: Shape }
  failed?: boolean
  readonly problems: string[]
}

const errnoOf = (error: unknown) => (error as { errno?: number }).errno

/** A query com os valores escritos nela, como o banco a leria. */
function written(sql: string, values: unknown, bound: boolean): string {
  if (bound && Array.isArray(values)) {
    values = values.map((value: unknown) =>
      typeof value === 'object' && value !== null && !(value instanceof Date) && !(value instanceof Uint8Array) ? JSON.stringify(value) : value,
    )
  }
  return format(sql, values)
}

export class Tables {
  readonly #database: Database
  readonly #enabled: boolean
  readonly #dir: string
  readonly #resources: () => readonly Resource[]
  readonly #log: (text: string) => void
  readonly #folders = new Map<string, Folder>()
  /** Os .sql do resto de resources (pastas como [SQL]), lidos só se precisar. */
  #others: SqlFile[] | undefined
  readonly #entries = new Map<string, Entry>()
  /** O que uma transação aberta não deixou criar ou ajustar. */
  readonly #pending = new Map<string, string>()
  /** Passada a partida, um CREATE TABLE de script que não rodou vale como definição. */
  #running = false

  constructor(database: Database, enabled: boolean, dir: string, resources: () => readonly Resource[], log: (text: string) => void) {
    this.#database = database
    this.#enabled = enabled
    this.#dir = dir
    this.#resources = resources
    this.#log = log
  }

  /** O banco que o motor recebe: o mesmo, criando o que falta quando um script tropeça nisso. */
  wrap(client: DatabaseClient & { readonly seeded?: boolean }): DatabaseClient {
    if (!this.#enabled) return client
    const connection = (): DatabaseConnection => {
      const inner = client.connection()
      return {
        query: (sql, values) => this.#guard(sql, values, false, () => inner.query(sql, values)),
        execute: (sql, values) => this.#guard(sql, values, true, () => inner.execute(sql, values)),
        statement: (sql, values) => this.#guard(sql, values, true, () => inner.statement(sql, values)),
        blocked: (sql) => inner.blocked(sql),
        release: () => {
          inner.release()
          this.#flush()
        },
      }
    }
    return Object.assign({ version: client.version, connection, seed: client.seed.bind(client) }, { seeded: client.seeded === true })
  }

  get created(): string[] {
    return [...this.#entries.values()].filter(({ failed }) => !failed).map(({ name }) => name)
  }

  forget(folder?: string): void {
    if (folder === undefined) this.#folders.clear()
    else this.#folders.delete(folder)
    this.#others = undefined
  }

  /**
   * Cria o que os scripts citam, o banco não tem e algum .sql ou script define. Sem definição, só na primeira
   * consulta: o SQL de uma integração desligada não vira tabela falsa. `reloaded`: um palpite que agora tem
   * definição é refeito.
   */
  survey(reloaded = false): void {
    this.#running = true
    if (!this.#enabled || !this.#database.ready || this.#busy()) return
    for (const [key, entry] of this.#entries) {
      if (entry.failed) this.#entries.delete(key)
      else if (reloaded && entry.guess !== undefined && this.#exists(entry.name) && this.#definition(key) !== undefined) {
        if (this.#rows(entry.name) === 0) {
          this.#run(`DROP TABLE ${quoted(entry.name)}`)
          this.#entries.delete(key)
          this.#create(entry.name)
        } else this.#log(`^3a tabela \`${entry.name}\` agora tem definição, mas o palpite já tem linhas e fica. Para refazê-la: db_query "DROP TABLE ${entry.name}" e um restart.`)
      }
    }
    for (const [key, name] of this.#cited()) if (!this.#exists(name) && this.#definition(key) !== undefined) this.#create(name)
  }

  report(): unknown {
    const missing = [...this.#entries.values()]
      .filter(({ name, failed }) => failed || this.#exists(name))
      .map((entry) => this.#describeEntry(entry))
    const pending = this.#pendingGuesses()
    return {
      missing: [...missing, ...pending],
      next: !this.#enabled
        ? 'sim.create_tables está desligado: o emulador não cria as tabelas que faltam'
        : missing.length + pending.length === 0
          ? 'nenhuma tabela falta: tudo o que os scripts citam existe no banco'
          : `o banco real continua sem essas tabelas: para valer no servidor de verdade, rode o SQL lá com o ok do usuário. Ponha a definição num .sql da resource para o emulador usá-la sempre (o banco em memória é refeito a cada partida). Palpite errado: db_tables com define.${pending.length === 0 ? '' : " 'pending': citada por um script e sem definição, só é criada se ele a consultar."}`,
    }
  }

  /** As que os scripts citam e ninguém define: ainda não existem, e o `create` é o palpite de agora. */
  #pendingGuesses(): Record<string, unknown>[] {
    if (!this.#enabled || !this.#database.ready) return []
    return [...this.#cited()]
      .filter(([key, name]) => !this.#entries.get(key)?.failed && !this.#exists(name) && this.#definition(key) === undefined)
      .map(([, name]) => ({
        table: name,
        status: 'pending',
        origin: 'guess',
        guess: true,
        ...this.#usage(name, true),
        create: render(name, shape(this.#evidenceOf(name))),
      }))
  }

  describe(table: string): unknown {
    if (!this.#exists(table)) throw new Error(`a tabela '${table}' não existe no emulador`)
    const columns = (this.#run(`SHOW COLUMNS FROM ${quoted(table)}`) as Record<string, unknown>[]).map((column) => ({
      name: column['Field'],
      type: column['Type'],
      null: column['Null'] === 'YES',
      default: column['Default'],
      key: column['Key'],
    }))
    const entry = this.#entries.get(table.toLowerCase())
    return { table, columns, create: this.#createOf(table), rows: this.#rows(table), emulator: entry === undefined ? null : this.#describeEntry(entry) }
  }

  /** Troca a estrutura de uma tabela do emulador, guardando as linhas nas colunas que continuam. */
  define(sql: string): unknown {
    const statements = parseScript(sql).map((entry) => {
      if ('error' in entry) throw new Error(`SQL inválido: ${entry.error.message}`)
      return entry
    })
    const [first, ...rest] = statements
    if (first?.statement.kind !== 'createTable' || first.statement.temporary) throw new Error('define começa com um CREATE TABLE')
    const { name } = first.statement.table
    const key = name.toLowerCase()
    for (const { statement } of rest) {
      if ((statement.kind !== 'createIndex' && statement.kind !== 'insert') || statement.table.name.toLowerCase() !== key) {
        throw new Error(`depois do CREATE TABLE, define só aceita CREATE INDEX e INSERT em '${name}'`)
      }
    }
    if (this.#exists(name) && !this.#entries.has(key)) throw new Error(`'${name}' é uma tabela da cópia do banco real: mude-a com db_query`)
    if (this.#busy()) throw new Error('há uma transação aberta no banco: tente de novo')
    this.#swap(name, statements.map(({ text }) => text))
    this.#entries.set(key, { name, origin: 'agent', problems: [] })
    return this.describe(name)
  }

  /** Troca a tabela pela que `statements` criam, com as linhas nas colunas que continuam; se falhar, volta a antiga. */
  #swap(name: string, statements: readonly string[]): void {
    const old = this.#exists(name) ? this.#database.with((connection) => save(connection, name)) : undefined
    this.#database.with((connection) => {
      connection.query('SET FOREIGN_KEY_CHECKS = 0')
      try {
        connection.query(`DROP TABLE IF EXISTS ${quoted(name)}`)
        for (const sql of statements) connection.query(sql)
        if (old !== undefined && old.rows.length > 0) {
          const columns = (connection.query(`SHOW COLUMNS FROM ${quoted(name)}`) as { Field: string }[]).map(({ Field }) => Field.toLowerCase())
          const kept = old.columns.flatMap((column, i) => (columns.includes(column.toLowerCase()) ? [i] : []))
          insert(connection, name, kept.map((i) => old.columns[i]!), old.rows.map((row) => kept.map((i) => row[i]!)))
        }
      } catch (error) {
        connection.query(`DROP TABLE IF EXISTS ${quoted(name)}`)
        if (old !== undefined) put(connection, old)
        throw error
      } finally {
        connection.query('SET FOREIGN_KEY_CHECKS = 1')
      }
    })
  }

  #describeEntry(entry: Entry): Record<string, unknown> {
    const { name, origin, source, failed, problems } = entry
    return {
      table: name,
      status: failed ? 'failed' : 'created',
      origin,
      ...(source === undefined ? {} : { source }),
      guess: entry.guess !== undefined,
      ...this.#usage(name, entry.guess !== undefined),
      ...(failed ? {} : { rows: this.#rows(name), create: this.#createOf(name) }),
      ...(problems.length === 0 ? {} : { problems }),
    }
  }

  /** Quem usa a tabela e, de um palpite, as queries de onde ele sai. */
  #usage(name: string, withQueries: boolean): Record<string, unknown> {
    const key = name.toLowerCase()
    const queries = this.#queries().filter(({ tables }) => tables.has(key))
    const users = new Map(queries.map(({ resource, label, path }) => [path, { resource, file: label.slice(resource.length + 1), line: lineOf(path, name) }]))
    return { used_by: [...users.values()], ...(withQueries ? { queries: [...new Set(queries.map(({ sql }) => sql.trim()))].slice(0, 8) } : {}) }
  }

  /** O que as queries escritas nos scripts dizem da tabela. */
  #evidenceOf(name: string): Evidence {
    const key = name.toLowerCase()
    const found = evidence()
    const queries = this.#queries().filter(({ tables }) => tables.has(key))
    // As do INSERT primeiro: a ordem das colunas é a dele.
    queries.sort((a, b) => Number(b.statement.kind === 'insert') - Number(a.statement.kind === 'insert'))
    for (const query of queries) learn(query.statement, name, found, false, (other) => this.#columnsOf(other))
    return found
  }

  #guard<T>(sql: string, values: unknown, bound: boolean, run: () => T): T {
    this.#prepare(sql, values, bound)
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return run()
        } catch (error) {
          if (attempt === RETRIES || !this.#repair(error, sql, values, bound)) throw error
        }
      }
    } finally {
      this.#flush()
    }
  }

  /** Antes de escrever numa tabela de palpite: o tipo certo de uma coluna é o do primeiro valor de verdade. */
  #prepare(sql: string, values: unknown, bound: boolean): void {
    if (!/^\s*(insert|replace|update)\b/i.test(sql)) return
    const lower = sql.toLowerCase()
    if (![...this.#entries].some(([key, { guess }]) => guess !== undefined && lower.includes(key))) return
    if (this.#busy()) return
    const statement = parse(written(sql, values, bound))
    if (statement !== undefined) this.#adjust(statement)
  }

  /** Cria ou ajusta o que fez a query falhar; false se não há o que mudar. */
  #repair(error: unknown, sql: string, values: unknown, bound: boolean): boolean {
    const errno = errnoOf(error)
    const missing = errno === 1146 ? /Table '(?:[^'.]*\.)?([^']+)' doesn't exist/.exec((error as Error).message)?.[1] : undefined
    if (missing === undefined && !(MISFIT.has(errno!) && [...this.#entries.values()].some(({ guess }) => guess !== undefined))) return false
    const text = written(sql, values, bound)
    const statement = parse(text)
    // A mensagem traz o nome em minúsculas; a query, como o script escreve.
    const name = missing === undefined ? undefined : ((statement && tablesOf(statement).find((each) => each.toLowerCase() === missing)) ?? missing)
    if (this.#busy()) {
      // Criar ou alterar confirmaria a transação dos outros: fica para quando ela acabar.
      for (const each of name === undefined ? (statement ? tablesOf(statement) : []) : [name]) this.#pending.set(each, text)
      return false
    }
    if (name === undefined) return statement !== undefined && this.#adjust(statement)
    return !this.#exists(name) && this.#create(name, statement)
  }

  #flush(): void {
    if (this.#pending.size === 0 || this.#busy()) return
    const pending = [...this.#pending]
    this.#pending.clear()
    for (const [name, sql] of pending) {
      const statement = parse(sql)
      if (!this.#exists(name)) this.#create(name, statement)
      else if (statement !== undefined) this.#adjust(statement)
    }
  }

  /** Aprende com a query e altera as tabelas de palpite que ela cita. */
  #adjust(statement: Statement): boolean {
    let changed = false
    for (const table of tablesOf(statement)) {
      const guess = this.#entries.get(table.toLowerCase())?.guess
      if (guess === undefined) continue
      learn(statement, table, guess.evidence, true, (other) => this.#columnsOf(other))
      const next = shape(guess.evidence)
      const before = guess.shape
      const alter = (actions: string) => {
        try {
          this.#run(`ALTER TABLE ${quoted(table)} ${actions}`)
          changed = true
          return true
        } catch {
          return false
        }
      }
      // Um id novo numa tabela com linhas: o motor não as numera no ALTER, e refazer numera.
      if (!before.primary && next.primary) {
        try {
          this.#swap(table, [render(table, next)])
          guess.shape = next
          changed = true
        } catch {
          // Fica como estava, e a query dá o erro dela.
        }
        continue
      }
      const columns = new Map(before.columns)
      let { unique } = before
      for (const [name, definition] of next.columns) {
        if (columns.get(name) === definition) continue
        if (alter(`${columns.has(name) ? 'MODIFY' : 'ADD'} COLUMN ${definition}`)) columns.set(name, definition)
      }
      if (next.unique !== undefined && unique === undefined && alter(`ADD ${uniqueKey(next.unique)}`)) unique = next.unique
      guess.shape = { columns, primary: before.primary, unique }
    }
    return changed
  }

  /** `statement`: a query que falhou, com os valores, de onde o palpite também aprende. */
  #create(name: string, statement?: Statement, seen = new Set<string>()): boolean {
    const key = name.toLowerCase()
    const definition = this.#definition(key)
    // O script que cria a própria tabela faz isso na partida, às vezes depois de testar se ela existe.
    if (definition?.origin === 'script' && !this.#running && seen.size === 0) return false
    seen.add(key)
    const users = [...new Set(this.#queries().filter(({ tables }) => tables.has(key)).map(({ resource }) => resource))]
    const source = definition === undefined ? undefined : definition.origin === 'sql' ? definition.file.label : definition.query.label
    const entry: Entry = { name, origin: definition?.origin ?? 'guess', ...(source === undefined ? {} : { source }), problems: [] }
    const attempt = (sql: string) => {
      try {
        this.#run(sql)
      } catch (error) {
        if (!HARMLESS.has(errnoOf(error)!)) entry.problems.push(`${(error as Error).message} (${sql.slice(0, 80)})`)
      }
    }
    if (definition === undefined) {
      const found = this.#evidenceOf(name)
      if (statement !== undefined && isQuery(statement)) learn(statement, name, found, true, (other) => this.#columnsOf(other))
      const guessed = shape(found)
      entry.guess = { evidence: found, shape: guessed }
      attempt(render(name, guessed))
    } else if (definition.origin === 'script') {
      attempt(this.#withoutGuessedKeys(definition.query.sql, definition.query.statement as CreateTable, seen))
    } else {
      if (!this.#fromSql(key, definition, seen, attempt)) entry.problems.push(`${definition.file.label}: o motor não leu o CREATE TABLE`)
    }
    entry.failed = !this.#exists(name)
    this.#entries.set(key, entry)
    const who = users.length === 0 ? '' : ` (usada por ${users.join(', ')})`
    const from = entry.guess === undefined ? `a partir de ${source}` : 'por um palpite pelas queries: confira com db_tables'
    this.#log(
      entry.failed
        ? `^3a tabela \`${name}\`${who} não existe no banco real, e não consegui criá-la na memória: ${entry.problems[0] ?? 'sem erro'}`
        : `^3a tabela \`${name}\`${who} não existe no banco real: criada só na memória, ${from}. O banco real não foi alterado.`,
    )
    return !entry.failed
  }

  /** O CREATE TABLE do arquivo e, dos .sql da mesma pasta, só o que mexe nesta tabela sem apagar nem mudar linhas. */
  #fromSql(key: string, { file, files }: Extract<Definition, { origin: 'sql' }>, seen: Set<string>, attempt: (sql: string) => void): boolean {
    const statements = (each: SqlFile) => {
      try {
        return parseScript(readable(each.text)).flatMap((entry) => ('error' in entry ? [] : [entry]))
      } catch {
        return []
      }
    }
    const create = statements(file).find(({ statement }) => statement.kind === 'createTable' && statement.table.name.toLowerCase() === key)
    if (create === undefined) return false
    attempt(this.#withoutGuessedKeys(create.text, create.statement as CreateTable, seen))
    for (const each of files) {
      for (const { statement, text } of statements(each)) {
        const only =
          statement.kind === 'createIndex' ||
          statement.kind === 'insert' ||
          (statement.kind === 'alterTable' && !statement.actions.some(({ kind }) => kind === 'renameTable'))
        if (only && statement.table.name.toLowerCase() === key) attempt(text)
      }
    }
    return true
  }

  /** Cria antes as tabelas das FOREIGN KEY; a que só existiria como palpite perde a chave. */
  #withoutGuessedKeys(sql: string, create: CreateTable, seen: Set<string>): string {
    const referenced = [
      ...create.constraints.flatMap((constraint) => (constraint.kind === 'FOREIGN' ? [constraint.references.table.name] : [])),
      ...create.columns.flatMap(({ references }) => (references === undefined ? [] : [references.table.name])),
    ]
    for (const name of new Set(referenced)) {
      const key = name.toLowerCase()
      if (key === create.table.name.toLowerCase() || seen.has(key)) continue
      if (!this.#exists(name) && this.#definition(key) !== undefined) this.#create(name, undefined, seen)
      if (this.#exists(name) && this.#entries.get(key)?.guess === undefined) continue
      const target = String.raw`REFERENCES\s+(?:\`?\w+\`?\.)?\`?${name.replace(/\$/g, '\\$')}\`?\s*\([^)]*\)(?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION))*`
      sql = sql
        .replace(new RegExp(String.raw`,\s*(?:CONSTRAINT\s+(?:\`?\w+\`?\s+)?)?FOREIGN\s+KEY\s*(?:\`?\w+\`?\s*)?\([^)]*\)\s*${target}`, 'gi'), '')
        .replace(new RegExp(String.raw`\s*${target}`, 'gi'), '')
    }
    return sql
  }

  /** .sql de quem usa, .sql das outras iniciadas, CREATE TABLE num script, .sql no resto de resources. */
  #definition(key: string): Definition | undefined {
    const folders = this.#resources().map(({ name, path }) => this.#folder(name, path))
    const uses = (folder: Folder) => folder.queries.some(({ tables }) => tables.has(key))
    for (const folder of [...folders.filter(uses), ...folders.filter((folder) => !uses(folder))]) {
      const file = folder.sql.find(({ creates }) => creates.has(key))
      if (file !== undefined) return { origin: 'sql', file, files: folder.sql }
    }
    for (const folder of folders) {
      const query = folder.queries.find(({ statement }) => statement.kind === 'createTable' && statement.table.name.toLowerCase() === key)
      if (query !== undefined) return { origin: 'script', query }
    }
    this.#others ??= walk(join(this.#dir, 'resources'), (path) => path.endsWith('.sql')).flatMap((path) => sqlFile('resources', join(this.#dir, 'resources'), path))
    const file = this.#others.find(({ creates }) => creates.has(key))
    // Só o próprio arquivo: a pasta de um .sql solto pode juntar os de muitos scripts.
    return file === undefined ? undefined : { origin: 'sql', file, files: [file] }
  }

  /** As tabelas que as queries dos scripts citam: nome em minúsculas para como está escrito. */
  #cited(): Map<string, string> {
    return new Map(this.#queries().flatMap(({ tables }) => [...tables]))
  }

  #queries(): Query[] {
    return this.#resources().flatMap(({ name, path }) => this.#folder(name, path).queries)
  }

  #folder(resource: string, root: string): Folder {
    let folder = this.#folders.get(root)
    if (folder !== undefined) return folder
    const sql: SqlFile[] = []
    const queries: Query[] = []
    for (const path of walk(root, (each) => /\.(sql|lua|js)$/i.test(each))) {
      if (/\.sql$/i.test(path)) {
        sql.push(...sqlFile(resource, root, path))
        continue
      }
      if (/\.js$/i.test(path) && INTERFACE.test(relative(root, path))) continue
      let source: string
      try {
        if (statSync(path).size > MAX_SCRIPT) continue
        source = readFileSync(path, 'utf8')
      } catch {
        continue
      }
      const label = `${resource}/${relative(root, path).replaceAll('\\', '/')}`
      for (const text of sqlOf(source, /\.lua$/i.test(path) ? 'lua' : 'js')) {
        const statement = parse(text)
        if (statement === undefined) continue
        const tables = new Map(tablesOf(statement).map((table) => [table.toLowerCase(), table]))
        queries.push({ resource, label, path, sql: text, statement, tables })
      }
    }
    folder = { sql, queries }
    this.#folders.set(root, folder)
    return folder
  }

  #run(sql: string): unknown {
    return this.#database.with((connection) => connection.query(sql))
  }

  /** Há transação aberta em alguma conexão? A desta consulta é nova, então a de qualquer outra a bloqueia. */
  #busy(): boolean {
    return this.#database.with((connection) => connection.blocked())
  }

  #exists(table: string): boolean {
    try {
      this.#run(`SHOW COLUMNS FROM ${quoted(table)}`)
      return true
    } catch (error) {
      if (errnoOf(error) === 1146) return false
      throw error
    }
  }

  #columnsOf(table: string): string[] | undefined {
    if (!this.#exists(table)) return undefined
    return (this.#run(`SHOW COLUMNS FROM ${quoted(table)}`) as { Field: string }[]).map(({ Field }) => Field)
  }

  #rows(table: string): number {
    return Number((this.#run(`SELECT COUNT(*) AS n FROM ${quoted(table)}`) as { n: number }[])[0]!.n)
  }

  #createOf(table: string): string {
    return (this.#run(`SHOW CREATE TABLE ${quoted(table)}`) as Record<string, string>[])[0]!['Create Table']!
  }
}

/** Os arquivos da pasta que `wanted` aceita, em ordem de caminho. */
function walk(root: string, wanted: (path: string) => boolean): string[] {
  const found: string[] = []
  const visit = (directory: string, depth: number) => {
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (SKIPPED.has(entry.name)) continue
      const path = join(directory, entry.name)
      let isDirectory = entry.isDirectory()
      // Junções do Windows aparecem como link.
      if (entry.isSymbolicLink()) isDirectory = statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
      if (isDirectory) {
        if (depth < 16) visit(path, depth + 1)
      } else if (wanted(path)) found.push(path)
    }
  }
  visit(root, 0)
  return found.sort()
}

function sqlFile(resource: string, root: string, path: string): SqlFile[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  // Sem as linhas comentadas: um CREATE TABLE desligado não é definição.
  const creates = new Set([...text.replace(/^\s*(--|#).*$/gm, '').matchAll(DEFINES)].map((match) => match[2]!.toLowerCase()))
  return [{ resource, label: `${resource}/${relative(root, path).replaceAll('\\', '/')}`, path, text, creates }]
}

/** A primeira linha do arquivo que cita a tabela. */
function lineOf(path: string, table: string): number | undefined {
  try {
    const at = readFileSync(path, 'utf8').split('\n').findIndex((line) => line.toLowerCase().includes(table.toLowerCase()))
    return at === -1 ? undefined : at + 1
  } catch {
    return undefined
  }
}
