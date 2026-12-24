import type { ProcessOutput } from '../engine/src/core/engine/index.ts'

const LIMIT = 5000

/** O que o jogo repete para cada resource ao subir: num servidor de 144, eram quase todas as linhas do console. */
const GROUPED = [
  {
    pattern: /^Creating script environments for /,
    key: () => 'environments',
    many: (_text: string, count: number) => `Creating script environments for ${count} resources`,
  },
  {
    // O arquivo que o fxmanifest pede não existe; o FiveM reclama igual.
    pattern: /^Failed to load script /,
    key: (text: string) => text,
    many: (text: string, count: number) => `${text.replace(/ \(\d+ resources\)$/, '')} (${count} resources)`,
  },
]

/** Uma linha do console: quem escreveu (`script:vrp`) e o texto, ainda com os códigos de cor do FiveM. */
export interface Entry {
  readonly channel: string
  readonly text: string
}

/** Linhas de um log com cursor, como os do fxpilot: `since` traz só o que veio depois. */
export class Log {
  readonly #lines: (Entry & { time: string })[] = []
  /** Quantas linhas já passaram por aqui. */
  cursor = 0

  /** Linhas iguais de resources diferentes, à espera de virar uma só. */
  readonly #groups = new Map<string, { entry: Entry; count: number }>()
  #timer: NodeJS.Timeout | undefined

  push(entry: Entry): void {
    const repeated = GROUPED.find(({ pattern }) => pattern.test(entry.text))
    if (repeated === undefined) return this.#add(entry)
    const key = repeated.key(entry.text)
    const group = this.#groups.get(key)
    if (group === undefined) this.#groups.set(key, { entry, count: 1 })
    else {
      group.count++
      group.entry = { ...entry, text: repeated.many(entry.text, group.count) }
    }
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.flush(), 400)
    this.#timer.unref()
  }

  /** Escreve já o que está sendo agrupado. */
  flush(): void {
    clearTimeout(this.#timer)
    for (const { entry } of this.#groups.values()) this.#add(entry)
    this.#groups.clear()
  }

  #add(entry: Entry): void {
    this.cursor++
    this.#lines.push({ ...entry, time: new Date().toTimeString().slice(0, 8) })
    if (this.#lines.length > LIMIT * 1.2) this.#lines.splice(0, this.#lines.length - LIMIT)
  }

  /** `colored`: com a hora e o prefixo como o console do FXServer os escreve. */
  since(cursor: number, colored = false): { lines: string[]; cursor: number } {
    const fresh = Math.max(0, Math.min(this.#lines.length, this.cursor - cursor))
    const lines = fresh === 0 ? [] : this.#lines.slice(-fresh)
    return {
      lines: lines.map(({ time, channel, text }) =>
        colored ? `${time} \x1b[38;5;${colorOf(channel)}m[${channel.padStart(20)}]\x1b[0m ${text}` : `[${channel}] ${text}`,
      ),
      cursor: this.cursor,
    }
  }
}

/** Cores do terminal que se leem no fundo escuro e não se confundem com o vermelho e o amarelo dos avisos. */
const CHANNEL_COLORS = [39, 43, 49, 75, 78, 80, 84, 105, 111, 114, 117, 121, 141, 147, 150, 159, 177, 183, 213, 219]

/** A cor de um canal: sempre a mesma, tirada do nome. */
function colorOf(channel: string): number {
  let hash = 0
  for (const char of channel) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  return CHANNEL_COLORS[hash % CHANNEL_COLORS.length]!
}

/** Um print de várias linhas numa cor só: ela é repetida em cada linha, porque cada uma vira uma entrada do log. */
export function carryColors(output: ProcessOutput): ProcessOutput {
  const current = new Map<string, string>()
  return {
    write(channel, text) {
      let color = current.get(channel) ?? ''
      const carried = text.replace(/\^\d|\n(?!$)/g, (code) => {
        if (code === '\n') return `\n${color}`
        color = code === '^7' || code === '^0' ? '' : code
        return code
      })
      // O print que esquece de fechar a cor não pinta o próximo.
      current.set(channel, text.endsWith('\n') ? '' : color)
      output.write(channel, carried)
    },
    warn: (resource, message) => output.warn(resource, message),
    diagnose: (resource, message) => output.diagnose(resource, message),
  }
}
