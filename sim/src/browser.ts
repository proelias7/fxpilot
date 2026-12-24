import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import type { NuiFrame, NuiResponse } from '../engine/src/core/engine/index.ts'
import figure from './page/figure.js?raw'
import page from './page/game.html?raw'
import ground from './page/ground.js?raw'
import plan from './page/plan.js?raw'
import root from './page/root.js?raw'
import scene from './page/scene.js?raw'
import tiles from './page/tiles.js?raw'
import jquery from '../engine/src/dev/public/game/ui/jquery.js?raw'
import { SCREEN as SIZE } from './drawn.ts'
import { LOADING } from './game/loading.ts'
import { gameKey } from './keys.ts'
import { type Client, type Simulator, sleep } from './simulator.ts'
import { findBrowser, openHeadless, openWindow, type Shell } from './window.ts'

/** A página raiz da NUI. No FiveM é nui://game/ui/root.html, esquema que só o navegador dele tem. */
export const ROOT = 'https://cfx-nui-game/ui/root.html'
/** Metros à volta do player cujas paredes a página desenha. */
const RADIUS = 200
/** Sem a janela do fxpilot perguntando pela tela por este tempo, a página para de desenhar o mundo. */
export const UNWATCHED = 3000

const HTML = [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }]
const SCRIPT = [{ name: 'Content-Type', value: 'application/javascript; charset=utf-8' }]
const JSON_TYPE = [{ name: 'Content-Type', value: 'application/json' }]
const SCRIPTS: Record<string, string> = { 'figure.js': figure, 'ground.js': ground, 'plan.js': plan, 'root.js': root, 'scene.js': scene, 'tiles.js': tiles }

/** O que o CEF do FiveM dá às páginas, e o que o simulador precisa saber de cada uma: o teclado e o mouse chegam direto a elas. */
const FRAME_SCRIPT = `(() => {
  const define = (name, value) => Object.defineProperty(window, name, { value, writable: true, configurable: true })
  define('nuiTargetGame', 'gta5')
  define('nuiTargetGameBuild', 3258)
  define('nuiSystemLanguages', [...navigator.languages])
  define('invokeNative', () => {})
  window.registerEpoxyHandler = () => {}
  define('sendEpoxyMessage', () => {})
  if (window.name === '${LOADING}') define('nuiHandoverData', window.top.__handover)
  // Um monitor de 200 Hz pede 200 quadros por segundo, e cem NUIs abertas gastariam nisso um quarto de um núcleo. A
  // página raiz abre a vez de todas juntas, a cada __pace ms (root.js); o quadro em si continua sendo o do navegador.
  const native = window.requestAnimationFrame.bind(window)
  if (window === window.top) {
    window.__pace = 29
    const waiting = new Set()
    let last = 0
    let timer
    const open = () => {
      timer = undefined
      native(() => { last = performance.now() })
      const all = [...waiting]
      waiting.clear()
      for (const go of all) go()
    }
    window.__turn = (go) => {
      waiting.add(go)
      timer ??= setTimeout(open, last + window.__pace - performance.now())
    }
  }
  let turn
  try {
    turn = window.top.__turn
  } catch {
    // Uma página que o navegador isolou fica com os quadros dele.
  }
  if (turn !== undefined) {
    let asked = new Map()
    let running = asked
    let id = 0
    const run = (now) => {
      running = asked
      asked = new Map()
      for (const callback of running.values()) {
        try {
          callback(now)
        } catch (error) {
          reportError(error)
        }
      }
    }
    const go = () => native(run)
    window.requestAnimationFrame = (callback) => {
      if (asked.size === 0) turn(go)
      asked.set(++id, callback)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      asked.delete(id)
      running.delete(id)
    }
  }
  const report = window.__fxpilot
  const tell = (message) => report?.(JSON.stringify(message))
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(type, (event) => {
      if (!event.isTrusted || event.repeat) return
      // O F8 é do console do jogo: nem as interfaces nem os scripts o veem.
      if (event.code === 'F8') {
        event.stopImmediatePropagation()
        event.preventDefault()
        if (type === 'keydown') window.top.__console()
      } else if (type === 'keyup' || !window.top.__typing?.()) tell({ type, code: event.code })
    }, true)
  }
  // Atalhos do navegador (F5 recarrega, Ctrl+P imprime) não existem na NUI do jogo; os de edição ficam.
  window.addEventListener('keydown', (event) => {
    if (/^F\\d+$/.test(event.key) || (event.ctrlKey && !event.altKey && !/^[azyxcv]$/i.test(event.key) && event.key.length === 1)) event.preventDefault()
  })
  if (window.parent !== window && window.parent === window.top) {
    const resource = window.name
    window.GetParentResourceName = () => resource
    let at
    window.addEventListener('mousemove', ({ clientX, clientY }) => {
      if (at === undefined) requestAnimationFrame(() => {
        tell({ type: 'cursor', ...at })
        at = undefined
      })
      at = { x: clientX, y: clientY }
    }, true)
  }
})()`

/** O que as páginas contam por window.__fxpilot. */
type Told =
  | { readonly type: 'keydown' | 'keyup'; readonly code: string }
  | { readonly type: 'cursor'; readonly x: number; readonly y: number }
  | { readonly type: 'view'; readonly view: View }
  /** Um clique no mapa: põe ali o destino do jogo, ou o tira se já estava a menos de `near` metros. */
  | { readonly type: 'waypoint'; readonly x: number; readonly y: number; readonly near: number }
  /** Um comando do console do F8. */
  | { readonly type: 'command'; readonly line: string }
  /** A loading screen do servidor já carregou e está à vista. */
  | { readonly type: 'covered' }
  | { readonly type: 'look'; readonly right: number; readonly down: number; readonly zoom: number }

/** O que a janela do fxpilot escolheu ver (sim/src/page/root.js). */
interface View {
  readonly interfaces: boolean
  readonly follow: boolean
}

export interface ScreenOptions {
  /** De qual player é a tela: ela diz isso num canto. */
  readonly player: number
  /** O fxpilot-ui, que sabe abrir a tela numa janela dele. */
  readonly app?: string | undefined
  readonly browser?: string | undefined
  readonly profile: string
  /** De onde vêm os quadros do mapa desenhado: o endereço do daemon e a chave dele. */
  readonly map: { readonly url: string; readonly token: string }
  /** A tela fechou sem ninguém pedir. */
  readonly onLost: () => void
}

type Params = Record<string, unknown>

/** Fecha o navegador que um simulador encerrado à força deixou na porta; o de qualquer outro programa fica. */
export async function closeLeftover(port: number): Promise<void> {
  const ask = async (path: string) => (await fetch(`http://127.0.0.1:${port}/json/${path}`, { signal: AbortSignal.timeout(2000) })).json()
  let targets
  try {
    targets = (await ask('list')) as { url: string }[]
  } catch {
    return
  }
  if (!targets.some(({ url }) => url === ROOT)) throw new Error(`a porta ${port} (sim.devtools) já é de outro programa`)
  const { webSocketDebuggerUrl } = (await ask('version')) as { webSocketDebuggerUrl: string }
  const socket = new WebSocket(webSocketDebuggerUrl)
  await new Promise<void>((resolve) => {
    socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Browser.close' })), { once: true })
    socket.addEventListener('close', () => resolve(), { once: true })
    socket.addEventListener('error', () => resolve(), { once: true })
    setTimeout(resolve, 5000)
  })
  for (let i = 0; i < 40; i++) {
    await sleep(50)
    try {
      await ask('version')
    } catch {
      return
    }
  }
}

/**
 * Uma pasta nova para o perfil do navegador: um cache velho serviria a NUI de antes da edição. As de antes são
 * apagadas sem esperar, porque o navegador que as usava pode levar segundos para as soltar.
 */
function freshProfile(path: string): string {
  const [parent, name] = [dirname(path), basename(path)]
  mkdirSync(parent, { recursive: true })
  for (const old of readdirSync(parent)) {
    if (old !== name && !old.startsWith(`${name}-`)) continue
    // O que não sair agora sai na próxima vez.
    void rm(join(parent, old), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {})
  }
  return mkdtempSync(`${path}-`)
}

/**
 * A tela de um client: as NUIs dele num Chromium de verdade, sobre o mundo em volta do player. No Windows ela é uma
 * janela que o fxpilot põe no palco, e quem testa usa a mesma página que o agente alcança pelo DevTools.
 */
export class Screen {
  readonly #shell: Shell
  readonly #port: number
  readonly #socket: WebSocket
  readonly #client: Client
  readonly #simulator: Simulator
  readonly #options: ScreenOptions
  readonly #calls = new Map<number, { resolve: (value: Params) => void; reject: (error: Error) => void }>()
  #id = 0
  #closing = false
  /** O que a página raiz ainda não recebeu: vai tudo num envio só. */
  #queue: unknown[] = []
  #flushing = false
  /** Quantas resources o servidor tinha quando os endereços delas foram pedidos ao navegador. */
  #served = 0
  /** A página da bridge carregou: é por ela que o fxpilot fala com o client. */
  readonly #bridge: Promise<void>
  #bridgeLoaded = () => {}
  #covered = () => {}
  /** Uma captura por vez: durante ela a página não obedece à janela. */
  #shot: Promise<unknown> = Promise.resolve()
  #view: View = { interfaces: true, follow: true }
  /** A janela tem o teclado: quem testa está jogando nela. */
  #playing = false
  #watched: NodeJS.Timeout | undefined
  /** Teclas do jogo que estão seguradas. */
  readonly #held = new Set<string>()

  private constructor(shell: Shell, port: number, socket: WebSocket, simulator: Simulator, client: Client, options: ScreenOptions) {
    this.#shell = shell
    this.#port = port
    this.#socket = socket
    this.#simulator = simulator
    this.#client = client
    this.#options = options
    this.#bridge = new Promise((resolve) => (this.#bridgeLoaded = resolve))
    shell.onFocus = (focused) => {
      this.#playing = focused
      // Sem o teclado ninguém solta as teclas: o player não fica andando sozinho.
      if (!focused) this.#release()
    }
  }

  /** Mostra a loading screen do servidor. Com alguém olhando, só volta com ela já à vista. */
  async load(): Promise<void> {
    const { loading, player } = this.#client
    if (loading.url === undefined || !loading.open) return
    const handover = Object.fromEntries([...player.handover].map(([key, json]) => [key, JSON.parse(json) as unknown]))
    loading.onMessage = (json) => this.#tell({ type: 'message', name: LOADING, json })
    loading.onClose = () => this.#tell({ type: 'loaded' })
    this.#tell({ type: 'loading', name: LOADING, url: hosted(loading.url), cursor: loading.cursor, handover })
    if (this.#watched !== undefined) await new Promise<void>((resolve) => (this.#covered = resolve))
  }

  /** Espera a página da bridge, por até 10 s. */
  async ready(): Promise<void> {
    await Promise.race([this.#bridge, sleep(10_000)])
  }

  static async open(simulator: Simulator, client: Client, port: number, options: ScreenOptions): Promise<Screen> {
    await closeLeftover(port)
    const profile = freshProfile(options.profile)
    let shell: Shell | undefined
    if (options.app !== undefined) {
      shell = await openWindow(options.app, port, profile).catch((error: Error) => {
        simulator.notes.push({ channel: 'screen', text: `the interfaces have no window here (${error.message}); using a browser without one` })
        return undefined
      })
    }
    shell ??= openHeadless(findBrowser(options.browser), port, profile)
    const child = shell.process
    let failure: string | undefined
    child.once('error', (error) => (failure = error.message))
    child.once('exit', (code) => (failure ??= `saiu com código ${code}`))
    let url: string | undefined
    for (let i = 0; i < 300 && url === undefined && failure === undefined; i++) {
      await sleep(50)
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
        url = targets.find(({ type }) => type === 'page')?.webSocketDebuggerUrl
      } catch {
        // A porta ainda não abriu.
      }
    }
    if (url === undefined) {
      child.kill()
      throw new Error(`a tela do emulador não abriu (${child.spawnfile}): ${failure ?? `sem DevTools na porta ${port} em 15 s`}`)
    }
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('não conectei na tela do emulador')), { once: true })
    })
    const screen = new Screen(shell, port, socket, simulator, client, options)
    socket.addEventListener('message', ({ data }) => screen.#receive(JSON.parse(String(data))))
    socket.addEventListener('close', () => screen.#closed())
    await screen.#start()
    return screen
  }

  async #start(): Promise<void> {
    await this.#call('Page.enable')
    // Sem isto o navegador não põe a função nas páginas.
    await this.#call('Runtime.enable')
    await this.#call('Runtime.addBinding', { name: '__fxpilot' })
    await this.#call('Page.addScriptToEvaluateOnNewDocument', { source: FRAME_SCRIPT })
    // Para as páginas a tela está sempre em uso, como a do jogo: o foco nos campos não depende de a janela ter o teclado.
    await this.#call('Emulation.setFocusEmulationEnabled', { enabled: true })
    if (this.#shell.window === undefined) await this.#call('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 1, mobile: false })
    await this.#intercept()
    await this.#call('Page.navigate', { url: ROOT })
    for (let i = 0; i < 200; i++) {
      const { result } = (await this.#call('Runtime.evaluate', { expression: 'typeof __sim' })) as { result: { value: string } }
      if (result.value === 'function') break
      await sleep(20)
    }
    this.#tell({ type: 'player', number: this.#options.player })
    const nui = this.#client.manager.nui!
    const tell = (event: unknown) => {
      this.#simulator.touch()
      this.#tell(event)
    }
    const create = (frame: NuiFrame) => tell({ type: 'create', name: frame.resource, url: hosted(frame.url) })
    for (const frame of nui.frames) create(frame)
    nui.onCreate.connect(create)
    nui.onDestroy.connect((name) => tell({ type: 'destroy', name }))
    nui.onMessage.connect((name, json) => tell({ type: 'message', name, json }))
    nui.onFrameFocus.connect((name, focused) => tell({ type: 'focus', name, focused }))
    nui.onZIndex.connect((name, zIndex) => tell({ type: 'zIndex', name, zIndex }))
    // Uma NUI que abre com a tecla de andar segurada não deixa o player andando.
    nui.onFocus.connect((focus) => {
      if (focus && !nui.keepingInput) this.#release()
    })
  }

  /**
   * Pega os pedidos que são do servidor emulado. Os da internet seguem direto: presos aqui, o vídeo e a música da
   * loading screen parariam enquanto as resources sobem.
   */
  async #intercept(): Promise<void> {
    const names = [...this.#simulator.engine.server.resources].map(({ name }) => name.toLowerCase())
    if (names.length === this.#served) return
    this.#served = names.length
    const hosts = ['https://cfx-nui-*', ...names.flatMap((name) => [`http://${name}/*`, `https://${name}/*`])]
    await this.#call('Fetch.enable', { patterns: hosts.map((urlPattern) => ({ urlPattern })) })
  }

  /** Uma coisa para a página raiz fazer (`__sim`, em sim/src/page/root.js). */
  #tell(event: unknown): void {
    if (this.#closing) return
    this.#queue.push(event)
    void this.#flush()
  }

  /** O que a janela do fxpilot mostra desta tela. Enquanto ela pergunta, a página desenha o mundo ao vivo. */
  look(): { window: number | null; playing: boolean; loading: boolean; view: View } {
    if (this.#watched === undefined) this.#tell({ type: 'watch', on: true })
    clearTimeout(this.#watched)
    this.#watched = setTimeout(() => {
      this.#watched = undefined
      this.#tell({ type: 'watch', on: false })
    }, UNWATCHED)
    return { window: this.#shell.window ?? null, playing: this.#playing, loading: this.#client.loading.open, view: { ...this.#view, follow: this.#view.follow && !this.#client.body.pause.open } }
  }

  /** Uma escolha dos botões da janela do fxpilot. */
  choose(view: Record<string, unknown>): void {
    if (view.follow === true) this.#client.body.pause.open = false
    this.#tell({ ...view, type: 'view' })
  }

  /** JPEG (base64) da tela inteira: as NUIs sobre o mundo. */
  shoot(): Promise<string> {
    return this.#alone(async () => {
      await this.#run('__shoot(true)')
      try {
        const { data } = (await this.#call('Page.captureScreenshot', { format: 'jpeg', quality: 70 })) as { data: string }
        return data
      } finally {
        await this.#run('__shoot(false)').catch(() => {})
      }
    })
  }

  /** JPEG (base64) do cenário simulado, sem a NUI. */
  picture(): Promise<string> {
    return this.#alone(async () => (await this.#run('__picture()')) as string)
  }

  #alone<T>(run: () => Promise<T>): Promise<T> {
    const shot = this.#shot.then(run)
    this.#shot = shot.catch(() => {})
    return shot
  }

  /** O que uma página contou: uma tecla, onde está o mouse, para onde ele girou a câmera ou como ficou a vista. */
  #heard(told: Told): void {
    const nui = this.#client.manager.nui!
    if (told.type === 'view') this.#view = told.view
    else if (told.type === 'covered') this.#covered()
    else if (told.type === 'command') void this.#simulator.typed(this.#client, told.line).then((lines) => this.#tell({ type: 'said', lines }))
    else if (told.type === 'look') this.#client.body.scene.look(told.right, told.down, told.zoom)
    else if (told.type === 'waypoint') {
      const { blips } = this.#client.manager.world!
      const old = blips.waypoint
      if (old !== undefined && Math.hypot(old.x - told.x, old.y - told.y) < told.near) blips.remove(old)
      else blips.setWaypoint(told.x, told.y)
    } else if (told.type === 'cursor') nui.cursor = { x: Math.round(told.x), y: Math.round(told.y) }
    else {
      const key = gameKey(told.code)
      const down = told.type === 'keydown'
      // Com uma NUI em foco a tecla é só dela; já a solta sempre chega ao jogo, que pode ter visto quando apertou.
      if (key === undefined || (down && (this.#client.loading.open || (nui.focused && !nui.keepingInput)))) return
      // O mapa aberto pelos botões da janela não é o menu de pausa, mas a tecla também volta dele para o player.
      if (down && (key === 'ESCAPE' || key === 'P') && !this.#view.follow && !this.#client.body.pause.open) return this.choose({ follow: true })
      if (down) this.#held.add(key)
      else this.#held.delete(key)
      this.#simulator.key(this.#client, key, down)
    }
  }

  /** O mundo para a página desenhar. Os textos presos a um lugar dele caem conforme a vista dela. */
  #world(query: URLSearchParams): unknown {
    const { drawn, scene } = this.#client.body
    scene.above = query.has('above')
    const scale = Number(query.get('scale'))
    if (scale > 0) drawn.scale = Math.max(4, Math.min(100, scale))
    const known = query.get('known')?.split(',').map(Number)
    return this.#simulator.world(this.#client, RADIUS, known)
  }

  /** Solta o que estiver segurado: a janela perdeu o teclado. */
  #release(): void {
    for (const key of this.#held) this.#simulator.key(this.#client, key, false)
    this.#held.clear()
  }

  async close(): Promise<void> {
    this.#closing = true
    clearTimeout(this.#watched)
    this.#socket.close()
    // Sem janela, o processo aberto pode ser só um lançador: quem fecha o navegador inteiro é ele mesmo.
    if (this.#shell.window === undefined) await closeLeftover(this.#port).catch(() => {})
    this.#shell.process.kill()
  }

  #closed(): void {
    for (const { reject } of this.#calls.values()) reject(new Error('a tela do emulador fechou'))
    this.#calls.clear()
    if (this.#closing) return
    void this.close()
    this.#options.onLost()
  }

  /** Avalia na página raiz e espera o resultado. */
  async #run(expression: string): Promise<unknown> {
    const { result, exceptionDetails } = (await this.#call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as {
      result: { value?: unknown; description?: string }
      exceptionDetails?: unknown
    }
    if (exceptionDetails !== undefined) throw new Error(result.description ?? 'erro na página do emulador')
    return result.value
  }

  #call(method: string, params: Params = {}): Promise<Params> {
    return new Promise((resolve, reject) => {
      if (this.#socket.readyState !== WebSocket.OPEN) return reject(new Error('a tela do emulador fechou'))
      this.#calls.set(++this.#id, { resolve, reject })
      this.#socket.send(JSON.stringify({ id: this.#id, method, params }))
    })
  }

  async #flush(): Promise<void> {
    if (this.#flushing) return
    this.#flushing = true
    try {
      // Um tick do client manda várias mensagens: junta todas.
      await Promise.resolve()
      while (this.#queue.length > 0) {
        const events = this.#queue
        this.#queue = []
        await this.#intercept()
        await this.#call('Runtime.evaluate', { expression: `__sim(${JSON.stringify(events)})` })
        this.#simulator.touch()
      }
    } catch {
      // O navegador fechou: não há mais tela para avisar.
    } finally {
      this.#flushing = false
    }
  }

  #receive(message: { id?: number; method?: string; params?: Params; result?: Params; error?: { message: string } }): void {
    if (message.id !== undefined) {
      const call = this.#calls.get(message.id)
      this.#calls.delete(message.id)
      if (message.error !== undefined) call?.reject(new Error(message.error.message))
      else call?.resolve(message.result ?? {})
    } else if (message.method === 'Runtime.bindingCalled') {
      this.#heard(JSON.parse((message.params as { payload: string }).payload) as Told)
    } else if (message.method === 'Page.frameNavigated') {
      const { url } = (message.params as { frame: { url: string } }).frame
      if (url.startsWith('https://cfx-nui-agent_bridge/')) this.#bridgeLoaded()
    } else if (message.method === 'Fetch.requestPaused') {
      void this.#serve(message.params as unknown as Paused).catch(() => {
        // A página que pediu já saiu.
      })
    }
  }

  async #serve({ requestId, request, networkId }: Paused): Promise<void> {
    const url = new URL(request.url)
    const fulfill = (status: number, headers: readonly { name: string; value: string }[], body: Uint8Array | string) =>
      this.#call('Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: headers,
        body: Buffer.from(body).toString('base64'),
      })
    const answer = ({ status, headers, body }: NuiResponse) => fulfill(status, headers.map(([name, value]) => ({ name, value })), body)
    if (url.host === 'cfx-nui-game') {
      const file = url.pathname.replace('/ui/', '')
      if (file === 'root.html') return void (await fulfill(200, HTML, page))
      if (SCRIPTS[file] !== undefined) return void (await fulfill(200, SCRIPT, SCRIPTS[file]))
      if (file === 'world.json') return void (await fulfill(200, JSON_TYPE, JSON.stringify(this.#world(url.searchParams))))
      if (file.startsWith('map/')) {
        const { url: at, token } = this.#options.map
        const tile = await fetch(`${at}/${file}`, { headers: { 'x-fxpilot-token': token } }).catch(() => undefined)
        const body = tile?.ok === true ? new Uint8Array(await tile.arrayBuffer()) : ''
        return void (await fulfill(tile?.status ?? 502, [{ name: 'Content-Type', value: 'image/webp' }], body))
      }
      if (url.pathname.endsWith('/jquery.js')) return void (await fulfill(200, SCRIPT, jquery))
      return void (await fulfill(404, [], ''))
    }
    const scheme = url.protocol.slice(0, -1)
    const nui = this.#client.manager.nui!
    const early = this.#client.loading.open && !nui.takes('https', url.host) && url.host.startsWith('cfx-nui-') ? this.#client.loading.file(url.host, decodeURIComponent(url.pathname.slice(1))) : undefined
    if (early !== undefined) return void (await answer(withoutScheme(early)))
    if ((scheme !== 'http' && scheme !== 'https') || !nui.takes(scheme, url.host)) {
      return void (await this.#call('Fetch.continueRequest', { requestId }))
    }
    let response: NuiResponse
    if (url.host.startsWith('cfx-nui-')) {
      response = withoutScheme(nui.file(url.host, decodeURIComponent(url.pathname.slice(1))))
    } else {
      let body = Buffer.concat((request.postDataEntries ?? []).map(({ bytes }) => Buffer.from(bytes ?? '', 'base64')))
      if (body.length === 0 && request.hasPostData === true && networkId !== undefined) {
        // Corpo grande demais para vir junto do evento.
        const { postData } = (await this.#call('Network.getRequestPostData', { requestId: networkId })) as { postData: string }
        body = Buffer.from(postData)
      }
      const picture = url.host === 'agent_bridge' && body.subarray(0, 24).toString().startsWith('{"action":"screenshot"')
      if (picture) {
        const data = JSON.stringify({ data: await this.picture() })
        return void (await fulfill(200, [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], data))
      }
      response = await this.#simulator.request(this.#client, url.host, {
        method: request.method,
        path: url.pathname,
        query: url.search.slice(1),
        headers: Object.entries(request.headers),
        body: new Uint8Array(body),
      })
    }
    await answer(response)
  }
}

interface Paused {
  readonly requestId: string
  readonly networkId?: string
  readonly request: {
    readonly url: string
    readonly method: string
    readonly headers: Record<string, string>
    readonly hasPostData?: boolean
    readonly postDataEntries?: readonly { bytes?: string }[]
  }
}

/** Só o navegador do FiveM tem o esquema nui://; cada resource também está em https://cfx-nui-<nome>. */
const hosted = (text: string) => text.replaceAll('nui://', 'https://cfx-nui-')

const TEXT = /^(text\/|application\/(javascript|json|xml)|image\/svg)/

function withoutScheme(response: NuiResponse): NuiResponse {
  const type = response.headers.find(([name]) => name === 'content-type')?.[1] ?? ''
  if (!TEXT.test(type)) return response
  const bytes = Buffer.from(response.body.buffer, response.body.byteOffset, response.body.length)
  if (!bytes.includes('nui://')) return response
  return { ...response, body: Buffer.from(hosted(bytes.toString('utf8'))) }
}
