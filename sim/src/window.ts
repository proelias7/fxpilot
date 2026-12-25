import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

/** Quanto do mundo a tela mostra: a planta tem 1920 x 1080, com o player no meio. */
export const SCREEN = { width: 1920, height: 1080 }
/** A página raiz da NUI, com `?player=N` no fim. No FiveM é nui://game/ui/root.html, esquema que só o navegador dele tem. */
export const ROOT = 'https://cfx-nui-game/ui/root.html'
/** Uma página recém-aberta, antes de ir para a raiz: o nome dela diz de quem é. */
const BLANK = 'about:blank#'

/** A página de um player no navegador de todos eles. */
export interface Page {
  /** O DevTools dela. */
  readonly socket: string
  /** Número da janela, para o fxpilot a pôr no palco dele. Um navegador sem janela não tem. */
  readonly window?: number
  /** Avisa quando a janela ganha e perde o teclado. */
  onFocus: (focused: boolean) => void
  /** Cala a tela; os scripts seguem achando que tocou. */
  mute(muted: boolean): void
  /** Fecha a página; o navegador sai com a última. */
  close(): Promise<void>
}

/** O programa que mostra as páginas, com o DevTools de todas numa porta só. */
interface Shell {
  readonly process: ChildProcess
  open(name: string): Promise<Page>
}

/** Como no CEF do FiveM: uma NUI fala com qualquer origem, e todas ficam no mesmo processo. */
const OFF = ['IsolateOrigins', 'site-per-process', 'HttpsUpgrades', 'Translate', 'BlockInsecurePrivateNetworkRequests', 'LocalNetworkAccessChecks']

const flags = (port: number, off: readonly string[]) => [
  `--remote-debugging-port=${port}`,
  '--disable-web-security',
  '--disable-site-isolation-trials',
  `--disable-features=${[...OFF, ...off].join(',')}`,
  '--allow-running-insecure-content',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
]

type Target = { readonly type: string; readonly url: string; readonly webSocketDebuggerUrl: string }
const ask = async (port: number, path: string): Promise<unknown> => (await fetch(`http://127.0.0.1:${port}/json/${path}`, { signal: AbortSignal.timeout(2000) })).json()

/**
 * As janelas que a própria interface do fxpilot sabe abrir (ui/src-tauri/src/screen.rs): quem testa clica e digita
 * nelas direto. O WebView2 é o Edge que já vem com o Windows. Um processo só cuida das telas de todos os players.
 */
async function openWindows(app: string, port: number, profile: string): Promise<Shell> {
  // As três do fim são as que o WebView2 já desliga por padrão. Sem a da oclusão, a página para de desenhar fora do palco.
  const off = ['CalculateNativeWinOcclusion', 'msWebOOUI', 'msPdfOOUI', 'msSmartScreenProtection']
  const child = spawn(app, ['--screens', profile, ...flags(port, off)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let complaint = ''
  child.stderr.on('data', (data) => (complaint = `${complaint}${data}`.slice(-500)))
  // Fechada, ela não lê mais a entrada.
  child.stdin.on('error', () => {})
  const waiting = new Map<string, { resolve: (window: number) => void; reject: (error: Error) => void }>()
  const pages = new Map<string, Page>()
  const gone = (error: Error) => {
    for (const { reject } of waiting.values()) reject(error)
    waiting.clear()
  }
  child.once('error', gone)
  child.once('exit', (code) => gone(new Error(complaint.trim() || `saiu com código ${code}`)))
  createInterface(child.stdout).on('line', (line) => {
    const { page, window, error, focused } = JSON.parse(line) as { page: string; window?: number; error?: string; focused?: boolean }
    if (focused !== undefined) return pages.get(page)?.onFocus(focused)
    if (window !== undefined) waiting.get(page)?.resolve(window)
    else waiting.get(page)?.reject(new Error(error))
    waiting.delete(page)
  })
  await new Promise<void>((resolve, reject) => child.once('spawn', resolve).once('error', reject))
  return {
    process: child,
    async open(name) {
      const window = await new Promise<number>((resolve, reject) => {
        waiting.set(name, { resolve, reject })
        // A partida do servidor prende esta thread: a resposta pode ter chegado e ainda não ter sido lida.
        setTimeout(() => setImmediate(() => reject(new Error('não abriu em 20 s'))), 20_000).unref()
        child.stdin.write(`open ${name} ${BLANK}${name}\n`)
      })
      let target: Target | undefined
      for (let i = 0; i < 300 && target === undefined; i++) {
        target = ((await ask(port, 'list').catch(() => [])) as Target[]).find(({ url }) => url === `${BLANK}${name}`)
        if (target === undefined) await sleep(50)
      }
      if (target === undefined) throw new Error(`sem DevTools na porta ${port} em 15 s`)
      const page: Page = {
        socket: target.webSocketDebuggerUrl,
        window,
        onFocus: () => {},
        mute: (muted) => void child.stdin.write(`mute ${name} ${muted ? 'on' : 'off'}\n`),
        async close() {
          pages.delete(name)
          child.stdin.write(`close ${name}\n`)
        },
      }
      pages.set(name, page)
      return page
    },
  }
}

/** Um Chromium sem janela: o agente usa as interfaces do mesmo jeito, mas não há o que mostrar no fxpilot. */
async function openHeadless(browser: string, port: number, profile: string): Promise<Shell> {
  const child = spawn(
    browser,
    [
      '--headless=new',
      ...flags(port, []),
      `--user-data-dir=${profile}`,
      `--window-size=${SCREEN.width},${SCREEN.height}`,
      '--disable-extensions',
      '--disable-sync',
      '--disable-component-update',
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
      `${BLANK}fxpilot`,
    ],
    { stdio: 'ignore', windowsHide: true },
  )
  let failure: string | undefined
  child.once('error', (error) => (failure = error.message))
  child.once('exit', (code) => (failure ??= `saiu com código ${code}`))
  let url: string | undefined
  for (let i = 0; i < 300 && url === undefined && failure === undefined; i++) {
    await sleep(50)
    url = ((await ask(port, 'version').catch(() => undefined)) as { webSocketDebuggerUrl: string } | undefined)?.webSocketDebuggerUrl
  }
  if (url === undefined) {
    child.kill()
    throw new Error(`a tela não abriu (${browser}): ${failure ?? `sem DevTools na porta ${port} em 15 s`}`)
  }
  const socket = new WebSocket(url)
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })
    socket.addEventListener('error', () => reject(new Error('não conectei no navegador das telas')), { once: true })
  })
  type Reply = { id?: number; result?: Record<string, string>; error?: { message: string } }
  const calls = new Map<number, (reply: Reply) => void>()
  let id = 0
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(String(data)) as Reply
    calls.get(reply.id ?? 0)?.(reply)
    calls.delete(reply.id ?? 0)
  })
  socket.addEventListener('close', () => {
    for (const answer of calls.values()) answer({ error: { message: 'o navegador das telas fechou' } })
    calls.clear()
  })
  const call = (method: string, params: object) =>
    new Promise<Record<string, string>>((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(new Error('o navegador das telas fechou'))
      calls.set(++id, ({ result, error }) => (error === undefined ? resolve(result ?? {}) : reject(new Error(error.message))))
      socket.send(JSON.stringify({ id, method, params }))
    })
  return {
    process: child,
    async open(name) {
      // Um contexto por player é uma sessão à parte, com os próprios cookies e armazenamento.
      const { browserContextId } = await call('Target.createBrowserContext', {})
      const { targetId } = await call('Target.createTarget', { url: `${BLANK}${name}`, browserContextId, ...SCREEN })
      return {
        socket: `ws://127.0.0.1:${port}/devtools/page/${targetId}`,
        onFocus: () => {},
        // Este navegador já abre mudo (--mute-audio).
        mute: () => {},
        close: async () => void (await call('Target.disposeBrowserContext', { browserContextId }).catch(() => {})),
      }
    },
  }
}

/**
 * O navegador de quem não tem a janela do fxpilot. No Windows só o que a config apontar: ali as telas abrem dentro do
 * fxpilot, e ninguém espera ver o Edge dele aberto por um teste.
 */
export function findBrowser(configured: string | undefined): string {
  const chosen = [configured, process.env.FXPILOT_BROWSER]
  const installed = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
  const windows = process.platform === 'win32'
  const found = [...chosen, ...(windows ? [] : installed)].find((path) => path !== undefined && path !== '' && existsSync(path))
  if (found !== undefined) return found
  if (windows) throw new Error('as telas do emulador abrem pelo fxpilot-ui.exe, que não está junto do fxpilot.exe. O antivírus pode tê-lo apagado: restaure-o da quarentena ou baixe o fxpilot de novo')
  throw new Error('não achei Chrome nem Chromium; aponte um em sim.browser no fxpilot.toml')
}

/** Fecha o navegador que um simulador encerrado à força deixou na porta; o de qualquer outro programa fica. */
export async function closeLeftover(port: number): Promise<void> {
  let targets
  try {
    targets = (await ask(port, 'list')) as Target[]
  } catch {
    return
  }
  if (!targets.some(({ url }) => url.startsWith(ROOT) || url.startsWith(BLANK))) throw new Error(`a porta ${port} (sim.devtools) já é de outro programa`)
  const { webSocketDebuggerUrl } = (await ask(port, 'version')) as { webSocketDebuggerUrl: string }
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
      await ask(port, 'version')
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

export interface BrowserOptions {
  /** O fxpilot-ui, que sabe abrir as telas em janelas dele. */
  readonly app?: string | undefined
  readonly browser?: string | undefined
  readonly port: number
  readonly profile: string
  readonly warn: (text: string) => void
}

/**
 * O navegador das telas: um só para todos os players, com uma página e uma sessão para cada um. Um navegador por
 * player repetia seis processos e uns 400 MB em cada. Abre com o primeiro player e fecha com o último.
 */
export class Browser {
  readonly #options: BrowserOptions
  #shell: Promise<Shell> | undefined
  /** As janelas não abrem nesta máquina: as telas vão para o navegador que a config aponta. */
  #headless: boolean
  /** O navegador de antes, até soltar a porta. */
  #ending: Promise<void> = Promise.resolve()
  /** Páginas abertas ou abrindo. */
  #pages = 0
  #opened = 0
  /** A página de quem ainda vai entrar. */
  #early: { readonly player: number; readonly page: Promise<Page> } | undefined

  constructor(options: BrowserOptions) {
    this.#options = options
    this.#headless = options.app === undefined
  }

  /**
   * Já abre a página de um player que vai entrar assim que o servidor subir: a janela leva segundos, e o servidor também.
   * Espera só o pedido sair, porque a partida do servidor ocupa esta thread.
   */
  async prepare(player: number): Promise<void> {
    const page = this.#open(player)
    // O erro é de quem a pedir.
    page.catch(() => {})
    this.#early = { player, page }
    await Promise.race([this.#shell?.catch(() => {}), sleep(1000)])
    await sleep(0)
  }

  open(player: number): Promise<Page> {
    const early = this.#early
    if (early?.player !== player) return this.#open(player)
    this.#early = undefined
    return early.page
  }

  /** O emulador está parando: fecha a página que ninguém chegou a usar. */
  async close(): Promise<void> {
    const early = this.#early
    this.#early = undefined
    await early?.page.then((page) => page.close(), () => {})
  }

  async #open(player: number): Promise<Page> {
    this.#pages++
    let left = false
    const leave = async () => {
      if (left) return
      left = true
      if (--this.#pages === 0) await this.#end()
    }
    try {
      // Quem sai e volta é uma página nova: a de antes pode ainda estar fechando.
      const page = await this.#page(`${player}-${++this.#opened}`)
      const close = page.close.bind(page)
      page.close = async () => {
        if (!left) await close()
        await leave()
      }
      return page
    } catch (error) {
      await leave()
      throw error
    }
  }

  async #page(name: string): Promise<Page> {
    const shell = this.#running()
    try {
      return await (await shell).open(name)
    } catch (error) {
      const { app, browser, warn } = this.#options
      if (this.#headless) throw error
      const { message } = error as Error
      if (!browser) throw new Error(`a tela do emulador não abriu dentro do fxpilot (${app}): ${message}`)
      warn(`the interfaces have no window here (${message}); using ${browser} without one`)
      await this.#end()
      this.#headless = true
      return await (await this.#running()).open(name)
    }
  }

  #running(): Promise<Shell> {
    if (this.#shell !== undefined) return this.#shell
    const shell = this.#start()
    this.#shell = shell
    // Se ele cair ou não abrir, o próximo player abre outro.
    const gone = () => {
      if (this.#shell === shell) this.#shell = undefined
    }
    shell.then(({ process }) => process.once('exit', gone), gone)
    return shell
  }

  async #start(): Promise<Shell> {
    const { app, browser, port, profile } = this.#options
    await this.#ending
    await closeLeftover(port)
    return this.#headless ? openHeadless(findBrowser(browser), port, freshProfile(profile)) : openWindows(app!, port, freshProfile(profile))
  }

  /** O último player saiu, ou o emulador está parando. */
  #end(): Promise<void> {
    const running = this.#shell
    this.#shell = undefined
    this.#ending = this.#stop(running)
    return this.#ending
  }

  async #stop(running: Promise<Shell> | undefined): Promise<void> {
    const shell = await running?.catch(() => undefined)
    if (shell === undefined) return
    const { port } = this.#options
    // Sem janela, o processo aberto pode ser só um lançador: quem fecha o navegador inteiro é ele mesmo.
    if (this.#headless) await closeLeftover(port).catch(() => {})
    shell.process.kill()
    // Quem atende a porta é outro processo, que sai um pouco depois: quem entrasse agora a acharia ocupada.
    for (let i = 0; i < 60 && (await ask(port, 'version').then(() => true, () => false)); i++) await sleep(50)
  }
}
