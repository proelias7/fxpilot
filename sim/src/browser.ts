import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import type { NuiFrame, NuiResponse } from '../engine/src/core/engine/index.ts'
import page from './page/game.html?raw'
import plan from './page/plan.js?raw'
import root from './page/root.js?raw'
import scene from './page/scene.js?raw'
import jquery from '../engine/src/dev/public/game/ui/jquery.js?raw'
import { NEAR, SCREEN as SIZE } from './drawn.ts'
import type { InputEvent } from './input.ts'
import { gameKey } from './keys.ts'
import { type Client, type Simulator, sleep } from './simulator.ts'

/** A página raiz da NUI. No FiveM é nui://game/ui/root.html, esquema que só o navegador dele tem. */
export const ROOT = 'https://cfx-nui-game/ui/root.html'
/** Metros à volta do player que a planta carrega. */
const RADIUS = 90

const HTML = [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }]
const SCRIPT = [{ name: 'Content-Type', value: 'application/javascript; charset=utf-8' }]

/** O que o CEF do FiveM dá às páginas. */
const FRAME_SCRIPT = `(() => {
  const define = (name, value) => Object.defineProperty(window, name, { value, writable: true, configurable: true })
  define('nuiTargetGame', 'gta5')
  define('nuiTargetGameBuild', 3258)
  define('nuiSystemLanguages', [...navigator.languages])
  define('invokeNative', () => {})
  window.registerEpoxyHandler = () => {}
  define('sendEpoxyMessage', () => {})
  // Atalhos do navegador (F5 recarrega, Ctrl+P imprime) não existem na NUI do jogo; os de edição ficam.
  window.addEventListener('keydown', (event) => {
    if (/^F\\d+$/.test(event.key) || (event.ctrlKey && !event.altKey && !/^[azyxcv]$/i.test(event.key) && event.key.length === 1)) event.preventDefault()
  })
  if (window.parent !== window && window.parent === window.top) {
    const resource = window.name
    window.GetParentResourceName = () => resource
  }
})()`

/** Caminhos comuns do Chromium: o Edge vem com o Windows, então ali sempre há um. */
export function findBrowser(configured: string | undefined): string {
  const { env } = process
  const windows = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((path) => path !== undefined)
  const candidates = [
    configured,
    env.FXPILOT_BROWSER,
    ...windows.map((path) => join(path, 'Microsoft/Edge/Application/msedge.exe')),
    ...windows.map((path) => join(path, 'Google/Chrome/Application/chrome.exe')),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ]
  const found = candidates.find((path) => path !== undefined && path !== '' && existsSync(path))
  if (found === undefined) throw new Error('não achei Edge nem Chrome; aponte um em sim.browser no fxpilot.toml')
  return found
}

type Params = Record<string, unknown>

const BUTTONS = ['left', 'middle', 'right']
/** Atalhos de edição: num navegador sem janela, quem os executa é este comando, e não a tecla. */
const EDITS: Record<string, string> = { a: 'selectAll', z: 'undo', y: 'redo', x: 'cut', c: 'copy' }
/** Ctrl+W, T e N são do navegador, que não deixa a página impedi-los. */
const RESERVED = /^2 Key[WTN]$/
/** Sem ninguém pedindo a tela por este tempo, o navegador para de mandá-la. */
const UNWATCHED = 5000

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

/** A tela de um client: um Chromium sem janela com as NUIs de verdade, na porta de DevTools que o fxpilot usa. */
export class Screen {
  readonly #process: ChildProcess
  readonly #socket: WebSocket
  readonly #client: Client
  readonly #simulator: Simulator
  readonly #calls = new Map<number, { resolve: (value: Params) => void; reject: (error: Error) => void }>()
  #id = 0
  /** O que a página raiz ainda não recebeu: vai tudo num envio só. */
  #queue: unknown[] = []
  #flushing = false
  /** A página da bridge carregou: é por ela que o fxpilot fala com o client. */
  readonly #bridge: Promise<void>
  #bridgeLoaded = () => {}
  /** A tela das NUIs para a janela do fxpilot: o último quadro e quem espera o próximo. */
  #frame: { readonly id: number; readonly png: Buffer } | undefined
  #frames = 0
  readonly #watchers = new Set<() => void>()
  #casting = false
  #idle: NodeJS.Timeout | undefined
  /** Uma captura em curso põe a planta no fundo da página: os quadros dela não são da janela. */
  #shot: Promise<unknown> = Promise.resolve()
  #shooting = false
  /** Teclas do jogo que estão seguradas. */
  readonly #held = new Set<string>()

  private constructor(child: ChildProcess, socket: WebSocket, simulator: Simulator, client: Client) {
    this.#process = child
    this.#socket = socket
    this.#simulator = simulator
    this.#client = client
    this.#bridge = new Promise((resolve) => (this.#bridgeLoaded = resolve))
  }

  /** Espera a página da bridge, por até 10 s. */
  async ready(): Promise<void> {
    await Promise.race([this.#bridge, sleep(10_000)])
  }

  static async open(simulator: Simulator, client: Client, port: number, options: { browser: string; profile: string }): Promise<Screen> {
    await closeLeftover(port)
    // Perfil novo: um cache velho serviria a NUI de antes da edição.
    rmSync(options.profile, { recursive: true, force: true })
    mkdirSync(options.profile, { recursive: true })
    const child = spawn(
      options.browser,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${options.profile}`,
        `--window-size=${SIZE.width},${SIZE.height}`,
        // Como no CEF do FiveM: uma NUI fala com qualquer origem, e todas ficam no mesmo processo.
        '--disable-web-security',
        '--disable-site-isolation-trials',
        '--disable-features=IsolateOrigins,site-per-process,HttpsUpgrades,Translate,BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks',
        '--allow-running-insecure-content',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--disable-extensions',
        '--disable-sync',
        '--disable-component-update',
        '--hide-scrollbars',
        '--mute-audio',
        '--no-first-run',
        '--no-default-browser-check',
        '--force-device-scale-factor=1',
        // Aberto por um processo que nasceu do Explorer, o Edge se relança e este sai com código 0, como se
        // tivesse falhado. O mesmo ao tirar o privilégio de administrador.
        '--edge-skip-compat-layer-relaunch',
        '--do-not-de-elevate',
        // Só nos testes em contêiner, onde o Chromium roda como root e não aceita a sandbox.
        ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
        'about:blank',
      ],
      { stdio: 'ignore', windowsHide: true },
    )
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
      throw new Error(`o navegador do simulador não abriu (${options.browser}): ${failure ?? `sem DevTools na porta ${port} em 15 s`}`)
    }
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('não conectei no navegador do simulador')), { once: true })
    })
    const screen = new Screen(child, socket, simulator, client)
    socket.addEventListener('message', ({ data }) => screen.#receive(JSON.parse(String(data))))
    socket.addEventListener('close', () => screen.#closed())
    await screen.#start()
    return screen
  }

  async #start(): Promise<void> {
    await this.#call('Page.enable')
    await this.#call('Page.addScriptToEvaluateOnNewDocument', { source: FRAME_SCRIPT })
    await this.#dress()
    await this.#call('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    await this.#call('Page.navigate', { url: ROOT })
    for (let i = 0; i < 200; i++) {
      const { result } = (await this.#call('Runtime.evaluate', { expression: 'typeof __sim' })) as { result: { value: string } }
      if (result.value === 'function') break
      await sleep(20)
    }
    const nui = this.#client.manager.nui!
    const tell = (event: unknown) => {
      this.#simulator.touch()
      this.#queue.push(event)
      void this.#flush()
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

  /** JPEG (base64) da tela inteira: as NUIs sobre a planta. */
  shoot(): Promise<string> {
    const shot = this.#shot.then(async () => {
      this.#shooting = true
      try {
        await this.#call('Runtime.evaluate', { expression: '__scene(true)', awaitPromise: true })
        const { data } = (await this.#call('Page.captureScreenshot', { format: 'jpeg', quality: 70 })) as { data: string }
        return data
      } finally {
        await this.#call('Runtime.evaluate', { expression: '__scene(false)', awaitPromise: true }).catch(() => {})
        this.#shooting = false
      }
    })
    this.#shot = shot.catch(() => {})
    return shot
  }

  /** O quadro das NUIs depois do `since`, em PNG com transparência; undefined se nada mudou em `patience` ms. */
  async frame(since: number, patience: number): Promise<{ id: number; png: Buffer } | undefined> {
    clearTimeout(this.#idle)
    if (!this.#casting) {
      this.#casting = true
      await this.#call('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
    }
    // Um id de outra tela (o simulador reiniciou) não vale aqui.
    const news = () => this.#frame !== undefined && this.#frame.id !== since
    if (!news()) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          this.#watchers.delete(done)
          resolve()
        }
        const timer = setTimeout(done, patience)
        this.#watchers.add(done)
      })
    }
    clearTimeout(this.#idle)
    this.#idle = setTimeout(() => {
      if (this.#watchers.size > 0) return
      this.#casting = false
      this.#frame = undefined
      this.#call('Page.stopScreencast').catch(() => {})
    }, UNWATCHED)
    return news() ? this.#frame : undefined
  }

  /** O mouse e o teclado de quem testa: as teclas vão para o jogo, ou para a NUI que tem o foco. */
  async input(events: readonly InputEvent[]): Promise<void> {
    const nui = this.#client.manager.nui!
    const sent: Promise<unknown>[] = []
    for (const event of events) {
      if (event.type === 'release') this.#release()
      else if (event.type === 'text') {
        if (nui.focused) sent.push(this.#call('Input.insertText', { text: event.text }))
      } else if ('code' in event) {
        const down = event.type === 'keydown'
        // A tecla que abre a NUI (F5, por exemplo) é do jogo: a página só recebe as seguintes.
        const typing = nui.focused
        const key = gameKey(event.code)
        // A tecla solta sempre chega ao jogo: quem a segurava pode ter perdido o foco no meio.
        if (key !== undefined && event.repeat !== true && (!down || !nui.focused || nui.keepingInput)) {
          if (down) this.#held.add(key)
          else this.#held.delete(key)
          this.#simulator.key(this.#client, key, down)
        }
        if (typing && !RESERVED.test(`${event.modifiers & 3} ${event.code}`)) sent.push(this.#key(event, down))
      } else {
        nui.cursor = { x: Math.round(event.x), y: Math.round(event.y) }
        if (nui.cursorShown) sent.push(this.#mouse(event))
      }
    }
    this.#simulator.touch()
    await Promise.all(sent)
  }

  #key({ key, code, keyCode, modifiers, repeat }: Extract<InputEvent, { type: 'keydown' | 'keyup' }>, down: boolean): Promise<unknown> {
    // Alt (1) e Ctrl (2) juntos são o AltGr, que escreve.
    const shortcut = (modifiers & 3) !== 0 && (modifiers & 3) !== 3
    const text = key === 'Enter' ? '\r' : key.length === 1 && !shortcut ? key : undefined
    const command = (modifiers & 3) === 2 ? EDITS[key.toLowerCase()] : undefined
    return this.#call('Input.dispatchKeyEvent', {
      type: !down ? 'keyUp' : text === undefined ? 'rawKeyDown' : 'keyDown',
      key,
      code,
      modifiers,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      autoRepeat: repeat === true,
      ...(down && text !== undefined ? { text } : {}),
      ...(down && command !== undefined ? { commands: [command] } : {}),
    })
  }

  #mouse({ type, x, y, button = 0, buttons = 0, clicks = 1, dx = 0, dy = 0 }: Extract<InputEvent, { x: number }>): Promise<unknown> {
    const kind = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased', wheel: 'mouseWheel' }[type]
    return this.#call('Input.dispatchMouseEvent', {
      type: kind,
      x,
      y,
      buttons,
      ...(type === 'move' ? {} : type === 'wheel' ? { deltaX: dx, deltaY: dy } : { button: BUTTONS[button] ?? 'none', clickCount: clicks }),
    })
  }

  /** Solta o que estiver segurado: a janela perdeu o teclado. */
  #release(): void {
    for (const key of this.#held) this.#simulator.key(this.#client, key, false)
    this.#held.clear()
  }

  /** O tamanho da tela e só as NUIs, sem fundo: a janela do fxpilot as desenha por cima da planta dela. */
  async #dress(): Promise<void> {
    await this.#call('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 1, mobile: false })
    await this.#call('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  }

  #cast({ data, sessionId }: { data: string; sessionId: number }): void {
    this.#call('Page.screencastFrameAck', { sessionId }).catch(() => {})
    if (this.#shooting) return
    const png = Buffer.from(data, 'base64')
    // Outra conexão de DevTools que fecha (cada chamada do fxpilot pela linha de comando) desfaz o tamanho e a
    // transparência: a tela viria branca. Tipo de cor 6 é RGB com transparência.
    if (png[25] !== 6 || png.readUInt32BE(16) !== SIZE.width || png.readUInt32BE(20) !== SIZE.height) {
      this.#dress().catch(() => {})
      return
    }
    this.#frame = { id: ++this.#frames, png }
    for (const watcher of [...this.#watchers]) watcher()
  }

  /** JPEG (base64) do cenário simulado, sem a NUI. */
  async picture(): Promise<string> {
    const { result } = (await this.#call('Runtime.evaluate', {
      expression: '__picture()',
      awaitPromise: true,
      returnByValue: true,
    })) as { result: { value: string } }
    return result.value
  }

  close(): void {
    clearTimeout(this.#idle)
    this.#socket.close()
    this.#process.kill()
  }

  #closed(): void {
    for (const { reject } of this.#calls.values()) reject(new Error('o navegador do simulador fechou'))
    this.#calls.clear()
    for (const watcher of [...this.#watchers]) watcher()
  }

  #call(method: string, params: Params = {}): Promise<Params> {
    return new Promise((resolve, reject) => {
      if (this.#socket.readyState !== WebSocket.OPEN) return reject(new Error('o navegador do simulador fechou'))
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
    } else if (message.method === 'Page.screencastFrame') {
      this.#cast(message.params as unknown as { data: string; sessionId: number })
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
    if (url.host === 'cfx-nui-game') {
      if (url.pathname === '/ui/root.html') return void (await fulfill(200, HTML, page))
      if (url.pathname === '/ui/root.js') return void (await fulfill(200, SCRIPT, [plan, scene, root].join('\n').replaceAll('export function', 'function')))
      if (url.pathname === '/ui/world.json') {
        return void (await fulfill(200, [{ name: 'Content-Type', value: 'application/json' }], JSON.stringify({ ...this.#simulator.world(this.#client, RADIUS), scale: NEAR })))
      }
      if (url.pathname.endsWith('/jquery.js')) return void (await fulfill(200, SCRIPT, jquery))
      return void (await fulfill(404, [], ''))
    }
    const scheme = url.protocol.slice(0, -1)
    const nui = this.#client.manager.nui!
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
    await fulfill(response.status, response.headers.map(([name, value]) => ({ name, value })), response.body)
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
