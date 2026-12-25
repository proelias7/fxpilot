import type { Screen, View } from './browser.ts'
import type { Feed } from './feed.ts'
import { BRIDGE } from './feed.ts'
import type { Client } from './simulator.ts'
import { sleep } from './simulator.ts'

/** Depois de a tela não abrir, a janela do fxpilot, que pergunta várias vezes por segundo, espera este tempo em ms. */
const AGAIN = 10_000
/** Quanto uma tela fica aberta, em ms, sem ninguém a usar e sem página de script. */
const UNUSED = 60_000

/**
 * O lugar da tela de um player. O navegador é o que mais pesa no emulador: a tela só abre quando alguém precisa dela, que é
 * uma NUI, a janela do fxpilot ou o agente que pede uma captura. Sem isso o player joga do mesmo jeito, só com os scripts.
 */
export class Stage {
  readonly #client: Client
  readonly #feed: Feed
  readonly #launch: () => Promise<Screen>
  readonly #warn: (text: string) => void
  #opening: Promise<Screen> | undefined
  #screen: Screen | undefined
  #failed = -Infinity
  #closed = false
  #resting: NodeJS.Timeout | undefined

  constructor(client: Client, feed: Feed, launch: () => Promise<Screen>, warn: (text: string) => void) {
    this.#client = client
    this.#feed = feed
    feed.onNeeded = () => this.want()
    this.#launch = launch
    this.#warn = warn
  }

  get open(): boolean {
    return this.#screen !== undefined
  }

  /** A tela, aberta agora se ainda não estava. */
  screen(): Promise<Screen> {
    if (this.#closed) return Promise.reject(new Error('o player saiu do emulador'))
    this.#stir()
    if (this.#opening !== undefined) return this.#opening
    const opening = this.#launch()
    this.#opening = opening
    opening.then(
      (screen) => {
        if (this.#closed) return void screen.close()
        this.#screen = screen
      },
      () => {
        this.#failed = performance.now()
        this.#opening = undefined
      },
    )
    return opening
  }

  /** Quem pede não espera, e uma falha vai para o log. */
  want(): void {
    if (this.#closed || this.#opening !== undefined || performance.now() - this.#failed < AGAIN) return
    this.screen().catch((error: Error) => this.#warn(error.message))
  }

  /** O que a janela do fxpilot mostra; a pergunta dela já abre a tela. */
  look(): ReturnType<Screen['look']> {
    if (this.#screen !== undefined) {
      this.#stir()
      return this.#screen.look()
    }
    this.want()
    const view: View = { interfaces: true, follow: true, free: false }
    return { window: null, playing: false, loading: this.#client.loading.open, mouse: 'free', fps: undefined, view }
  }

  /** Alguém usou a tela. */
  #stir(): void {
    clearTimeout(this.#resting)
    this.#resting = setTimeout(() => this.#rest(), UNUSED).unref()
  }

  /** Fecha a tela que só serviu para uma captura, ou que a janela do fxpilot não mostra mais. */
  #rest(): void {
    const { manager, body } = this.#client
    if (this.#screen === undefined || this.#closed) return
    if (this.#client.loading.open || manager.nui!.frames.some(({ resource }) => resource !== BRIDGE) || body.drawn.pictures.duis.pages.length > 0) return this.#stir()
    const screen = this.#screen
    this.#screen = this.#opening = undefined
    this.#feed.hold()
    void screen.close()
  }

  async close(): Promise<void> {
    this.#closed = true
    clearTimeout(this.#resting)
    if (this.#screen !== undefined) return this.#screen.close()
    await Promise.race([this.#opening?.then((screen) => screen.close(), () => {}), sleep(3000)])
  }
}
