/** A estrutura de uma tabela que ninguém definiu, suposta pelo que as queries fazem com ela. */
import type { Expression, QueryBody, Select, Statement, TableRef } from '../engine/src/core/db/ast.ts'
import { parseStatement } from '../engine/src/core/db/parser.ts'

/** Na ordem em que um tipo alarga o outro; DATETIME fica à parte. */
const WIDTH = ['TINYINT(1)', 'BIGINT', 'DOUBLE', 'VARCHAR(255)', 'LONGTEXT'] as const
type Type = (typeof WIDTH)[number] | 'DATETIME'

export interface Column {
  readonly name: string
  /** Visto num valor de verdade. */
  real?: Type
  /** Visto num literal do script. */
  literal?: Type
  inserted: boolean
  /** Entra em conta (c = c + x, SUM). */
  counted: boolean
}

export interface Evidence {
  readonly columns: Map<string, Column>
  /** A chave única que ON DUPLICATE KEY UPDATE ou REPLACE pressupõem. */
  unique?: readonly string[]
}

export const evidence = (): Evidence => ({ columns: new Map() })

export function parse(sql: string): Statement | undefined {
  try {
    return parseStatement(sql)
  } catch {
    return undefined
  }
}

/** Os comandos que leem ou mudam linhas, os únicos que dizem algo sobre a estrutura. */
export const isQuery = (statement: Statement) => ['select', 'insert', 'update', 'delete'].includes(statement.kind)

type Node = { readonly kind?: string } & Record<string, unknown>

/** Passa por todos os nós da árvore. */
function each(node: unknown, visit: (node: Node) => void): void {
  if (typeof node !== 'object' || node === null) return
  if (!Array.isArray(node)) visit(node as Node)
  for (const child of Object.values(node)) each(child, visit)
}

const SYSTEM = /^(information_schema|mysql|performance_schema)$/i

/** Nomes dados por WITH, que não são tabelas. */
function commonTables(statement: Statement): Set<string> {
  const names = new Set<string>()
  each(statement, (node) => {
    const clause = node['with'] as Select['with']
    for (const table of clause?.tables ?? []) names.add(table.name.toLowerCase())
  })
  return names
}

/** As tabelas que um comando lê ou escreve, como estão escritas, uma vez cada. */
export function tablesOf(statement: Statement): string[] {
  if (!isQuery(statement)) return []
  const skip = commonTables(statement)
  const found = new Map<string, string>()
  each(statement, (node) => {
    if (node.kind !== 'table' && node.kind !== 'insert') return
    const { schema, name } = node['table'] as { schema?: string; name: string }
    const key = name.toLowerCase()
    if (!SYSTEM.test(schema ?? '') && !skip.has(key) && key !== 'dual' && !found.has(key)) found.set(key, name)
  })
  return [...found.values()]
}

const DATE_CALLS = new Set(['NOW', 'CURDATE', 'SYSDATE', 'UTC_TIMESTAMP', 'DATE_ADD', 'DATE_SUB', 'ADDDATE', 'SUBDATE', 'FROM_UNIXTIME'])

function typeOf(expr: Expression): Type | undefined {
  switch (expr.kind) {
    case 'boolean':
      return 'TINYINT(1)'
    case 'number':
      return /[.e]/i.test(expr.text) ? 'DOUBLE' : 'BIGINT'
    case 'string':
      if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(expr.text)) return 'DATETIME'
      return expr.text.length > 255 || /^[[{]/.test(expr.text) ? 'LONGTEXT' : 'VARCHAR(255)'
    case 'unary':
      return typeOf(expr.operand)
    case 'call':
      return DATE_CALLS.has(expr.name) ? 'DATETIME' : expr.name === 'UNIX_TIMESTAMP' ? 'BIGINT' : undefined
    case 'binary':
      return expr.right.kind === 'interval' || expr.left.kind === 'interval' ? 'DATETIME' : undefined
    default:
      return undefined
  }
}

function widen(a: Type | undefined, b: Type): Type {
  if (a === undefined || a === b) return b
  if (a === 'DATETIME' || b === 'DATETIME') return a === 'LONGTEXT' || b === 'LONGTEXT' ? 'LONGTEXT' : 'VARCHAR(255)'
  return WIDTH[Math.max(WIDTH.indexOf(a), WIDTH.indexOf(b))]!
}

interface Scope {
  /** Apelido (ou nome) para a tabela; undefined para subconsultas e WITH. */
  readonly tables: Map<string, string | undefined>
  /** Apelidos do SELECT, que ORDER BY, GROUP BY e HAVING citam como se fossem colunas. */
  readonly aliases: ReadonlySet<string>
  readonly parent?: Scope
}

type Named = { readonly table?: string; readonly name: string }

/**
 * Junta em `found` o que o comando diz sobre `table`. `real`: os literais são os valores que o script
 * mandou. `columnsOf` diz as colunas das outras tabelas, para saber de quem é uma coluna sem qualificador.
 */
export function learn(
  statement: Statement,
  table: string,
  found: Evidence,
  real: boolean,
  columnsOf: (table: string) => readonly string[] | undefined,
): void {
  if (!isQuery(statement)) return
  const target = table.toLowerCase()
  const common = commonTables(statement)

  const column = (name: string): Column => {
    const key = name.toLowerCase()
    let entry = found.columns.get(key)
    if (entry === undefined) found.columns.set(key, (entry = { name, inserted: false, counted: false }))
    return entry
  }

  /** A coluna de `table` que este nome é, se for dela. */
  const resolve = ({ table: qualifier, name }: Named, scope: Scope): Column | undefined => {
    if (qualifier !== undefined) {
      for (let at: Scope | undefined = scope; at !== undefined; at = at.parent) {
        const alias = qualifier.toLowerCase()
        if (at.tables.has(alias)) return at.tables.get(alias)?.toLowerCase() === target ? column(name) : undefined
      }
      return undefined
    }
    let at = scope
    while (at.tables.size === 0 && at.parent !== undefined) at = at.parent
    const tables = [...at.tables.values()]
    if (!tables.some((each) => each?.toLowerCase() === target)) return undefined
    const elsewhere = tables.some(
      (each) => each !== undefined && each.toLowerCase() !== target && columnsOf(each)?.some((other) => other.toLowerCase() === name.toLowerCase()),
    )
    return elsewhere ? undefined : column(name)
  }

  const value = (entry: Column | undefined, expr: Expression | undefined): void => {
    const type = expr === undefined ? undefined : typeOf(expr)
    if (entry === undefined || type === undefined) return
    if (real) entry.real = widen(entry.real, type)
    else entry.literal = widen(entry.literal, type)
  }

  const compare = (left: Expression, right: Expression, scope: Scope): void => {
    if (left.kind === 'column') value(resolve(left, scope), right)
    if (right.kind === 'column') value(resolve(right, scope), left)
  }

  const visit = (node: unknown, scope: Scope, clause?: 'late'): void => {
    if (typeof node !== 'object' || node === null) return
    if (Array.isArray(node)) return node.forEach((child) => visit(child, scope, clause))
    const expr = node as Expression
    switch (expr.kind) {
      case 'column':
        if (clause !== 'late' || expr.table !== undefined || !scope.aliases.has(expr.name.toLowerCase())) resolve(expr, scope)
        return
      case 'binary':
        if (['=', '<=>', '!=', '<', '<=', '>', '>='].includes(expr.op)) compare(expr.left, expr.right, scope)
        break
      case 'in':
        for (const item of expr.list) compare(expr.operand, item, scope)
        break
      case 'between':
        compare(expr.operand, expr.low, scope)
        compare(expr.operand, expr.high, scope)
        break
      case 'like':
        compare(expr.operand, expr.pattern, scope)
        break
      case 'call': {
        const [first] = expr.args
        if (expr.name === 'SUM' && first?.kind === 'column') {
          const entry = resolve(first, scope)
          if (entry !== undefined) entry.counted = true
        }
        break
      }
    }
    if ((node as Node).kind === 'select') return query(node as Select, scope)
    for (const child of Object.values(node)) visit(child, scope, clause)
  }

  const refs = (list: readonly TableRef[], tables: Scope['tables'], scope?: Scope): void => {
    for (const ref of list) {
      if (ref.kind === 'join') refs([ref.left, ref.right], tables, scope)
      else if (ref.kind === 'derived') {
        tables.set(ref.alias.toLowerCase(), undefined)
        query(ref.select, scope)
      } else {
        const { name } = ref.table
        tables.set((ref.alias ?? name).toLowerCase(), common.has(name.toLowerCase()) ? undefined : name)
      }
    }
  }

  const joins = (list: readonly TableRef[], scope: Scope): void => {
    for (const ref of list) {
      if (ref.kind !== 'join') continue
      joins([ref.left, ref.right], scope)
      visit(ref.on, scope)
      for (const name of ref.using ?? []) resolve({ name }, scope)
    }
  }

  const body = (part: QueryBody, parent: Scope | undefined, order: Select['orderBy']): void => {
    if (part.kind === 'parens') return query(part.select, parent)
    if (part.kind !== 'core') {
      body(part.left, parent, undefined)
      return body(part.right, parent, undefined)
    }
    const aliases = new Set(part.items.flatMap((item) => (item.kind === 'expr' && item.alias !== undefined ? [item.alias.toLowerCase()] : [])))
    const scope: Scope = { tables: new Map(), aliases, ...(parent === undefined ? {} : { parent }) }
    refs(part.from, scope.tables, parent)
    visit(part.items, scope)
    joins(part.from, scope)
    visit(part.where, scope)
    visit([part.groupBy, part.having, order], scope, 'late')
  }

  function query(select: Select, parent?: Scope): void {
    for (const each of select.with?.tables ?? []) query(each.select, parent)
    body(select.body, parent, select.orderBy)
  }

  const assign = (name: Named, expr: Expression, scope: Scope): void => {
    const entry = resolve(name, scope)
    let self = false
    each(expr, (node) => {
      if (node.kind === 'column' && String(node['name']).toLowerCase() === name.name.toLowerCase()) self = true
    })
    if (entry !== undefined && self && expr.kind === 'binary' && (expr.op === '+' || expr.op === '-')) {
      entry.counted = true
      value(entry, expr.right)
    } else value(entry, expr)
    visit(expr, scope)
  }

  const none: ReadonlySet<string> = new Set()
  switch (statement.kind) {
    case 'select':
      return query(statement)
    case 'update':
    case 'delete': {
      const list = statement.kind === 'update' ? statement.tables : statement.from
      const scope: Scope = { tables: new Map(), aliases: none }
      refs(list, scope.tables)
      joins(list, scope)
      if (statement.kind === 'update') for (const { column, value } of statement.set) assign(column, value, scope)
      visit([statement.where, statement.orderBy], scope)
      return
    }
    case 'insert': {
      const { source, onDuplicate, replace } = statement
      if (statement.table.name.toLowerCase() !== target) {
        if (source.kind === 'select') query(source.select)
        return
      }
      const scope: Scope = { tables: new Map([[target, table]]), aliases: none }
      const names = source.kind === 'set' ? source.assignments.map(({ column }) => column.name) : (statement.columns ?? [])
      for (const name of names) column(name).inserted = true
      if (source.kind === 'values') for (const row of source.rows) row.forEach((expr, i) => names[i] !== undefined && value(column(names[i]), expr))
      else if (source.kind === 'set') for (const { column, value } of source.assignments) assign(column, value, scope)
      else query(source.select)
      if (onDuplicate !== undefined) {
        const updated = new Set(onDuplicate.map(({ column }) => column.name.toLowerCase()))
        const unique = names.filter((name) => !updated.has(name.toLowerCase()))
        if (unique.length > 0) found.unique = unique
        for (const { column, value } of onDuplicate) assign(column, value, scope)
      }
      if (replace && names.length > 0) found.unique = [names.find((name) => name.toLowerCase() === 'id') ?? names[0]!]
      return
    }
  }
}

export interface Shape {
  /** Nome em minúsculas para a definição da coluna. */
  readonly columns: ReadonlyMap<string, string>
  readonly primary: boolean
  readonly unique: readonly string[] | undefined
}

const BIGINT_NAMES = /^(id|.*_id|uid|amount|count|price|quantity|expire.*)$/i
const DATE_NAMES = /^(.*_at|data|date)$/i

const quote = (name: string) => `\`${name.replaceAll('`', '``')}\``

export function shape(found: Evidence): Shape {
  const columns = new Map<string, string>()
  const list = [...found.columns.values()]
  if (list.length === 0) list.push({ name: 'id', inserted: false, counted: false })
  const key = found.unique?.map((name) => name.toLowerCase()) ?? []
  // id na frente, como se escreveria à mão.
  list.sort((a, b) => Number(b.name.toLowerCase() === 'id') - Number(a.name.toLowerCase() === 'id'))
  for (const { name, real, literal, inserted, counted } of list) {
    const lower = name.toLowerCase()
    let type: string = real ?? literal ?? (BIGINT_NAMES.test(name) || counted ? 'BIGINT' : DATE_NAMES.test(name) && !inserted ? 'DATETIME' : 'VARCHAR(255)')
    const stamped = type === 'DATETIME' && real === undefined && literal === undefined
    if (type === 'LONGTEXT' && (lower === 'id' || key.includes(lower))) type = 'VARCHAR(255)'
    let rest = ' NULL'
    if (lower === 'id') rest = ' NOT NULL'
    else if (stamped) rest = ' DEFAULT CURRENT_TIMESTAMP'
    else if (counted && ['TINYINT(1)', 'BIGINT', 'DOUBLE'].includes(type)) rest = ' DEFAULT 0'
    if (lower === 'id' && !inserted) columns.set(lower, `${quote(name)} BIGINT NOT NULL AUTO_INCREMENT`)
    else columns.set(lower, `${quote(name)} ${type}${rest}`)
  }
  const primary = columns.has('id')
  const unique = found.unique !== undefined && !(primary && key.join() === 'id') && key.every((name) => columns.has(name)) ? found.unique : undefined
  return { columns, primary, unique }
}

export const uniqueKey = (names: readonly string[]) => `UNIQUE KEY (${names.map(quote).join(', ')})`

/** O CREATE TABLE legível, uma coluna por linha. */
export function render(name: string, { columns, primary, unique }: Shape): string {
  const lines = [...columns.values()]
  if (primary) lines.push('PRIMARY KEY (`id`)')
  if (unique !== undefined) lines.push(uniqueKey(unique))
  return `CREATE TABLE ${quote(name)} (\n  ${lines.join(',\n  ')}\n)`
}
