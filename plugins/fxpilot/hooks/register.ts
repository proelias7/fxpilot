import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

// Desenhos do fxpilot: a pessoa desenha por cima do jogo (ou seleciona linhas de um log) e digita um recado; o daemon
// local entrega isso a uma conversa aberta, que pergunta por ele aqui e o envia como mensagem da pessoa. Com o fxmind
// 1.2.61 também instalado, os dois perguntam pela mesma conversa e o daemon entrega cada desenho uma vez só.

const TICK_MS = 1000
export const SCAN_MS = 10_000
const POLL_TIMEOUT_MS = 2000
const RESULT_TIMEOUT_MS = 5000
const FINISH_TIMEOUT_MS = 1000
const TITLE_CHARS = 60
export const EMPTY_NOTE = 'Look at what I marked on the game screen.'

type Daemon = { url: string; token: string; dirs: string[] }
type Drawing = { id: string; player: number; note: string; path: string }
/** O que o daemon mandou: um desenho, ou o texto já pronto de um trecho de log. */
type Message = { id: string; text: string; image?: string }

/** No estado da sessão, para sobreviver a um reload: o último prompt da pessoa e as imagens entregues. */
const state = atom({ plugin: 'fxpilot', key: 'drawings' } as const, { activeAt: 0, paths: [] as readonly string[] })

let loop: 'start' | 'draw' | null = null
let timer: { cancel: () => void } | undefined
let ticking = false
let scannedAt: number | undefined
let daemons: Daemon[] = []
/** Daemons que não responderam: ficam de fora até a próxima leitura da pasta de descoberta. */
const failed = new Set<string>()
let sessionTitle = ''

/** Barras normais, sem a barra final, minúsculas: como pastas e caminhos são comparados. */
const norm = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** Se a conversa em `cwds` é do daemon: uma pasta dela é, está dentro ou contém uma das dele. A raiz de um disco, `/` e
 * a pasta do usuário contêm coisa demais para valer por conter. */
export function sameProject(cwds: readonly string[], dirs: readonly string[], home: string): boolean {
  return cwds.map(norm).some(cwd => {
    const broad = cwd === '' || /^[a-z]:$/.test(cwd) || cwd === norm(home)
    return dirs.map(norm).some(dir => dir !== '' && (cwd === dir || cwd.startsWith(`${dir}/`) || (!broad && dir.startsWith(`${cwd}/`))))
  })
}

/** O daemon de um arquivo de descoberta, só se escuta nesta máquina. */
export function parseDaemon(text: string): Daemon | undefined {
  try {
    const d = JSON.parse(text) as { url?: unknown; token?: unknown; server_dir?: unknown; config_dir?: unknown }
    if (typeof d.url !== 'string' || typeof d.token !== 'string') return undefined
    const url = d.url.replace(/\/+$/, '')
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/i.test(url)) return undefined
    return { url, token: d.token, dirs: [d.server_dir, d.config_dir].filter((x): x is string => typeof x === 'string' && x !== '') }
  } catch {
    return undefined
  }
}

export function drawingPrompt(d: Drawing): string {
  return `${d.note.trim() || EMPTY_NOTE}\n\n[Sent from fxpilot: my drawing over the game screen (player ${d.player}) is in the image "${d.path}". Read it before answering. The marks are mine, not part of the game.]`
}

/** Só imagem local: o Read dela é liberado sem perguntar, então nada além disso (nem caminho de rede) passa. */
function parseDrawing(value: unknown): Drawing | undefined {
  const m = value as { id?: unknown; player?: unknown; note?: unknown; path?: unknown } | null | undefined
  if (!m || typeof m.id !== 'string' || typeof m.path !== 'string') return undefined
  if (!/\.(jpe?g|png|webp)$/i.test(m.path) || /["\r\n]/.test(m.path) || /^[\\/]{2}/.test(m.path)) return undefined
  return { id: m.id, path: m.path, player: typeof m.player === 'number' ? m.player : 1, note: typeof m.note === 'string' ? m.note : '' }
}

function parseMessage(value: unknown): Message | undefined {
  const m = value as { id?: unknown; kind?: unknown; text?: unknown } | null | undefined
  if (m?.kind === 'log') return typeof m.id === 'string' && typeof m.text === 'string' && m.text !== '' ? { id: m.id, text: m.text } : undefined
  const drawing = parseDrawing(value)
  return drawing && { id: drawing.id, text: drawingPrompt(drawing), image: drawing.path }
}

async function homeDir($: EngineInterface): Promise<string> {
  return ((await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '').replace(/\\/g, '/').replace(/\/+$/, '')
}

async function scan($: EngineInterface, home: string): Promise<Daemon[]> {
  const dir = `${home}/.fxpilot/daemons`
  // Sem a pasta, não há fxpilot.
  if (!(await $.fs.exists(dir))) return []
  const found: Daemon[] = []
  for (const entry of await $.fs.list(dir)) {
    if (!entry.name.endsWith('.json')) continue
    const daemon = parseDaemon(String(await $.fs.read(`${dir}/${entry.name}`).catch(() => '')))
    if (daemon) found.push(daemon)
  }
  return found
}

async function post($: EngineInterface, daemon: Daemon, path: string, body: unknown, timeoutMs: number) {
  return $.http.fetch(`${daemon.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fxpilot-token': daemon.token },
    body: JSON.stringify(body),
    timeoutMs,
    redirect: 'manual',
  })
}

/** O desenho ou log entra como mensagem da pessoa, no turno em curso se houver; o daemon fica sabendo do resultado. */
async function deliver($: EngineInterface, daemon: Daemon, message: Message) {
  const path = message.image === undefined ? undefined : norm(message.image)
  if (path !== undefined) await update($, state, s => ({ ...s, paths: [...s.paths.filter(p => p !== path), path] }))
  let delivered = false
  try {
    const sent = await $.prompt.submit({ text: message.text, asUser: true, wait: false })
    delivered = sent.drop === undefined
  } catch {
    delivered = false
  }
  if (!delivered) {
    if (path !== undefined) await update($, state, s => ({ ...s, paths: s.paths.filter(p => p !== path) }))
    const what = path === undefined ? 'message' : 'drawing'
    $.ui.toast(`fxpilot: your ${what} did not get into the chat. The agent can still read it with user_drawing.`)
  }
  await post($, daemon, '/agent/result', { id: message.id, delivered }, RESULT_TIMEOUT_MS).catch(() => undefined)
}

async function poll($: EngineInterface, daemon: Daemon, body: unknown) {
  try {
    const res = await post($, daemon, '/agent/poll', body, POLL_TIMEOUT_MS)
    if (res.status !== 200) throw new Error(`status ${res.status}`)
    const message = parseMessage((JSON.parse(res.text) as { message?: unknown }).message)
    // Sem await: o envio pode demorar, e as consultas continuam enquanto isso.
    if (message) void deliver($, daemon, message).catch(() => undefined)
  } catch {
    failed.add(daemon.url)
  }
}

/** Se há alguém vendo a conversa. O app do Claude no computador roda o motor sem superfície nenhuma, então
 * `surfaces()` sozinho o confunde com um `claude -p`: vale também quem abriu o processo. CLAUDECODE vem de um
 * `claude` aberto por dentro de outra conversa (um agente ou script), que herda o entrypoint do app. */
async function attended($: EngineInterface): Promise<boolean> {
  if ((await $.session.surfaces()).length) return true
  return (await $.env.get('CLAUDE_CODE_ENTRYPOINT')) === 'claude-desktop' && !(await $.env.get('CLAUDECODE'))
}

async function tick($: EngineInterface) {
  if (ticking) return
  ticking = true
  try {
    // Um `claude -p` nunca recebe mensagem.
    if (!(await attended($))) return
    const now = await $.clock.now()
    const home = await homeDir($)
    if (!home) return
    if (scannedAt === undefined || now - scannedAt >= SCAN_MS) {
      scannedAt = now
      failed.clear()
      daemons = await scan($, home)
    }
    if (!daemons.length) return
    const cwd = await $.session.cwd()
    const cwds = [cwd, await $.session.root().catch(() => cwd)]
    const mine = daemons.filter(d => !failed.has(d.url) && sameProject(cwds, d.dirs, home))
    if (!mine.length) return
    const folder = cwd.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ?? ''
    let { activeAt } = await read($, state)
    // Carregado sem session.start e nada digitado ainda: vale o momento em que foi visto.
    if (!activeAt) {
      activeAt = now
      await update($, state, s => ({ ...s, activeAt: now }))
    }
    const body = { session: await $.session.id(), title: (sessionTitle || folder).slice(0, TITLE_CHARS), active_at: activeAt, logs: true }
    await Promise.all(mine.map(d => poll($, d, body)))
  } catch {
    // Nunca chega à pessoa, nem ao log a cada segundo.
  } finally {
    ticking = false
  }
}

/** O daemon conhece esta conversa como agente pelo mesmo id da sessão: avisado de que ela acabou, ele fecha mais cedo a
 * janela que ela abriu. */
async function finish($: EngineInterface, session: string) {
  try {
    const known = daemons.length ? daemons : await scan($, await homeDir($))
    await Promise.all(known.map(d => post($, d, '/agent/finish', { agent: session }, FINISH_TIMEOUT_MS).catch(() => undefined)))
  } catch {
    // Sem o aviso, o daemon espera os 10 minutos.
  }
}

/** Um laço por carga (o reload para os timers antigos). Só o session.start troca um laço, o iniciado pelo desenho da
 * faixa, que pode acabar junto com o pedido dele. */
function startLoop($: EngineInterface, from: 'start' | 'draw') {
  if (loop === 'start' || loop === from) return
  loop = from
  timer?.cancel()
  timer = $.clock.every(TICK_MS, () => void tick($))
}

async function touch($: EngineInterface) {
  const now = await $.clock.now()
  await update($, state, s => ({ ...s, activeAt: now }))
}

export const register: Register = on => {
  loop = null
  timer = undefined
  ticking = false
  scannedAt = undefined
  daemons = []
  failed.clear()
  sessionTitle = ''

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    startLoop($, 'start')
    await touch($).catch(() => undefined)
    return result
  })

  // Um reload pode não trazer session.start: o desenho da faixa acima do prompt também inicia o laço.
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    startLoop($, 'draw')
    return next(e)
  })

  // Só o que a pessoa envia conta como último uso da conversa.
  on('prompt.submit', async ($, e, next) => {
    const kind = e.origin.kind
    if (kind === 'composer' || kind === 'bridge' || kind === 'sdk') await touch($).catch(() => undefined)
    return next(e)
  })

  on('classic.SessionStart', ($, e, next) => {
    sessionTitle = e.session_title ?? sessionTitle
    return next(e)
  })

  on('classic.UserPromptSubmit', ($, e, next) => {
    sessionTitle = e.session_title ?? sessionTitle
    return next(e)
  })

  // Com trabalho em segundo plano ou um despertar marcado, a conversa só está em pausa.
  on('classic.Stop', async ($, e, next) => {
    if (!e.background_tasks?.length && !e.session_crons?.length) await finish($, await $.session.id())
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // `unload`: só o plugin saiu, a conversa segue.
    if (e.reason !== 'unload') await finish($, e.sessionId)
    return next(e)
  })

  // Ler um desenho entregue não pergunta nada, mesmo fora do projeto. Só a pergunta padrão do motor é trocada: um deny,
  // uma regra da pessoa ou a pergunta de um hook continuam valendo.
  on('tool.check', { tool: 'Read' }, async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision !== 'ask' || verdict.rule !== undefined || verdict.hook !== undefined || verdict.setting !== undefined) return verdict
    if (e.ceiling !== undefined && e.ceiling !== 'allow') return verdict
    const path = (e.input as { file_path?: unknown } | null)?.file_path
    if (typeof path !== 'string' || !(await read($, state)).paths.includes(norm(path))) return verdict
    return { decision: 'allow' as const, reason: 'A drawing the person sent from fxpilot' }
  })
}
