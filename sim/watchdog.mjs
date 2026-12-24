// O vigia do motor (o que derruba um loop sem Wait) usa o hook de contagem do Lua, e com ele ligado a VM para antes de
// cada instrução para ver se já é a hora: num servidor de 147 resources, metade do tempo dos scripts ia nisso. Aqui a
// contagem passa para os pontos em que a VM já relê o `trap` (saltos para trás, chamadas), por onde todo loop passa, e o
// hook só liga na instrução em que ela acaba. Muda duas funções do .wasm fixado em engine.json; noutro, o build para aqui.

/** De quantas em quantas passagens o JavaScript confere o relógio. */
const EVERY = 5000

/** Índices no módulo: luaV_execute, luaG_traceexec e, na tabela, o fr_hook. */
const [EXECUTE, TRACE, HOOK] = [123, 128, 1396]

/** Campos do lua_State. */
const [HOOK_AT, COUNTS_AT, MASK_AT] = [88, 104, 112]

const [GLOBAL_SECTION, CODE_SECTION] = [6, 10]
const [I32, MUTABLE, END] = [0x7f, 1, 0x0b]

function leb(value) {
  const bytes = []
  do {
    bytes.push((value & 0x7f) | (value > 0x7f ? 0x80 : 0))
    value >>>= 7
  } while (value > 0)
  return bytes
}

function signed(value) {
  const bytes = []
  for (;;) {
    const byte = value & 0x7f
    value >>= 7
    const last = (value === 0 && (byte & 0x40) === 0) || (value === -1 && (byte & 0x40) !== 0)
    bytes.push(last ? byte : byte | 0x80)
    if (last) return bytes
  }
}

/** Lê um LEB128 sem sinal em `at`: o valor e onde ele acaba. */
function number(bytes, at) {
  let value = 0
  for (let shift = 0; ; shift += 7) {
    const byte = bytes[at++]
    value += (byte & 0x7f) * 2 ** shift
    if (byte < 0x80) return [value, at]
  }
}

const get = (local) => [0x20, local]
const constant = (value) => [0x41, ...signed(value)]
const load = (offset) => [0x28, 2, ...leb(offset)]
const store = (offset) => [0x36, 2, ...leb(offset)]

/** Troca as `times` vezes que `from` aparece em `body`. */
function replace(body, from, to, times) {
  const out = []
  let found = 0
  for (let i = 0; i < body.length; ) {
    if (from.every((byte, k) => body[i + k] === byte)) {
      out.push(...to)
      i += from.length
      found++
    } else out.push(body[i++])
  }
  if (found !== times) throw new Error(`o vigia não se aplica a este cfxlua.wasm: ${found} lugares, e não ${times}`)
  return out
}

export function countAtJumps(wasm) {
  const out = [...wasm.subarray(0, 8)]
  let functions = 0
  let left
  for (let at = 8; at < wasm.length; ) {
    const id = wasm[at]
    const [size, start] = number(wasm, at + 1)
    at = start + size
    let content = wasm.subarray(start, at)
    if (id === 2) functions = imported(content)
    if (id === GLOBAL_SECTION) {
      const [count, from] = number(content, 0)
      left = leb(count)
      content = [...leb(count + 1), ...content.subarray(from), I32, MUTABLE, ...constant(EVERY), END]
    }
    if (id === CODE_SECTION) content = code(content, functions, left)
    out.push(id, ...leb(content.length))
    for (const byte of content) out.push(byte)
  }
  return Uint8Array.from(out)
}

function code(content, imports, left) {
  const spend = [0x23, ...left, ...constant(1), 0x6b, 0x24, ...left]
  /** O que está na pilha, ou 1 se a contagem acabou (ficou negativa). */
  const orSpent = [0x23, ...left, ...constant(31), 0x76, 0x72]
  const mask = (operation) => [...get(0), ...get(0), ...load(MASK_AT), ...operation, ...store(MASK_AT)]
  const edits = {
    [EXECUTE]: (body) => {
      // trap = ci->u.l.trap, e trap = L->hookmask ao entrar numa função.
      const [trap, entry] = [[...get(7), ...load(20)], [...get(0), ...load(MASK_AT), 0x21, 2]]
      const counted = replace(body, trap, [...spend, ...trap, ...orSpent], 53)
      return replace(counted, entry, [...spend, ...entry.slice(0, -2), ...orSpent, 0x21, 2], 1)
    },
    [TRACE]: (body) => {
      const [groups, first] = number(body, 0)
      if (groups !== 1) throw new Error('o vigia não se aplica a este cfxlua.wasm')
      const begin = number(body, first)[1] + 1
      return [
        ...body.slice(0, begin),
        ...[0x23, ...left, ...constant(0), 0x48, 0x04, 0x40],
        ...[...constant(EVERY), 0x24, ...left],
        ...[...get(0), ...constant(HOOK), ...store(HOOK_AT)],
        // basehookcount e hookcount: 1, para o hook ser já.
        ...[...get(0), ...constant(1), ...store(COUNTS_AT), ...get(0), ...constant(1), ...store(COUNTS_AT + 4)],
        ...mask([...constant(8), 0x72]),
        0x05,
        ...mask([...constant(~8), 0x71]),
        END,
        ...body.slice(begin),
      ]
    },
  }
  const [count, from] = number(content, 0)
  const out = leb(count)
  for (let at = from, i = imports; at < content.length; i++) {
    const [size, start] = number(content, at)
    at = start + size
    const body = edits[i]?.([...content.subarray(start, at)]) ?? content.subarray(start, at)
    for (const byte of leb(body.length)) out.push(byte)
    for (const byte of body) out.push(byte)
  }
  return out
}

/** Quantas funções o módulo importa: os índices das dele começam depois. */
function imported(content) {
  let [count, at] = number(content, 0)
  let functions = 0
  while (count-- > 0) {
    for (let name = 0; name < 2; name++) {
      const [length, start] = number(content, at)
      at = start + length
    }
    if (content[at++] !== 0) throw new Error('o cfxlua.wasm importa algo que não é função')
    at = number(content, at)[1]
    functions++
  }
  return functions
}
