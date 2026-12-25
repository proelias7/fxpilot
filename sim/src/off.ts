/**
 * As resources que quem testa parou na lista da janela: elas seguem paradas quando o emulador sobe de novo, até alguém as
 * iniciar. O server.cfg não muda.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'

export class Off {
  readonly #file: string
  #names: Set<string>

  constructor(file: string) {
    this.#file = file
    this.#names = new Set(read(file))
  }

  has(name: string): boolean {
    return this.#names.has(name)
  }

  get names(): string[] {
    return [...this.#names]
  }

  /** Troca a lista; guarda só se ela mudou. */
  set(names: Iterable<string>): void {
    const next = new Set(names)
    if (next.size === this.#names.size && [...next].every((name) => this.#names.has(name))) return
    // Quem for fechado no meio da escrita não pode perder o que já estava guardado.
    writeFileSync(`${this.#file}.new`, JSON.stringify([...next].sort()))
    renameSync(`${this.#file}.new`, this.#file)
    this.#names = next
  }
}

/** Um arquivo que não existe, ou estragado, não segura nada. */
function read(file: string): string[] {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return Array.isArray(saved) ? saved.filter((name) => typeof name === 'string') : []
  } catch {
    return []
  }
}
