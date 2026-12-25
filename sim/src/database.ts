import type { DatabaseClient, DatabaseConnection, StatementResult } from '../engine/src/core/db/client.ts'

const MAX_ROWS = 500

export type Value = string | Uint8Array | null

/** Uma tabela guardada: os valores são o texto do protocolo, que volta ao banco como estava, e não o que um script leria. */
export interface Table {
  readonly name: string
  readonly create: string
  readonly columns: readonly string[]
  readonly rows: readonly (readonly Value[])[]
}

export const quoted = (name: string) => `\`${name.replaceAll('`', '``')}\``

/**
 * O cabeçalho do mysqldump guarda e devolve variáveis da conexão que o motor não tem, uma vez por tabela.
 * Não mudam os dados, e cada erro custa: some com elas sem mexer na contagem de linhas. (Dentro dos
 * dados o mysqldump escreve quebra de linha como \\n, então um começo de linha é sempre um comando.)
 */
const SESSION = /^(\/\*M?!\d+ )?SET (@OLD_|@saved_cs_client|character_set_|CHARACTER_SET_|COLLATION_|collation_|NAMES|TIME_ZONE|NOTE_VERBOSITY|SQL_NOTES)(?!.*FOREIGN_KEY_CHECKS|.*UNIQUE_CHECKS|.*SQL_MODE).*;\r?$/gm

/** O texto de um dump como o motor o aceita. */
export const readable = (sql: string) => sql.replace(SESSION, '')

/** A tabela como está agora. */
export const save = (connection: DatabaseConnection, table: string): Table => tableOf(connection, table, '1', [])

/** As linhas da tabela que cumprem a condição. */
export function tableOf(connection: DatabaseConnection, table: string, where: string, values: readonly unknown[]): Table {
  const created = (connection.query(`SHOW CREATE TABLE ${quoted(table)}`) as Record<string, string>[])[0]!
  const { columns, rows } = connection.statement(`SELECT * FROM ${quoted(table)} WHERE ${where}`, values) as Extract<StatementResult, { rows: unknown }>
  const bytes = columns.map(({ binary }) => binary)
  return {
    name: table,
    create: created['Create Table']!,
    columns: columns.map((column) => column.name),
    rows: bytes.includes(true) ? rows.map((row) => row.map((value, i) => (bytes[i] && value !== null ? Uint8Array.from(value, (char) => char.charCodeAt(0)) : value))) : rows,
  }
}

/** Refaz a tabela como foi guardada. */
export function put(connection: DatabaseConnection, { name, create, columns, rows }: Table): void {
  connection.query(`DROP TABLE IF EXISTS ${quoted(name)}`)
  connection.query(create)
  insert(connection, name, columns, rows)
}

export function insert(connection: DatabaseConnection, table: string, columns: readonly string[], rows: Table['rows'], how = 'INSERT'): void {
  const sql = `${how} INTO ${quoted(table)} (${columns.map(quoted).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
  for (const row of rows) connection.execute(sql, row)
}

/** O banco em memória do simulador, para as tools de banco: consulta e snapshots instantâneos. */
export class Database {
  #client: DatabaseClient | undefined
  readonly #snapshots = new Map<string, readonly Table[]>()

  /** O motor abre o banco quando o primeiro script (ou a primeira consulta) o usa. */
  opened(client: DatabaseClient): void {
    this.#client = client
  }

  get ready(): boolean {
    return this.#client !== undefined
  }

  /** Numa conexão do banco cru: o que passa por aqui não cria as tabelas que faltam. */
  with<T>(run: (connection: DatabaseConnection) => T): T {
    if (this.#client === undefined) throw new Error('o banco do emulador ainda não abriu: nenhuma resource usa oxmysql')
    const connection = this.#client.connection()
    try {
      return run(connection)
    } finally {
      connection.release()
    }
  }

  /** Mesmo formato do `db_query` no banco real. */
  query(sql: string): unknown {
    return this.with((connection) => {
      const result = connection.query(sql)
      if (!Array.isArray(result)) return { affected: (result as { affectedRows?: number } | null)?.affectedRows ?? 0 }
      return { rows: result.slice(0, MAX_ROWS), total: result.length, truncated: result.length > MAX_ROWS }
    })
  }

  snapshot(name: string): unknown {
    const tables = this.with((connection) => {
      const names = (connection.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'") as Record<string, string>[]).map(
        (row) => Object.values(row)[0]!,
      )
      return names.map((table) => save(connection, table))
    })
    this.#snapshots.set(name, tables)
    return { ok: true, snapshot: name, tables: tables.length, rows: tables.reduce((sum, { rows }) => sum + rows.length, 0) }
  }

  restore(name: string): unknown {
    const tables = this.#snapshots.get(name)
    if (tables === undefined) throw new Error(`snapshot '${name}' não existe no emulador`)
    this.with((connection) => {
      connection.query('SET FOREIGN_KEY_CHECKS = 0')
      try {
        for (const table of tables) put(connection, table)
      } finally {
        connection.query('SET FOREIGN_KEY_CHECKS = 1')
      }
    })
    return { ok: true, restored: name }
  }

  snapshots(): unknown {
    return { snapshots: [...this.#snapshots.keys()].sort() }
  }

  /** Roda um dump (mysqldump) por cima do banco e devolve os comandos que não entraram. */
  load(path: string, sql: string): string[] {
    if (this.#client === undefined) throw new Error('banco fechado')
    return this.#client.seed([{ path, sql: readable(sql) }])
  }
}
