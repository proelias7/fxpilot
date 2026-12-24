/**
 * O personagem pronto de um player de teste: uma cópia do personagem mais completo da pessoa da config, com outro nome,
 * outros documentos e os identificadores do player. Só no banco em memória. Quem quer começar do zero cria outro na tela
 * do servidor, ou entra como conta nova.
 */
import type { DatabaseConnection } from '../engine/src/core/db/client.ts'
import { quoted, tableOf, type Value } from './database.ts'
import { bare, holding, IDENTITY, type Layout, telling } from './layout.ts'

/** A tabela dos personagens. */
const PEOPLE = /char|player|user|citizen/i
/** O que um personagem é: aparência, posição, inventário. O resto (casas, carros, cargos) continua só de quem foi copiado. */
const LOOKS = /data|skin|cloth|appearance|outfit|roupa|aparencia/i
const OWNER = /passport|user_?id|owner|char(acter)?_?id|citizen|player_?id|identifier/i
const FIRST = /^(name|first_?name|nome)$/i
const LAST = /^(name2|last_?name|surname|sobrenome)$/i
/** O que cada pessoa tem o seu, mesmo que o banco não cobre. */
const PERSONAL = /phone|telefone|celular|iban|cpf|serial|account_?(number|no)$/i
const DELETED = /^(is_?)?(deleted|excluido)$/i
/** Quantos personagens a conta pode ter: com um pronto, ainda tem de sobrar lugar para criar outro. */
const PLACES = /^(max_?)?(chars|characters|char_?slots|slots)$/i

type Row = Map<string, Value>

/** De quem se copia e para quem. */
interface Swap {
  readonly player: number
  readonly from: readonly string[]
  readonly to: readonly string[]
}

const identities = ({ columns }: Layout) => columns.filter(({ type, name }) => type === 'text' && IDENTITY.test(name))
const isPeople = (layout: Layout) => PEOPLE.test(layout.name) && identities(layout).length > 0
/** Uma linha por pessoa: a conta. Um banimento também seria assim, mas quem joga não tem um. */
const isAccount = (layout: Layout) => !isPeople(layout) && identities(layout).some(({ unique }) => unique)

function select(connection: DatabaseConnection, { name }: Layout, conditions: readonly { sql: string; values: readonly unknown[] }[]): Row[] {
  if (conditions.length === 0) return []
  const { columns, rows } = tableOf(connection, name, conditions.map(({ sql }) => sql).join(' OR '), conditions.flatMap(({ values }) => values))
  return rows.map((row) => new Map(columns.map((column, i) => [column, row[i]!])))
}

/** As linhas da tabela com um dos identificadores. */
const held = (connection: DatabaseConnection, layout: Layout, identifiers: readonly string[]) =>
  telling(identifiers).length === 0 ? [] : select(connection, layout, identities(layout).map((column) => holding(column, identifiers)))

/** Um texto da mesma forma, com outros números e letras, sempre os mesmos para o mesmo player. */
export function reshaped(text: string, player: number): string {
  let seed = player * 7919
  for (const char of text) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0
  const next = (from: string, size: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return String.fromCharCode(from.charCodeAt(0) + Math.floor((seed / 2 ** 32) * size))
  }
  return text.replace(/[0-9A-Za-z]/g, (char) => (/\d/.test(char) ? next('0', 10) : /[A-Z]/.test(char) ? next('A', 26) : next('a', 26)))
}

/** O identificador do outro, do mesmo tipo e escrito do mesmo jeito. */
function swapped(name: string, text: string, { from, to }: Swap): string {
  let changed = text
  for (const identifier of telling(from)) {
    const kind = identifier.slice(0, identifier.indexOf(':') + 1)
    const other = to.find((each) => each.startsWith(kind))
    if (kind !== '' && other !== undefined) changed = changed.replaceAll(bare(identifier), bare(other))
  }
  if (changed !== text || text === '') return changed
  // Um que a config não conhece, como outro Discord: o da cópia também não pode ser o mesmo.
  const kind = /license2|license|steam|discord|fivem/i.exec(name)?.[0].toLowerCase()
  const other = kind === undefined ? undefined : to.find((each) => each.startsWith(`${kind}:`))
  return other === undefined ? text : text.includes(':') ? other : bare(other)
}

/** O nome, o telefone e os documentos: os que o banco guarda em colunas e os que vão num JSON. */
function renamed(name: string, value: unknown, hasLast: boolean, player: number): unknown {
  if (FIRST.test(name) && typeof value === 'string') return hasLast ? 'Player' : `Player ${player}`
  if (LAST.test(name) && typeof value === 'string') return String(player)
  if (PERSONAL.test(name) && (typeof value === 'string' || typeof value === 'number')) return typeof value === 'number' ? Number(reshaped(String(value), player)) : reshaped(value, player)
  return value
}

function personOf(layout: Layout, row: Row, swap: Swap): Row {
  const hasLast = layout.columns.some(({ name }) => LAST.test(name))
  return new Map(
    [...row].map(([name, value]): [string, Value] => {
      const column = layout.columns.find((each) => each.name === name)!
      if (typeof value !== 'string') return [name, value]
      if (IDENTITY.test(name)) return [name, swapped(name, value, swap)]
      if (column.type === 'integer') return [name, PLACES.test(name) ? String(Math.max(2, Number(value))) : value]
      if (column.unique && !FIRST.test(name)) return [name, reshaped(value, swap.player)]
      if (/^\s*\{/.test(value)) {
        try {
          const given = JSON.parse(value) as Record<string, unknown>
          const last = Object.keys(given).some((key) => LAST.test(key))
          return [name, JSON.stringify(Object.fromEntries(Object.entries(given).map(([key, each]) => [key, renamed(key, each, last, swap.player)])))]
        } catch {
          return [name, value]
        }
      }
      return [name, renamed(name, value, hasLast, swap.player) as string]
    }),
  )
}

/** Grava a linha e devolve o número que ela ganhou. */
function add(connection: DatabaseConnection, layout: Layout, row: Row): string {
  const columns = layout.columns.filter(({ auto }) => !auto).map(({ name }) => name)
  const sql = `INSERT INTO ${quoted(layout.name)} (${columns.map(quoted).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
  return String((connection.statement(sql, columns.map((name) => row.get(name) ?? null)) as { insertId: number }).insertId)
}

/** Como as outras tabelas citam esta linha: o número dela e os textos que não se repetem. */
const ids = ({ columns }: Layout, row: Row) => columns.filter(({ auto, unique, type }) => auto || (unique && type === 'text')).flatMap(({ name, type }) => (typeof row.get(name) === 'string' ? [{ name, type, id: row.get(name) as string }] : []))

/** Se o player não tem personagem e há de quem copiar, dá um a ele. Devolve as tabelas em que escreveu. */
export function equip(connection: DatabaseConnection, layouts: ReadonlyMap<string, Layout>, player: number, to: readonly string[], from: readonly string[]): string[] {
  const all = [...layouts.values()]
  const people = all.filter(isPeople)
  if (people.some((layout) => held(connection, layout, to).length > 0)) return []
  const looks = all.filter((layout) => LOOKS.test(layout.name) && !isPeople(layout))
  const candidates = people.flatMap((layout) =>
    held(connection, layout, from)
      .filter((row) => ![...row].some(([name, value]) => DELETED.test(name) && Number(value) === 1))
      .map((row) => {
        const known = ids(layout, row)
        const mine = looks.map((layout) => {
          const conditions = layout.columns
            .filter(({ name, auto, type }) => OWNER.test(name) && !auto && type !== 'other')
            .flatMap(({ name, type }) => known.filter((each) => each.type === type).map(({ id }) => ({ sql: `${quoted(name)} = ?`, values: [id] })))
          return { layout, rows: select(connection, layout, conditions) }
        })
        const size = [row, ...mine.flatMap(({ rows }) => rows)].flatMap((each) => [...each.values()]).reduce((sum, value) => sum + (value?.length ?? 0), 0)
        return { layout, row, known, looks: mine, size }
      }),
  )
  if (candidates.length === 0) return []
  const best = candidates.reduce((best, each) => (each.size > best.size ? each : best))
  const swap = { player, from, to }
  const written = new Set<string>()
  connection.query('START TRANSACTION')
  try {
    for (const layout of all.filter(isAccount)) {
      if (held(connection, layout, to).length > 0) continue
      for (const row of held(connection, layout, from)) {
        add(connection, layout, personOf(layout, row, swap))
        written.add(layout.name)
      }
    }
    const row = personOf(best.layout, best.row, swap)
    const given = add(connection, best.layout, row)
    written.add(best.layout.name)
    const renumbered = new Map(best.known.map(({ name, id }) => [id, best.layout.columns.find((column) => column.name === name)!.auto ? given : (row.get(name) as string)]))
    for (const { layout, rows } of best.looks) {
      for (const look of rows) {
        const own = [...look].map(([name, value]) => [name, OWNER.test(name) && typeof value === 'string' ? (renumbered.get(value) ?? swapped(name, value, swap)) : value] as const)
        add(connection, layout, new Map(own))
        written.add(layout.name)
      }
    }
    connection.query('COMMIT')
  } catch (error) {
    connection.query('ROLLBACK')
    throw error
  }
  return [...written]
}
