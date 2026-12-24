import { normalizePath } from '../../engine/src/core/engine/glob.ts'
import { Nui, type NuiResponse, type ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { Log } from '../log.ts'
import { setterOf } from '../natives.ts'

/** O nome que o FiveM dá à página dela. */
export const LOADING = 'loadingScreen'
/** Quanto ela espera, com tudo carregado, que um script a feche. No jogo seria para sempre. */
const PATIENCE = 15_000

/**
 * A loading screen do servidor: a página do `loadscreen` de um fxmanifest, que cobre a entrada do player. Como no jogo,
 * ela fica até um script chamar ShutdownLoadingScreen ou, com `loadscreen_manual_shutdown`, ShutdownLoadingScreenNui.
 */
export class Loading {
  /** A página; nenhuma, se nenhuma resource no ar traz uma. */
  readonly url: string | undefined
  /** O mouse é dela (`loadscreen_cursor`). */
  readonly cursor: boolean
  open: boolean
  onClose = () => {}
  onMessage = (_json: string) => {}
  readonly #server: ResourceManager
  readonly #files: Nui
  readonly #resource: string

  constructor(client: ResourceManager, server: ResourceManager) {
    this.#server = server
    this.#files = new Nui(server)
    // A última que o servidor inicia é a que fica.
    const resource = [...server.resources].filter((each) => each.state === 'started' && each.entries('loadscreen').length > 0).at(-1)
    const entry = (key: string) => resource?.entries(key)[0]
    const page = entry('loadscreen')
    this.#resource = resource?.name ?? ''
    this.url = page === undefined || page.includes('://') ? page : `https://cfx-nui-${this.#resource}/${page}`
    this.cursor = entry('loadscreen_cursor') === 'yes'
    this.open = page !== undefined

    let manual = entry('loadscreen_manual_shutdown') === 'yes'
    const set = setterOf(client)
    set('SetManualShutdownLoadingScreenNui', 'void', 'BOOL manual', (on: boolean) => void (manual = on))
    set('ShutdownLoadingScreen', 'void', '', () => {
      if (!manual) this.close()
    })
    set('ShutdownLoadingScreenNui', 'void', '', () => this.close())
    set('GetIsLoadingScreenActive', 'BOOL', '', () => this.open)
    set('SendLoadingScreenMessage', 'BOOL', 'char* json', (json: string | null) => {
      if (this.open && json !== null) this.onMessage(json)
      return this.open
    })
  }

  close(): void {
    if (!this.open) return
    this.open = false
    this.onClose()
  }

  /** Todas as resources do player subiram: daqui em diante é com os scripts. */
  loaded(notes: Log): void {
    if (!this.open) return
    setTimeout(() => {
      if (!this.open) return
      notes.push({ channel: 'loadscreen', text: `no script closed the loading screen of ${this.#resource}, so it was closed here after ${PATIENCE / 1000} s. In the game it would stay until ShutdownLoadingScreen, or ShutdownLoadingScreenNui with loadscreen_manual_shutdown.` })
      this.close()
    }, PATIENCE).unref()
  }

  /** Um arquivo de uma resource que o player ainda não tem: a página abre antes de ele carregar qualquer uma. */
  file(host: string, path: string): NuiResponse | undefined {
    const name = host.slice('cfx-nui-'.length).toLowerCase()
    const resource = [...this.#server.resources].find((each) => each.name.toLowerCase() === name)
    const packed = resource?.packedForClients?.files
    return packed !== undefined && normalizePath(path) in packed ? this.#files.file(host, path) : undefined
  }
}
