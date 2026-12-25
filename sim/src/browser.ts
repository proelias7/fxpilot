import type { NuiFrame, NuiResponse } from '../engine/src/core/engine/index.ts'
import built from './page/built.js?raw'
import duis from './page/duis.js?raw'
import figure from './page/figure.js?raw'
import page from './page/game.html?raw'
import ground from './page/ground.js?raw'
import hud from './page/hud.js?raw'
import markers from './page/markers.js?raw'
import pictures from './page/pictures.js?raw'
import plan from './page/plan.js?raw'
import planes from './page/planes.js?raw'
import props from './page/props.js?raw'
import radar from './page/radar.js?raw'
import root from './page/root.js?raw'
import scene from './page/scene.js?raw'
import tiles from './page/tiles.js?raw'
import unseen from './page/unseen.js?raw'
import weapon from './page/weapon.js?raw'
import icons from '../engine/src/dev/ui/map-icons.ts?script'
import jquery from '../engine/src/dev/public/game/ui/jquery.js?raw'
import { BRIDGE, type Feed, hosted } from './feed.ts'
import { FreeCam } from './freecam.ts'
import { LOADING } from './game/loading.ts'
import { gameKey } from './keys.ts'
import { reader } from './aside.ts'
import { type Shot, staged } from './look.ts'
import { type Client, type Simulator, sleep } from './simulator.ts'
import { clothes, props as models } from './props.ts'
import { turns } from './turns.ts'
import { type Browser, type Page, ROOT, SCREEN as SIZE } from './window.ts'

/** As resources cuja NUI carregou calada na tela de algum player (root.js). */
export const silent = new Set<string>()

/** Metros à volta do player cujas paredes a página desenha: no mapa, e pela câmera, com folga para ele andar antes de pedir outras. */
const [WHOLE, BARE] = [200, 125]
/** Sem a janela do fxpilot perguntando pela tela por este tempo, a página para de desenhar o mundo. */
export const UNWATCHED = 3000
/**
 * Depois de uma carga grande (a entrada, um mapa), o navegador guarda para si a memória que as páginas largaram. A limpeza a
 * devolve, mas para a tela por uns 100 ms: ela espera este tempo em ms sem ninguém usar a tela, e só se repete bem depois.
 */
const [QUIET, AGAIN] = [10_000, 300_000]

/** Quanto a página espera o mundo mudar antes de perguntar de novo, em ms. */
const PATIENCE = 1000

const HTML = [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }]
/** O que a thread de leitura manda já comprimido (sim/src/aside.ts). */
const PACKED = [{ name: 'Content-Type', value: 'application/octet-stream' }, { name: 'X-Packed', value: '1' }]
const SCRIPT = [{ name: 'Content-Type', value: 'application/javascript; charset=utf-8' }]
const JSON_TYPE = [{ name: 'Content-Type', value: 'application/json' }]
const SCRIPTS: Record<string, string> = {
  'built.js': built, 'duis.js': duis, 'figure.js': figure, 'ground.js': ground, 'hud.js': hud, 'icons.js': icons, 'markers.js': markers, 'pictures.js': pictures, 'plan.js': plan, 'planes.js': planes, 'props.js': props, 'radar.js': radar, 'root.js': root, 'scene.js': scene, 'tiles.js': tiles, 'unseen.js': unseen, 'weapon.js': weapon,
}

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
    window.__pace = 1000 / 30
    window.__turn = (${turns})(window, native)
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
  // A tecla e o clique do agente, com a página emprestando as NUIs na câmera livre (__lend, em root.js).
  const lent = () => (window.top.__lent?.() ? { lent: true } : {})
  // Com o mouse preso, o Ctrl espera um instante antes de ir para o jogo: se o Alt vier junto, é o atalho que solta o mouse (root.js), e o player não agacha.
  let ctrl
  const pressCtrl = () => {
    clearTimeout(ctrl)
    ctrl = undefined
    tell({ type: 'keydown', code: 'ControlLeft' })
  }
  const chord = (type, { code, ctrlKey, altKey }) => {
    if (code === 'ControlLeft' && type === 'keyup' && ctrl !== undefined) {
      pressCtrl()
      setTimeout(() => tell({ type, code }), 60)
      return true
    }
    if (type === 'keyup' || !window.top.document.pointerLockElement) return false
    if (code === 'ControlLeft' && !altKey) ctrl = setTimeout(pressCtrl, 150)
    else if (code === 'AltLeft' && ctrlKey) {
      clearTimeout(ctrl)
      ctrl = undefined
    } else return code === 'ControlLeft'
    return true
  }
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(type, (event) => {
      if (!event.isTrusted || event.repeat) return
      // O F8 é do console do jogo: nem as interfaces nem os scripts o veem.
      if (event.code === 'F8') {
        event.stopImmediatePropagation()
        event.preventDefault()
        if (type === 'keydown') window.top.__console()
      } else if (!chord(type, event) && (type === 'keyup' || !window.top.__typing?.())) tell({ type, code: event.code, ...lent() })
    }, true)
  }
  // Atalhos do navegador (F5 recarrega, Ctrl+P imprime) não existem na NUI do jogo; os de edição ficam.
  window.addEventListener('keydown', (event) => {
    if (/^F\\d+$/.test(event.key) || (event.ctrlKey && !event.altKey && !/^[azyxcv]$/i.test(event.key) && event.key.length === 1)) event.preventDefault()
  })
  // Uma página de CreateDui é uma textura (duis.js): nenhum clique de verdade chega a ela, só os que o script manda.
  if (window.name.startsWith('dui:') && window.parent === window.top) {
    let solid = false
    const opaque = (element) => {
      if (!element) return false
      const { backgroundColor, backgroundImage } = getComputedStyle(element)
      return backgroundImage !== 'none' || !/^transparent$|, 0(\\.\\d+)?\\)$/.test(backgroundColor)
    }
    const look = () => {
      const now = opaque(document.body) || opaque(document.documentElement)
      if (now !== solid) window.top.postMessage({ __solid: (solid = now) }, '*')
    }
    window.addEventListener('load', () => {
      look()
      // O estilo pode vir de um script, ou mudar com uma mensagem.
      setInterval(look, 500)
    })
    let pressed
    const at = { clientX: 0, clientY: 0 }
    const make = (Event, type, target, more) => target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, composed: true, view: window, ...at, ...more }))
    const mouse = ({ type, button, x, y }) => {
      if (type !== 'wheel') Object.assign(at, { clientX: x, clientY: y })
      const target = document.elementFromPoint(at.clientX, at.clientY) ?? document.documentElement
      if (type === 'wheel') {
        // No jogo os valores crescem para cima e para a esquerda.
        const [deltaX, deltaY] = [-x, -y]
        if (!make(WheelEvent, 'wheel', target, { deltaX, deltaY })) return
        let moved = target
        while (moved.parentElement && moved.scrollHeight <= moved.clientHeight) moved = moved.parentElement
        return moved.scrollBy(deltaX, deltaY)
      }
      const which = { left: 0, middle: 1, right: 2 }[button] ?? 0
      const more = { button: which, buttons: type === 'down' ? [1, 4, 2][which] : 0 }
      make(PointerEvent, 'pointer' + type, target, { ...more, pointerId: 1, isPrimary: true, pointerType: 'mouse' })
      make(MouseEvent, 'mouse' + type, target, more)
      if (type === 'down') {
        pressed = target
        target.closest('input, textarea, select, button, [tabindex]')?.focus()
      } else if (type === 'up' && pressed === target) which === 0 ? make(MouseEvent, 'click', target, more) : which === 2 && make(MouseEvent, 'contextmenu', target, more)
    }
    window.addEventListener('message', (event) => {
      if (event.source !== window.top || event.data?.__mouse === undefined) return
      event.stopImmediatePropagation()
      mouse(event.data.__mouse)
    }, true)
  } else if (window.parent !== window && window.parent === window.top) {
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
    // Com SetNuiFocusKeepInput os botões também são do jogo. Quem decide é o #heard.
    for (const [type, key] of [['mousedown', 'keydown'], ['mouseup', 'keyup']]) {
      window.addEventListener(type, (event) => event.isTrusted && event.button < 3 && tell({ type: key, code: ['MouseLeft', 'MouseMiddle', 'MouseRight'][event.button], ...lent() }), true)
    }
  }
})()`

/** O que as páginas contam por window.__fxpilot. */
type Told =
  /** `lent`: do agente, enquanto a câmera livre empresta o teclado e o mouse às NUIs. */
  | { readonly type: 'keydown' | 'keyup'; readonly code: string; readonly lent?: boolean }
  | { readonly type: 'cursor'; readonly x: number; readonly y: number }
  | { readonly type: 'view'; readonly view: View }
  /** Um clique no mapa: põe ali o destino do jogo, ou o tira se já estava a menos de `near` metros. */
  | { readonly type: 'waypoint'; readonly x: number; readonly y: number; readonly near: number }
  /** Um comando do console do F8. */
  | { readonly type: 'command'; readonly line: string }
  /** Quantos quadros por segundo a tela passou a desenhar. */
  | { readonly type: 'pace'; readonly fps: number }
  /** Uma NUI que ninguém usou saiu da memória. */
  | { readonly type: 'silent'; readonly name: string }
  /** A loading screen do servidor já carregou e está à vista. */
  | { readonly type: 'covered' }
  /** Quantos quadros por segundo a tela mediu. */
  | { readonly type: 'measured'; readonly fps: number }
  | { readonly type: 'mouse'; readonly mouse: Mouse }
  /** O mouse, que estava preso na tela, foi solto sem ela pedir. */
  | { readonly type: 'escaped' }
  | { readonly type: 'look'; readonly right: number; readonly down: number; readonly zoom: number }

/** O mouse na tela: solto, preso por ela, ou à espera de uma interface fechar para ser preso de novo. */
type Mouse = 'free' | 'held' | 'waiting'

/** O que a janela do fxpilot escolheu ver (sim/src/page/root.js). */
export interface View {
  readonly interfaces: boolean
  readonly follow: boolean
  /** A câmera solta do player (freecam.ts). */
  readonly free: boolean
}

export interface ScreenOptions {
  /** De qual player é a tela: ela diz isso num canto. */
  readonly player: number
  /** De onde vêm os quadros do mapa desenhado: o endereço do daemon e a chave dele. */
  readonly map: { readonly url: string; readonly token: string }
  /** O que os scripts já mandaram às páginas, e o que ainda vão mandar. */
  readonly feed: Feed
  /** A tela fechou sem ninguém pedir. */
  readonly onLost: () => void
}

type Params = Record<string, unknown>

/**
 * A tela de um client: as NUIs dele num Chromium de verdade, sobre o mundo em volta do player. No Windows ela é uma
 * janela que o fxpilot põe no palco, e quem testa usa a mesma página que o agente alcança pelo DevTools.
 */
export class Screen {
  readonly #page: Page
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
  #view: View = { interfaces: true, follow: true, free: false }
  /** A câmera livre, enquanto quem olha está nela, e quando ela voou pela última vez. */
  #free: FreeCam | undefined
  #flown = 0
  #mouse: Mouse = 'free'
  #fps: number | undefined
  /** A janela tem o teclado: quem testa está jogando nela. */
  #playing = false
  /** Quando a página contou um ESC pela última vez. */
  #escape = -Infinity
  #watched: NodeJS.Timeout | undefined
  /** A próxima limpeza da memória das páginas. */
  #cleaning: NodeJS.Timeout | undefined
  /** As NUIs que já chamaram os scripts. */
  readonly #heardFrom = new Set<string>()
  /** O último mundo que a página recebeu na volta dela, e o número da volta. */
  #sent = ''
  #turn = 0
  /** Teclas do jogo que estão seguradas. */
  readonly #held = new Set<string>()

  private constructor(page: Page, socket: WebSocket, simulator: Simulator, client: Client, options: ScreenOptions) {
    this.#page = page
    this.#socket = socket
    this.#simulator = simulator
    this.#client = client
    this.#options = options
    this.#bridge = new Promise((resolve) => (this.#bridgeLoaded = resolve))
    page.onFocus = (focused) => {
      this.#playing = focused
      // Sem o teclado ninguém solta as teclas: o player não fica andando sozinho.
      if (!focused) {
        this.#release()
        this.#tell({ type: 'away' })
      }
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

  static async open(simulator: Simulator, client: Client, browser: Browser, options: ScreenOptions): Promise<Screen> {
    const page = await browser.open(options.player)
    try {
      return await Screen.#join(page, simulator, client, options)
    } catch (error) {
      await page.close()
      throw error
    }
  }

  static async #join(page: Page, simulator: Simulator, client: Client, options: ScreenOptions): Promise<Screen> {
    const socket = new WebSocket(page.socket)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('não conectei na tela do emulador')), { once: true })
    })
    const screen = new Screen(page, socket, simulator, client, options)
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
    if (this.#page.window === undefined) await this.#call('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 1, mobile: false })
    await this.#intercept()
    // O fxpilot acha a página de cada player pelo número no endereço (Config::nui_root).
    await this.#call('Page.navigate', { url: `${ROOT}?player=${this.#options.player}` })
    for (let i = 0; i < 200; i++) {
      const { result } = (await this.#call('Runtime.evaluate', { expression: 'typeof __sim' })) as { result: { value: string } }
      if (result.value === 'function') break
      await sleep(20)
    }
    this.#tell({ type: 'player', number: this.#options.player })
    const nui = this.#client.manager.nui!
    this.#options.feed.pour((event) => {
      this.#simulator.touch()
      this.#tell(event)
    })
    // Uma tela que abre no meio do jogo pode encontrar uma NUI já com o mouse.
    this.#tell({ type: 'cursor', on: nui.focused && nui.cursorShown })
    // Uma NUI que abre com a tecla de andar segurada não deixa o player andando.
    nui.onFocus.connect((focus, cursor) => {
      this.#simulator.touch()
      this.#tell({ type: 'cursor', on: focus && cursor })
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

  /** Alguém usou a tela: a limpeza espera ela ficar quieta. */
  #stir(after = QUIET): void {
    clearTimeout(this.#cleaning)
    if (this.#closing) return
    this.#cleaning = setTimeout(() => {
      // Andando com a tecla segurada nenhuma tecla nova chega.
      if (this.#held.size > 0) return this.#stir()
      void this.#call('HeapProfiler.collectGarbage').catch(() => {})
      this.#stir(AGAIN)
    }, after).unref()
  }

  /** Uma NUI que carregou calada: a dos próximos players só carrega quando for usada, até a resource reiniciar. */
  #silent(name: string): void {
    const resource = [...this.#simulator.engine.server.resources].find((resource) => resource.name === name)
    if (resource === undefined || silent.has(name)) return
    silent.add(name)
    // Sem devolver o resultado: um `false` impediria a resource de parar.
    resource.onStop.connect(() => void silent.delete(name))
  }

  /** Uma NUI chamou os scripts: ela não é das caladas. */
  #asked(headers: Record<string, string>): void {
    const from = headers.Origin ?? headers.origin ?? headers.Referer ?? headers.referer ?? ''
    const frame = this.#client.manager.nui!.frames.find(({ url }) => URL.canParse(hosted(url)) && from.startsWith(new URL(hosted(url)).origin))
    if (frame === undefined || this.#heardFrom.has(frame.resource)) return
    this.#heardFrom.add(frame.resource)
    this.#tell({ type: 'asked', name: frame.resource })
  }

  /** Uma coisa para a página raiz fazer (`__sim`, em sim/src/page/root.js). */
  #tell(event: unknown): void {
    if (this.#closing) return
    this.#queue.push(event)
    void this.#flush()
  }

  /** O que a janela do fxpilot mostra desta tela. Enquanto ela pergunta, a página desenha o mundo ao vivo. */
  look(): { window: number | null; playing: boolean; loading: boolean; mouse: Mouse; fps: number | undefined; view: View } {
    if (this.#watched === undefined) this.#tell({ type: 'watch', on: true })
    clearTimeout(this.#watched)
    this.#watched = setTimeout(() => {
      this.#watched = undefined
      this.#tell({ type: 'watch', on: false })
    }, UNWATCHED)
    return { window: this.#page.window ?? null, playing: this.#playing, loading: this.#client.loading.open, mouse: this.#mouse, fps: this.#fps, view: { ...this.#view, follow: this.#view.follow && !this.#client.body.pause.open, free: this.#view.free && !this.#client.body.pause.open } }
  }

  /** Uma escolha dos botões da janela do fxpilot. */
  choose(view: Record<string, unknown>): void {
    // O som é da janela: a página não fica sabendo, para os scripts não notarem.
    const { muted, control, ...rest } = view
    if (typeof muted === 'boolean') this.#page.mute(muted)
    if (rest.follow === true || rest.free === true) this.#client.body.pause.open = false
    if (Object.keys(rest).length > 0) this.#tell({ ...rest, type: 'view' })
    // O navegador só prende o mouse a pedido de quem usa a página, e o clique foi na barra da janela: ele vale aqui.
    if (typeof control === 'boolean') void this.#call('Runtime.evaluate', { expression: `__control(${control})`, userGesture: true }).catch(() => {})
  }

  /** JPEG (base64) da tela inteira: as NUIs sobre o mundo ou, sem `interfaces`, só o cenário. */
  shoot(interfaces = true): Promise<{ data: string; note: string }> {
    return this.#alone(async () => {
      const note = (await this.#run(`__shoot(true, ${interfaces})`)) as string
      try {
        const { data } = (await this.#call('Page.captureScreenshot', { format: 'jpeg', quality: 70 })) as { data: string }
        return { data, note }
      } finally {
        await this.#run('__shoot(false)').catch(() => {})
      }
    })
  }

  /** As fotos do agente por outras câmeras, desenhadas fora da tela: a de quem está olhando não muda. */
  film(shots: readonly Shot[]): Promise<{ label: string; data: string; note: string }[]> {
    return this.#alone(async () => {
      const taken = []
      for (const shot of shots) {
        const image = (await this.#run(`__film(${JSON.stringify(staged(this.#simulator, this.#client, shot))})`)) as { data: string; note: string }
        taken.push({ label: shot.label, ...image })
      }
      return taken
    })
  }

  #alone<T>(run: () => Promise<T>): Promise<T> {
    const shot = this.#shot.then(run)
    this.#shot = shot.catch(() => {})
    return shot
  }

  /** O que uma página contou: uma tecla, onde está o mouse, para onde ele girou a câmera ou como ficou a vista. */
  #heard(told: Told): void {
    // Notícias da própria página, e não alguém a usando.
    if (told.type === 'measured') return void (this.#fps = told.fps)
    if (told.type === 'mouse') return void (this.#mouse = told.mouse)
    const nui = this.#client.manager.nui!
    this.#stir()
    if (told.type === 'view') {
      // O que o jogo tinha segurado solta: dali em diante as teclas são da câmera.
      if (told.view.free && !this.#view.free) this.#release()
      if (!told.view.free) this.#free = undefined
      this.#view = told.view
    } else if (told.type === 'silent') this.#silent(told.name)
    else if (told.type === 'pace') this.#simulator.pace(this.#client, Math.max(30, Math.min(60, told.fps)))
    else if (told.type === 'covered') this.#covered()
    else if (told.type === 'escaped') void this.#escaped()
    else if (told.type === 'command') void this.#simulator.typed(this.#client, told.line).then((lines) => this.#tell({ type: 'said', lines }))
    else if (told.type === 'look') {
      if (this.#view.free) this.#camera().look(told.right, told.down, told.zoom)
      else this.#client.body.scene.look(told.right, told.down, told.zoom)
    }
    else if (told.type === 'waypoint') {
      const { blips } = this.#client.manager.world!
      const old = blips.waypoint
      if (old !== undefined && Math.hypot(old.x - told.x, old.y - told.y) < told.near) blips.remove(old)
      else blips.setWaypoint(told.x, told.y)
    } else if (told.type === 'cursor') nui.cursor = { x: Math.round(told.x), y: Math.round(told.y) }
    else {
      const key = gameKey(told.code)
      const down = told.type === 'keydown'
      if (down && key === 'ESCAPE') this.#escape = performance.now()
      // Mesmo emprestada às NUIs, uma tecla que solta não fica segurada na câmera.
      if (!down && key !== undefined) this.#free?.key(key, false)
      // Voando, o teclado é da câmera: o jogo e as NUIs não o veem.
      if (this.#view.free && !this.#client.body.pause.open && !told.lent && !this.#client.loading.open) {
        if (down && (key === 'ESCAPE' || key === 'P')) this.choose({ follow: true })
        else if (down && key !== undefined) this.#camera().key(key, true)
        return
      }
      // Com uma NUI em foco a tecla é só dela; já a solta sempre chega ao jogo, que pode ter visto quando apertou.
      if (key === undefined || (down && (this.#client.loading.open || (nui.focused && !nui.keepingInput)))) return
      // O mapa aberto pelos botões da janela não é o menu de pausa, mas a tecla também volta dele para o player.
      if (down && (key === 'ESCAPE' || key === 'P') && !this.#view.follow && !this.#client.body.pause.open) return this.choose({ follow: true })
      if (down) this.#held.add(key)
      else this.#held.delete(key)
      this.#simulator.key(this.#client, key, down)
    }
  }

  /**
   * O navegador soltou o mouse. Se a janela ainda tem o teclado, foi com o ESC, que ele não conta à página: o jogo o
   * recebe daqui. Se foi para outra janela, a notícia disso pode chegar um pouco depois.
   */
  async #escaped(): Promise<void> {
    await sleep(120)
    if (!this.#playing || performance.now() - this.#escape < 400) return
    this.#heard({ type: 'keydown', code: 'Escape' })
    await sleep(60)
    this.#heard({ type: 'keyup', code: 'Escape' })
  }

  /** A câmera livre, que solta de onde a vista está se quem olha ainda não a tinha. */
  #camera(): FreeCam {
    if (this.#free === undefined) {
      this.#free = new FreeCam(this.#client.body.scene.camera)
      this.#flown = performance.now()
    }
    return this.#free
  }

  /** O mundo para a página desenhar. Os textos presos a um lugar dele caem conforme a vista dela. */
  #world(query: URLSearchParams): unknown {
    const { drawn, scene } = this.#client.body
    scene.above = query.has('above')
    const scale = Number(query.get('scale'))
    if (scale > 0) drawn.scale = Math.max(4, Math.min(100, scale))
    // Uma leitura que sobrou de quando a vista era livre não traz a câmera de volta.
    if (!query.has('free') || !this.#view.free) return this.#simulator.world(this.#client)
    const free = this.#camera()
    const now = performance.now()
    const { map } = this.#simulator
    // Pelo relógio de verdade: ela voa igual com o do jogo adiantado.
    const floor = free.advance((now - this.#flown) / 1000, (x, y, z) => (map.empty ? undefined : map.ground(x, y, z)), scene.ground(free.camera))
    this.#flown = now
    const world = this.#simulator.world(this.#client, { camera: free.camera, floor, free: true })
    // Os textos presos à tela foram postos para a câmera do player.
    return { ...world, drawn: { ...world.drawn, hud: world.drawn.hud.filter(({ at }) => at !== undefined) } }
  }

  /**
   * O mundo para a volta da página (`watch`, em root.js), ou vazio se está como ela já o tem. Com tudo parado ela pede para
   * esperar a mudança: o navegador inteiro dorme, em vez de receber e ler o mesmo mundo 60 vezes por segundo.
   */
  async #news(query: URLSearchParams): Promise<string> {
    if (!query.has('turn')) return JSON.stringify(this.#world(query))
    const turn = ++this.#turn
    const until = query.get('turn') === 'still' ? performance.now() + PATIENCE : 0
    for (;;) {
      const world = JSON.stringify(this.#world(query))
      if (world !== this.#sent) return (this.#sent = world)
      if (performance.now() >= until) return ''
      await sleep(this.#client.profile.frame)
      // Outra volta começou, com outra vista: esta não vale mais.
      if (turn !== this.#turn || this.#closing) return ''
    }
  }

  /** Solta o que estiver segurado: a janela perdeu o teclado. */
  #release(): void {
    for (const key of this.#held) this.#simulator.key(this.#client, key, false)
    this.#held.clear()
    this.#free?.release()
  }

  async close(): Promise<void> {
    this.#closing = true
    clearTimeout(this.#watched)
    clearTimeout(this.#cleaning)
    this.#socket.close()
    await this.#page.close()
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
      if (url.startsWith(`https://cfx-nui-${BRIDGE}/`)) this.#bridgeLoaded()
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
      if (file === 'world.json') return void (await fulfill(200, JSON_TYPE, await this.#news(url.searchParams)))
      const bytes = (read: Uint8Array | undefined) => fulfill(read === undefined ? 404 : 200, PACKED, read ?? '')
      if (file.startsWith('prop/')) return void (await bytes(await reader.read('shape', models.shapeOrder(Number.parseInt(file.slice(5), 10)))))
      if (file.startsWith('wear/')) {
        const order = clothes.order(decodeURIComponent(file))
        return void (await bytes(order && (await reader.read('worn', order))))
      }
      if (file.startsWith('paint/')) {
        const key = decodeURIComponent(file.slice(6))
        const order = key.startsWith('wear/') ? clothes.paintOrder(key) : models.paintOrder(key)
        return void (await bytes(order && (await reader.read('paint', order))))
      }
      if (file === 'plan.json') {
        const [x, y, feet] = ['x', 'y', 'feet'].map((name) => Number(url.searchParams.get(name)))
        const whole = url.searchParams.has('whole')
        return void (await bytes(await reader.read('plan', this.#simulator.map.planOrder(x!, y!, feet!, whole ? WHOLE : BARE, whole), true)))
      }
      if (file === 'built.json') {
        const [x, y, z, margin] = ['x', 'y', 'z', 'margin'].map((name) => Number(url.searchParams.get(name)))
        return void (await fulfill(200, JSON_TYPE, JSON.stringify(this.#simulator.around(x!, y!, z!, margin!))))
      }
      if (file === 'radar-mask') {
        const { mask } = this.#client.body.radar
        const size = mask === undefined ? '' : `${mask.width}x${mask.height}`
        return void (await fulfill(mask === undefined ? 404 : 200, [{ name: 'Content-Type', value: 'application/octet-stream' }, { name: 'X-Size', value: size }], mask?.alpha ?? ''))
      }
      if (file.startsWith('picture/')) {
        const picture = this.#client.body.drawn.pictures.read(decodeURIComponent(file.slice(8)))
        const size = picture?.size === undefined ? [] : [{ name: 'X-Size', value: picture.size.join('x') }, { name: 'X-Format', value: picture.format ?? 'rgba' }]
        return void (await fulfill(picture === undefined ? 404 : 200, [{ name: 'Content-Type', value: 'application/octet-stream' }, ...size], picture?.bytes ?? ''))
      }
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
      this.#asked(request.headers)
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

const TEXT = /^(text\/|application\/(javascript|json|xml)|image\/svg)/

function withoutScheme(response: NuiResponse): NuiResponse {
  const type = response.headers.find(([name]) => name === 'content-type')?.[1] ?? ''
  if (!TEXT.test(type)) return response
  const bytes = Buffer.from(response.body.buffer, response.body.byteOffset, response.body.length)
  if (!bytes.includes('nui://')) return response
  return { ...response, body: Buffer.from(hosted(bytes.toString('utf8'))) }
}
