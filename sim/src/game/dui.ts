import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import { contextSetterOf, setterOf } from '../natives.ts'

/** Uma página que um script usa como textura. */
interface Page {
  readonly id: number
  readonly resource: string
  url: string
  readonly width: number
  readonly height: number
}

/** O que a tela do player faz com as páginas (sim/src/page/duis.js). */
export type DuiEvent =
  | ({ readonly do: 'open' } & Page)
  | { readonly do: 'go'; readonly id: number; readonly url: string }
  | { readonly do: 'message'; readonly id: number; readonly json: string }
  | { readonly do: 'close'; readonly id: number }
  /** Um gesto do mouse, nos pontos da página. */
  | { readonly do: 'mouse'; readonly id: number; readonly type: 'move' | 'down' | 'up' | 'wheel'; readonly button?: string; readonly x: number; readonly y: number }

/** O lado maior de uma página, em pontos. */
const LARGEST = 4096
const side = (value: number) => Math.max(1, Math.min(LARGEST, Math.round(value)))

/**
 * As páginas de CreateDui. Quem as abre é a tela do player, que as mostra onde a textura delas é desenhada. No jogo a
 * página continua aberta sem ninguém a desenhar, e aqui também: ela pode ter som, ou avisar o script de que está pronta.
 */
export class Duis {
  onEvent = (_event: DuiEvent) => {}
  readonly #pages = new Map<number, Page & { x: number; y: number }>()
  readonly #watched = new WeakSet<object>()
  #last = 0

  constructor(client: ResourceManager) {
    const set = setterOf(client)
    contextSetterOf(client)('CreateDui', 'int', 'char* url, int width, int height', ({ resource }, url: string | null, width: number, height: number) => {
      if (!this.#watched.has(resource)) {
        this.#watched.add(resource)
        resource.onStop.connect(() => {
          for (const page of this.#pages.values()) if (page.resource === resource.name) this.#close(page.id)
        })
      }
      const page = { id: ++this.#last, resource: resource.name, url: url ?? 'about:blank', width: side(width), height: side(height), x: 0, y: 0 }
      this.#pages.set(page.id, page)
      this.onEvent({ do: 'open', ...page })
      return page.id
    })
    set('GetDuiHandle', 'char*', 'int dui', (id: number) => (this.#pages.has(id) ? `dui_${id}` : ''))
    set('IsDuiAvailable', 'BOOL', 'int dui', (id: number) => this.#pages.has(id))
    set('DestroyDui', 'void', 'int dui', (id: number) => this.#close(id))
    set('SetDuiUrl', 'void', 'int dui, char* url', (id: number, url: string | null) => {
      const page = this.#pages.get(id)
      if (page !== undefined) this.onEvent({ do: 'go', id, url: (page.url = url ?? 'about:blank') })
    })
    set('SendDuiMessage', 'void', 'int dui, char* json', (id: number, json: string | null) => {
      if (this.#pages.has(id) && json !== null) this.onEvent({ do: 'message', id, json })
    })
    set('SendDuiMouseMove', 'void', 'int dui, int x, int y', (id: number, x: number, y: number) => {
      const page = this.#pages.get(id)
      if (page === undefined) return
      Object.assign(page, { x, y })
      this.onEvent({ do: 'mouse', id, type: 'move', x, y })
    })
    // Apertam onde o mouse está.
    for (const [name, type] of [['SendDuiMouseDown', 'down'], ['SendDuiMouseUp', 'up']] as const) {
      set(name, 'void', 'int dui, char* button', (id: number, button: string | null) => {
        const page = this.#pages.get(id)
        if (page !== undefined) this.onEvent({ do: 'mouse', id, type, button: button ?? 'left', x: page.x, y: page.y })
      })
    }
    set('SendDuiMouseWheel', 'void', 'int dui, int y, int x', (id: number, y: number, x: number) => {
      if (this.#pages.has(id)) this.onEvent({ do: 'mouse', id, type: 'wheel', x, y })
    })
  }

  /** As que estão abertas, para uma tela que abre depois delas. */
  get pages(): readonly Page[] {
    return [...this.#pages.values()]
  }

  /** O número da página de um GetDuiHandle, se ela ainda está aberta. */
  idOf(handle: string | null): number | undefined {
    const id = Number(/^dui_(\d+)$/.exec(handle ?? '')?.[1])
    return this.#pages.has(id) ? id : undefined
  }

  sizeOf(id: number | undefined): readonly [number, number] | undefined {
    const page = this.#pages.get(id ?? 0)
    return page && [page.width, page.height]
  }

  #close(id: number): void {
    if (this.#pages.delete(id)) this.onEvent({ do: 'close', id })
  }
}
