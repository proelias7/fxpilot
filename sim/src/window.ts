import { type ChildProcess, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { SCREEN } from './drawn.ts'

/** O programa que mostra a página de um player, já com o DevTools na porta pedida. */
export interface Shell {
  readonly process: ChildProcess
  /** Número da janela, para o fxpilot a pôr no palco dele. Um navegador sem janela não tem. */
  readonly window?: number
  /** Avisa quando a janela ganha e perde o teclado. */
  onFocus: (focused: boolean) => void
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

/**
 * A janela que a própria interface do fxpilot sabe abrir (ui/src-tauri/src/screen.rs): quem testa clica e digita
 * nela direto. O WebView2 é o Edge que já vem com o Windows.
 */
export async function openWindow(app: string, port: number, profile: string): Promise<Shell> {
  // As três do fim são as que o WebView2 já desliga por padrão. Sem a da oclusão, a página para de desenhar fora do palco.
  const off = ['CalculateNativeWinOcclusion', 'msWebOOUI', 'msPdfOOUI', 'msSmartScreenProtection']
  const child = spawn(app, ['--screen', profile, ...flags(port, off)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const lines = createInterface(child.stdout)
  let complaint = ''
  child.stderr.on('data', (data) => (complaint = `${complaint}${data}`.slice(-500)))
  // Fechada, a janela não lê mais a entrada.
  child.stdin.on('error', () => {})
  const window = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('não abriu em 20 s')), 20_000)
    const fail = (error: Error) => {
      clearTimeout(timer)
      reject(error)
    }
    child.once('error', fail)
    child.once('exit', (code) => fail(new Error(complaint.trim() || `saiu com código ${code}`)))
    lines.once('line', (line) => {
      clearTimeout(timer)
      resolve((JSON.parse(line) as { window: number }).window)
    })
  }).catch((error: unknown) => {
    child.kill()
    throw error
  })
  const shell: Shell = { process: child, window, onFocus: () => {} }
  lines.on('line', (line) => shell.onFocus((JSON.parse(line) as { focused: boolean }).focused))
  return shell
}

/** Um Chromium sem janela: o agente usa as interfaces do mesmo jeito, mas não há o que mostrar no fxpilot. */
export function openHeadless(browser: string, port: number, profile: string): Shell {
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
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  )
  return { process: child, onFocus: () => {} }
}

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
