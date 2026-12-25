import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isMainThread } from 'node:worker_threads'

import { work } from './aside.ts'
import { Screen, UNWATCHED } from './browser.ts'
import { type Assets, type Client, Simulator, type SimulatorOptions } from './simulator.ts'
import { Browser, closeLeftover } from './window.ts'
import { Wire } from './wire.ts'

/** O que o fxpilot manda pela entrada padrão, numa linha de JSON. */
interface Settings extends Omit<SimulatorOptions, 'port' | 'keep'> {
  /** IP e porta do servidor simulado. */
  readonly listen: string
  /** Porta do DevTools das telas: uma página por player, no mesmo navegador. */
  readonly devtools: number
  /** O fxpilot-ui, que abre as telas em janelas; sem ele, um navegador sem janela. */
  readonly app?: string
  readonly browser?: string
  /** Endereço do daemon do fxpilot, de onde vem o mapa desenhado. */
  readonly daemon: string
  /** Pasta para o perfil do navegador. */
  readonly work: string
  /** O player que vai entrar assim que o servidor subir. */
  readonly joining?: number
}

const module = (name: string) => WebAssembly.compile(readFileSync(new URL(name, import.meta.url)))

/** A entrada continua aberta depois da primeira linha: é o fim dela que avisa que o fxpilot morreu. */
function firstLine(): Promise<string> {
  return new Promise((resolve) => {
    const exit = () => process.exit(0)
    let text = ''
    const read = (chunk: Buffer) => {
      text += chunk.toString('utf8')
      const end = text.indexOf('\n')
      if (end === -1) return
      process.stdin.off('data', read).off('end', exit)
      resolve(text.slice(0, end))
    }
    process.stdin.on('data', read).once('end', exit)
  })
}

// As threads de ajuda abrem este mesmo arquivo: fazem a parte delas e saem.
if (!isMainThread) {
  await work()
  process.exit()
}

// O que não foi configurado vem como null; aqui dentro é undefined.
const settings = JSON.parse(await firstLine(), (_key, value: unknown) => value ?? undefined) as Settings
const [host, port] = settings.listen.split(':') as [string, string]
const [cfxlua, quickjs, sqlite] = await Promise.all([module('cfxlua.wasm'), module('quickjs.wasm'), module('sqlite3.wasm')])
const assets: Assets = { cfxlua, quickjs, sqlite }
// Porta de outro programa: o erro fica para quem conectar nela.
await closeLeftover(settings.devtools).catch(() => {})
/** Avisos de antes de haver um simulador para os guardar. */
const early: string[] = []
let warn = (text: string) => void early.push(text)
const browser = new Browser({
  app: settings.app,
  browser: settings.browser,
  port: settings.devtools,
  profile: join(settings.work, 'browser'),
  warn: (text) => warn(text),
})
if (settings.joining !== undefined) await browser.prepare(settings.joining)
const simulator = await Simulator.start({ ...settings, port: Number(port), keep: join(settings.work, 'players.json') }, assets).catch(async (error: unknown) => {
  // Sem servidor ninguém entra: a janela que já estava abrindo não pode sobrar.
  await Promise.race([browser.close(), sleep(3000)])
  throw error
})
warn = (text) => void simulator.notes.push({ channel: 'screen', text })
early.forEach(warn)
const screens = new Map<number, Screen>()
/** Quando a janela do fxpilot perguntou por cada player, mesmo antes de ele ter uma tela. */
const asked = new Map<number, number>()
/** Conexões em curso: dois pedidos ao mesmo tempo entram uma vez só. */
const joining = new Map<number, Promise<unknown>>()

async function enter(player: number): Promise<unknown> {
  if (!(player >= 1 && player <= settings.players)) throw new Error(`player inválido: ${player}`)
  if (simulator.clients.has(player) && screens.has(player)) return { ok: true, already: true }
  const started = performance.now()
  const opening: Promise<Screen>[] = []
  const open = (client: Client) => {
    const screen = Screen.open(simulator, client, browser, {
      player,
      map: { url: `http://${settings.daemon}`, token: settings.token },
      onLost: () => {
        simulator.notes.push({ channel: 'screen', text: `the screen of player ${player} closed, so the player left` })
        leave(player)
      },
    })
    // Pode falhar antes de o player terminar de entrar: sem quem a ouça, a falha derrubaria o simulador.
    screen.then((opened) => {
      // Já no palco, com a loading screen, enquanto o player entra.
      screens.set(player, opened)
      if (performance.now() - (asked.get(player) ?? -Infinity) < UNWATCHED) opened.look()
    }, () => {})
    opening.push(screen)
  }
  try {
    await simulator.connect(player, open, async () => (await opening[0])!.load())
  } catch (error) {
    // Quem não entrou não fica com o navegador aberto.
    await opening[0]?.then((screen) => screen.close(), () => {})
    screens.delete(player)
    throw error
  }
  const screen = await opening[0]!.catch((error: unknown) => {
    // Sem tela não há player: a próxima tentativa começa do zero.
    simulator.disconnect(player)
    throw error
  })
  await screen.ready()
  return { ok: true, ms: Math.round(performance.now() - started) }
}

function leave(player: number): unknown {
  void screens.get(player)?.close()
  screens.delete(player)
  return { ok: simulator.disconnect(player) }
}

let stopping = false

function shutdown(): void {
  if (stopping) return
  stopping = true
  const closed = Promise.all([browser.close(), ...[...screens.values()].map((screen) => screen.close())])
  simulator.stop()
  wire.close()
  void Promise.race([closed, sleep(3000)]).then(() => process.exit(0))
}

const wire = new Wire(
  simulator,
  {
    status: () => ({
      ready: true,
      crash: simulator.crash ?? null,
      players: [...simulator.clients.keys()],
      clock_ms: Math.round(simulator.engine.clock.now),
      skipped_ms: Math.round(simulator.skipped),
      start: { ...simulator.started, seedErrors: simulator.started.seedErrors.slice(0, 20) },
      notes: simulator.notes.cursor,
      map: { files: simulator.map.report.files.length, unreadable: simulator.map.unreadable, triangles: simulator.map.report.triangles, ms: simulator.map.report.ms },
      memory_mb: Math.round(process.memoryUsage().rss / 1048576),
    }),
    connect: (player, fresh) => {
      const running = joining.get(player)
      if (running !== undefined) return running
      const renewed = async () => {
        if (!(player > 1 && player <= settings.players)) throw new Error(`conta nova é para os players de 2 a ${settings.players}`)
        if (simulator.clients.has(player)) leave(player)
        await simulator.renew(player)
        return enter(player)
      }
      const joined = (fresh ? renewed() : enter(player)).finally(() => joining.delete(player))
      joining.set(player, joined)
      return joined
    },
    disconnect: leave,
    screen: (player) => screens.get(player),
    look: (player) => {
      asked.set(player, performance.now())
      return screens.get(player)?.look()
    },
    shutdown,
  },
  settings.token,
)
await wire.listen(host, Number(port))
// O fxpilot espera esta linha; se ele morrer, a entrada fecha e o simulador vai junto.
process.stdout.write(`${JSON.stringify({ ready: true, ...simulator.started })}\n`)
process.stdin.on('end', shutdown).on('close', shutdown).resume()
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
