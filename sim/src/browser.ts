import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import type { NuiFrame, NuiResponse } from '../engine/src/core/engine/index.ts'
import page from './page/game.html?raw'
import plan from './page/plan.js?raw'
import root from './page/root.js?raw'
import jquery from '../engine/src/dev/public/game/ui/jquery.js?raw'
import { type Client, type Simulator, sleep } from './simulator.ts'

/** A página raiz da NUI. No FiveM é nui://game/ui/root.html, esquema que só o navegador dele tem. */
export const ROOT = 'https://cfx-nui-game/ui/root.html'
const SIZE = { width: 1920, height: 1080 }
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
    await this.#call('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 1, mobile: false })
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
    this.#socket.close()
    this.#process.kill()
  }

  #closed(): void {
    for (const { reject } of this.#calls.values()) reject(new Error('o navegador do simulador fechou'))
    this.#calls.clear()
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
      if (url.pathname === '/ui/root.js') return void (await fulfill(200, SCRIPT, `${plan.replaceAll('export function', 'function')}\n${root}`))
      if (url.pathname === '/ui/world.json') {
        return void (await fulfill(200, [{ name: 'Content-Type', value: 'application/json' }], JSON.stringify(this.#simulator.world(this.#client, RADIUS))))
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
