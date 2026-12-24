/**
 * Os SQLs que um script traz escritos por inteiro, para saber que tabelas ele usa. O que é montado em pedaços
 * fica de fora (o nome da tabela pode estar cortado): essas são criadas quando a consulta falha.
 */

/** Só vale a pena ler token a token quem cita um comando. */
const MENTIONS = /\b(select|insert|replace|update|delete|create)\b/i
const STATEMENT = /^\s*\(?\s*(select|insert|replace|update|delete|with|create\s+table)\b/i
/** Texto entre aspas (que fica como está) ou um :nome ou @nome do oxmysql. */
const NAMED = /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`[^`]*`)|(?<![:@\w])[:@][A-Za-z_]\w*/g

export function sqlOf(source: string, language: 'lua' | 'js'): string[] {
  if (!MENTIONS.test(source)) return []
  return (language === 'lua' ? lua(source) : js(source))
    .filter((text) => STATEMENT.test(text))
    .map((text) => text.replace(NAMED, (_match, quoted: string | undefined) => quoted ?? '?'))
}

interface Token {
  readonly string: boolean
  readonly text: string
}

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r' }

/** Comentários, strings curtas e longas, `..` e o resto, palavra ou símbolo. */
const LUA = /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[\n?([\s\S]*?)\]\2\]|'((?:\\[\s\S]|[^'\\\n])*)'|"((?:\\[\s\S]|[^"\\\n])*)"|\.\.\.|\.\.|\w+|\S/g

function lua(source: string): string[] {
  const tokens: Token[] = []
  for (const match of source.matchAll(LUA)) {
    const [all, , , long, single, double] = match
    if (all.startsWith('--')) continue
    const short = single ?? double
    if (long !== undefined) tokens.push({ string: true, text: long })
    else if (short !== undefined) {
      const text = short.replace(/\\z\s*|\\([\s\S])/g, (_escape, char: string | undefined) => (char === undefined ? '' : (ESCAPES[char] ?? char)))
      tokens.push({ string: true, text })
    } else tokens.push({ string: false, text: all })
  }
  const is = (at: number, text: string) => tokens[at]?.string === false && tokens[at]!.text === text
  const found: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i]!.string) continue
    let broken = is(i - 1, '..')
    let text = tokens[i]!.text
    while (is(i + 1, '..')) {
      if (!tokens[i + 2]?.string) {
        broken = true
        break
      }
      i += 2
      text += tokens[i]!.text
    }
    let after = i + 1
    while (is(after, ')')) after++
    const formatted = (is(after, ':') && is(after + 1, 'format')) || /%[sd]/.test(text)
    if (!broken && !formatted) found.push(text)
  }
  return found
}

const JS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\[\s\S]|[^`\\])*)`/g

function js(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(JS)) {
    const text = match[1] ?? match[2] ?? match[3]
    if (text === undefined || (match[3] !== undefined && text.includes('${'))) continue
    const before = source.slice(Math.max(0, match.index - 40), match.index).trimEnd()
    const after = source.slice(match.index + match[0].length, match.index + match[0].length + 40).trimStart()
    if (before.endsWith('+') || after.startsWith('+')) continue
    found.push(text.replace(/\\([\s\S])/g, (_escape, char: string) => ESCAPES[char] ?? char))
  }
  return found
}
