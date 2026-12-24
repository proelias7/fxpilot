// node --test sim/test/wording.test.ts   (depois de node sim/build.mjs)
// Nos logs, o fxpilot não fala no motor nem se chama de simulador ou emulador. O crédito do motor vai na licença.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const BANNED = /fiverunner|simulad|simulator|emulad|emulator|emulated/i
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

interface Source {
  /** O código com o texto das strings e os comentários em branco: os parênteses que sobram são os do código. */
  readonly code: string
  /** O texto das strings e dos templates, sem os `${...}`. */
  readonly literals: { at: number; text: string }[]
}

function scan(source: string): Source {
  const code = source.split('')
  const literals: Source['literals'] = []
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (code[i] !== '\n') code[i] = ' '
  }
  /** Do começo de um trecho de texto até `end`, ou até o `${` de um template; devolve onde parou. */
  const text = (from: number, end: string): number => {
    let i = from
    while (i < source.length && source[i] !== end && !(end === '`' && source.startsWith('${', i))) i += source[i] === '\\' ? 2 : 1
    literals.push({ at: from, text: source.slice(from, i) })
    blank(from, i)
    return i
  }
  /** Código até a chave que fecha o `${` em que está. */
  const walk = (from: number): number => {
    let depth = 0
    let i = from
    while (i < source.length) {
      const char = source[i]!
      if (source.startsWith('//', i) || source.startsWith('/*', i)) {
        const found = source[i + 1] === '/' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2) + 2
        const end = found < i ? source.length : found
        blank(i, end)
        i = end
        continue
      }
      // Uma expressão regular, que pode ter aspas: só onde uma divisão não caberia.
      if (char === '/' && /(^|[(,=:[!&|?{};>]|\breturn)\s*$/.test(source.slice(Math.max(0, i - 20), i))) {
        const regex = /^\/(\\.|\[(\\.|[^\]\\])*\]|[^/\\[\n])+\//.exec(source.slice(i))
        if (regex) {
          blank(i + 1, i + regex[0].length - 1)
          i += regex[0].length
          continue
        }
      }
      if (char === "'" || char === '"') i = text(i + 1, char)
      else if (char === '`') {
        i = text(i + 1, '`')
        while (source[i] === '$') i = text(walk(i + 2) + 1, '`')
      } else if (char === '{') depth++
      else if (char === '}' && depth-- === 0) return i
      i++
    }
    return i
  }
  walk(0)
  return { code: code.join(''), literals }
}

/** As chamadas que escrevem num log, e a falha que vira linha dele. */
const SINKS = /(\bserverLog\??\.push|\bnotes\.push|\blog\??\.push|\.diagnose|#log|\bwarn)\(|\bthis\.crash = /g

test('o pacote não cita o motor', () => {
  const bundle = read('../dist/fxpilot-sim.js')
    // O sal de 20 bytes da autenticação (node.js) e o namespace de importação que o wasm exige (runtime.ts).
    .replaceAll('fiverunnerfiverunner', '')
    .replace(/\bfiverunner:\{/g, '')
  assert.deepEqual(bundle.match(/.{0,60}fiverunner.{0,60}/gi), null)
  assert.deepEqual(bundle.match(/.{0,60}the emulator.{0,60}/gi), null)
})

test('nada que o fxpilot escreve nos logs o chama de simulador ou emulador', () => {
  const root = new URL('../src/', import.meta.url)
  const found: string[] = []
  let sinks = 0
  for (const name of readdirSync(fileURLToPath(root), { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.ts')) continue
    const { code, literals } = scan(read(`../src/${name.replaceAll('\\', '/')}`))
    for (const match of code.matchAll(SINKS)) {
      sinks++
      let end = match.index + match[0].length
      if (match[0].endsWith('(')) {
        for (let depth = 1; depth > 0 && end < code.length; end++) depth += code[end] === '(' ? 1 : code[end] === ')' ? -1 : 0
      } else end = code.indexOf('\n', end)
      for (const literal of literals) {
        if (literal.at > match.index && literal.at < end && BANNED.test(literal.text)) found.push(`${name}: ${literal.text}`)
      }
    }
  }
  assert.ok(sinks > 10, `só ${sinks} chamadas achadas`)
  assert.deepEqual(found, [])
})

test('o painel de logs não se chama de simulador nem de emulador', () => {
  const { literals } = scan(read('../../ui/src/LogPane.tsx'))
  assert.ok(literals.some(({ text }) => text === 'No lines match the filter.'))
  assert.deepEqual(literals.map(({ text }) => text).filter((text) => BANNED.test(text)), [])
})
