/**
 * O que se lê da pasta de cada resource iniciada. A que sobe é lida uma vez, a que para sai da memória, e as outras não são
 * lidas de novo por causa delas.
 */
export class PerFolder<T> {
  readonly #read: (folder: string) => T
  readonly #kept = new Map<string, T>()

  constructor(read: (folder: string) => T) {
    this.#read = read
  }

  /** O de cada pasta, na ordem delas; o das que não estão aqui é esquecido. */
  of(folders: readonly string[]): T[] {
    const wanted = new Set(folders)
    for (const folder of this.#kept.keys()) if (!wanted.has(folder)) this.#kept.delete(folder)
    return [...wanted].map((folder) => {
      if (!this.#kept.has(folder)) this.#kept.set(folder, this.#read(folder))
      return this.#kept.get(folder)!
    })
  }

  /** Os arquivos de uma pasta, ou de todas, mudaram no disco: serão lidos de novo. */
  forget(folder?: string): void {
    if (folder === undefined) this.#kept.clear()
    else this.#kept.delete(folder)
  }
}

/** Junta vários mapas num só; do que está em mais de um vale o primeiro. */
export function merged<K, V>(maps: readonly ReadonlyMap<K, V>[]): Map<K, V> {
  const all = new Map<K, V>()
  for (const map of maps) for (const [key, value] of map) if (!all.has(key)) all.set(key, value)
  return all
}
