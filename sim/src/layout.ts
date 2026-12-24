/** O que importa das tabelas do banco para saber de quem é uma linha. */
import type { DatabaseConnection, StatementResult } from '../engine/src/core/db/client.ts'
import { quoted } from './database.ts'

/** Uma coluna com um identificador de player. */
export const IDENTITY = /license|steam|discord|fivem|identifier/i
/** Um texto menor que isto se repete por acaso. */
export const TELLING = 5

export interface Column {
  readonly name: string
  readonly type: 'integer' | 'text' | 'other'
  readonly auto: boolean
  readonly indexed: boolean
  /** Sozinha, não se repete. */
  readonly unique: boolean
}

export interface Layout {
  readonly name: string
  readonly columns: readonly Column[]
  readonly primary: readonly string[]
  /** Numera sozinha e traz um identificador: contas, personagens. */
  readonly root: boolean
}

export const rowsOf = (connection: DatabaseConnection, sql: string, values: readonly unknown[] = []) =>
  connection.statement(sql, values) as Extract<StatementResult, { rows: unknown }>

/** O identificador sem o tipo: é como muito servidor o guarda. */
export const bare = (identifier: string) => identifier.slice(identifier.indexOf(':') + 1)

/** O que identifica alguém: o IP é de todos. */
export const telling = (identifiers: readonly string[]) => identifiers.filter((identifier) => !identifier.startsWith('ip:') && bare(identifier).length >= TELLING)

/** As tabelas e o que importa das colunas delas. */
export function layoutsOf(connection: DatabaseConnection): Map<string, Layout> {
  const indexes = new Map<string, Map<string, { unique: boolean; columns: string[] }>>()
  for (const [table, name, repeats, column] of rowsOf(
    connection,
    'SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME FROM information_schema.STATISTICS ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX',
  ).rows as string[][]) {
    const own = indexes.get(table!) ?? new Map<string, { unique: boolean; columns: string[] }>()
    indexes.set(table!, own)
    const index = own.get(name!) ?? { unique: Number(repeats) === 0, columns: [] }
    own.set(name!, index)
    index.columns.push(column!)
  }
  const tables = new Map<string, Column[]>()
  for (const [table, name, type, extra] of rowsOf(connection, 'SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, EXTRA FROM information_schema.COLUMNS ORDER BY TABLE_NAME, ORDINAL_POSITION').rows as string[][]) {
    const own = [...(indexes.get(table!)?.values() ?? [])].filter(({ columns }) => columns.includes(name!))
    const columns = tables.get(table!) ?? []
    columns.push({
      name: name!,
      type: /int$/i.test(type!) ? 'integer' : /char|text|enum|json/i.test(type!) ? 'text' : 'other',
      auto: /auto_increment/i.test(extra ?? ''),
      indexed: own.length > 0,
      unique: own.some(({ unique, columns }) => unique && columns.length === 1),
    })
    tables.set(table!, columns)
  }
  return new Map(
    [...tables].map(([name, columns]) => [
      name.toLowerCase(),
      {
        name,
        columns,
        primary: indexes.get(name)?.get('PRIMARY')?.columns ?? [],
        root: columns.some(({ auto, type }) => auto && type === 'integer') && columns.some((column) => column.type === 'text' && IDENTITY.test(column.name)),
      },
    ]),
  )
}

export const marks = (values: readonly unknown[]) => values.map(() => '?').join(', ')

/** A condição de a coluna trazer um dos identificadores, com ou sem o tipo, ou com o prefixo que o ESX põe: char1:<licença>. */
export function holding({ name }: Column, identifiers: readonly string[]): { sql: string; values: string[] } {
  const known = telling(identifiers)
  const bares = [...new Set(known.map(bare))]
  return {
    sql: `(${quoted(name)} IN (${marks([...known, ...bares])}) OR ${bares.map(() => `${quoted(name)} LIKE ?`).join(' OR ')})`,
    values: [...known, ...bares, ...bares.map((each) => `%:${each}`)],
  }
}
