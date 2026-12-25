import type { Nui, NuiFrame } from '../engine/src/core/engine/index.ts'
import type { Client } from './simulator.ts'

/** A resource do fxpilot: a página dela é vazia, e sozinha não pede uma tela. */
export const BRIDGE = 'agent_bridge'
/** Quantas mensagens esperam por uma tela que não abre. */
const MOST = 5000

/** Só o navegador do FiveM tem o esquema nui://; cada resource também está em https://cfx-nui-<nome>. */
export const hosted = (text: string) => text.replaceAll('nui://', 'https://cfx-nui-')

/**
 * O que os scripts de um player mandam às páginas dele, na ordem. Sem uma tela aberta, fica guardado: quem a abre recebe
 * tudo desde o começo, e as páginas não notam a diferença.
 */
export class Feed {
  /** Um script criou uma página: ela precisa rodar, porque pode responder ao script ou tocar um som. */
  onNeeded = () => {}
  #kept: unknown[] = []
  #to: ((event: unknown) => void) | undefined
  readonly #nui: Nui
  readonly #silent: ReadonlySet<string>

  /** `silent`: as NUIs que só carregam no primeiro uso (root.js). */
  constructor(client: Client, silent: ReadonlySet<string>) {
    const nui = client.manager.nui!
    this.#nui = nui
    this.#silent = silent
    const tell = (event: unknown) => this.#tell(event)
    nui.onCreate.connect(({ resource, url }: NuiFrame) => {
      tell({ type: 'create', name: resource, url: hosted(url), silent: silent.has(resource) })
      if (resource !== BRIDGE) this.onNeeded()
    })
    nui.onDestroy.connect((name) => tell({ type: 'destroy', name }))
    nui.onMessage.connect((name, json) => tell({ type: 'message', name, json }))
    nui.onFrameFocus.connect((name, focused) => tell({ type: 'focus', name, focused }))
    nui.onZIndex.connect((name, zIndex) => tell({ type: 'zIndex', name, zIndex }))
    client.body.drawn.pictures.duis.onEvent = (event) => {
      tell({ type: 'dui', event: 'url' in event ? { ...event, url: hosted(event.url) } : event })
      if (event.do === 'open') this.onNeeded()
    }
  }

  /** Uma tela abriu: recebe o que estava guardado e, daqui em diante, tudo na hora. */
  pour(to: (event: unknown) => void): void {
    this.#to = to
    const kept = this.#kept
    this.#kept = []
    kept.forEach(to)
  }

  /** A tela fechou sem ninguém precisar dela: a próxima começa pelas páginas que há. */
  hold(): void {
    this.#to = undefined
    this.#kept = this.#nui.frames.map(({ resource, url }) => ({ type: 'create', name: resource, url: hosted(url), silent: this.#silent.has(resource) }))
  }

  #tell(event: unknown): void {
    if (this.#to !== undefined) return this.#to(event)
    this.#kept.push(event)
    if (this.#kept.length > MOST) this.#kept.splice(this.#kept.findIndex((old) => (old as { type: string }).type === 'message'), 1)
  }
}
