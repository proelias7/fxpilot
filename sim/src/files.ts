import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { type FileEntry, type FileSource, MemoryFileSystem } from '../engine/src/core/engine/index.ts'

/**
 * As pastas do servidor no disco, só para leitura: o que os scripts escrevem fica na memória do
 * simulador. Lembra a data do que leu, para reler só o que mudou antes de um restart.
 */
export class ServerFiles implements FileSource {
  readonly #root: string
  /** Pastas que não existem para o simulador, em minúsculas (a bridge instalada para o jogo real). */
  readonly #hidden: ReadonlySet<string>
  /** Data e tamanho de cada arquivo lido, e os nomes de cada pasta listada. */
  readonly #read = new Map<string, string>()
  readonly #listed = new Map<string, string>()

  constructor(root: string, hidden: readonly string[]) {
    this.#root = root
    this.#hidden = new Set(hidden.map((name) => name.toLowerCase()))
  }

  list(path: string): readonly FileEntry[] {
    const entries = this.#entries(path)
    this.#listed.set(path, entries.map(({ name }) => name).join('\n'))
    return entries
  }

  read(path: string): Uint8Array {
    this.#read.set(path, this.#stamp(path))
    return readFileSync(join(this.#root, path))
  }

  /** Caminhos dentro de `directory` que mudaram, surgiram ou sumiram desde a última leitura. */
  changed(directory: string): string[] {
    const inside = (path: string) => directory === '' || path === directory || path.startsWith(`${directory}/`)
    const changed: string[] = []
    for (const [path, stamp] of this.#read) {
      if (!inside(path) || this.#stamp(path) === stamp) continue
      this.#read.delete(path)
      changed.push(path)
    }
    for (const [path, names] of this.#listed) {
      if (!inside(path)) continue
      const now = this.#entries(path).map(({ name }) => name)
      if (now.join('\n') === names) continue
      this.#listed.set(path, now.join('\n'))
      const before = names.split('\n')
      const at = (name: string) => (path === '' ? name : `${path}/${name}`)
      changed.push(...now.filter((name) => !before.includes(name)).map(at))
      changed.push(...before.filter((name) => name !== '' && !now.includes(name)).map(at))
    }
    return changed
  }

  #entries(path: string): FileEntry[] {
    let found
    try {
      found = readdirSync(join(this.#root, path), { withFileTypes: true })
    } catch {
      return []
    }
    const entries: FileEntry[] = []
    for (const entry of found) {
      if (this.#hidden.has(entry.name.toLowerCase()) || entry.name === '.git' || entry.name === 'node_modules') continue
      let directory = entry.isDirectory()
      if (entry.isSymbolicLink()) {
        // Junções do Windows aparecem como link.
        try {
          directory = statSync(join(this.#root, path, entry.name)).isDirectory()
        } catch {
          continue
        }
      }
      entries.push({ name: entry.name, directory })
    }
    return entries
  }

  #stamp(path: string): string {
    try {
      const { mtimeMs, size } = statSync(join(this.#root, path))
      return `${mtimeMs}:${size}`
    } catch {
      return ''
    }
  }
}

/** `path` com as maiúsculas que os arquivos têm, ou undefined se não existe nem assim. */
function spelled(files: MemoryFileSystem, path: string): string | undefined {
  let at = ''
  for (const part of path.split('/')) {
    const entries = list.call(files, at)
    const found = entries?.find(({ name }) => name === part) ?? entries?.find(({ name }) => name.toLowerCase() === part.toLowerCase())
    if (found === undefined) return undefined
    at = at === '' ? found.name : `${at}/${found.name}`
  }
  return at
}

const { list, read, size, readAt } = MemoryFileSystem.prototype

/**
 * No Windows, e nos pacotes que o client recebe, `lib/utils.lua` acha `lib/Utils.lua`. O motor segue o Linux:
 * só quando ele não acha, procura sem diferenciar maiúsculas.
 */
export function ignoreCase(): void {
  const either = <A extends unknown[], R>(run: (path: string, ...args: A) => R | undefined) =>
    function (this: MemoryFileSystem, path: string, ...args: A): R | undefined {
      const exact = run.call(this, path, ...args)
      if (exact !== undefined || path === '' || path.startsWith('/')) return exact
      const other = spelled(this, path)
      return other === undefined || other === path ? undefined : run.call(this, other, ...args)
    }
  Object.assign(MemoryFileSystem.prototype, { list: either(list), read: either(read), size: either(size), readAt: either(readAt) })
}
