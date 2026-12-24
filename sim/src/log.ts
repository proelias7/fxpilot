const LIMIT = 5000

/** Linhas de um log com cursor, como os do fxpilot: `since` traz só o que veio depois. */
export class Log {
  readonly #lines: string[] = []
  /** Quantas linhas já passaram por aqui. */
  cursor = 0

  push(line: string): void {
    this.cursor++
    this.#lines.push(line)
    if (this.#lines.length > LIMIT * 1.2) this.#lines.splice(0, this.#lines.length - LIMIT)
  }

  since(cursor: number): { lines: string[]; cursor: number } {
    const fresh = Math.max(0, Math.min(this.#lines.length, this.cursor - cursor))
    return { lines: fresh === 0 ? [] : this.#lines.slice(-fresh), cursor: this.cursor }
  }
}
