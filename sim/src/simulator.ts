import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import {
  Engine,
  fetchHttpClient,
  type HttpClient,
  licenseOf,
  MemoryFileSystem,
  type NuiRequest,
  type NuiResponse,
  type Player,
  type ResourceManager,
  sqliteDatabase,
} from '../engine/src/core/engine/index.ts'
import { INT32_MIN } from '../engine/src/core/hook.ts'
import { normalizePath } from '../engine/src/core/engine/glob.ts'
import { LuaFatalError } from '../engine/src/core/lua/index.ts'
import { LineOutput, type OutputLine } from '../engine/src/runner/output.ts'
import { aside, type Portable, reader } from './aside.ts'
import { Database } from './database.ts'
import type { DatabaseClient } from '../engine/src/core/db/client.ts'
import { Keeper } from './keep.ts'
import { ignoreCase, ServerFiles } from './files.ts'
import { GameMap, hasMaps } from './geometry/map.ts'
import { findMask } from './geometry/textures.ts'
import { carryColors, type Entry, Log } from './log.ts'
import { clips } from './clips.ts'
import { parseGameBuild } from '../engine/src/core/engine/constraints.ts'
import { ENFORCED, gameBuildOf } from './build.ts'
import { clothes, props } from './props.ts'
import { Off } from './off.ts'
import { Skip } from './skip.ts'
import { Tables } from './tables.ts'
import { BRIDGE } from './feed.ts'
import { Trace } from './trace.ts'
import { Loading } from './game/loading.ts'
import { Field } from './game/field.ts'
import { ServerNatives } from './game/server.ts'
import { learnWeapons, weaponMetas } from './game/arsenal.ts'
import { learnVehicles, ModelNames, scriptWords, vehicleMetas } from './models.ts'
import { before } from './natives.ts'
import { Outfits } from './outfits.ts'
import { performanceReport, type Source } from './performance.ts'
import { Profile } from './profile.ts'
import { watchFocus } from './look.ts'
import type { Scene } from './scene.ts'
import { Body, describeWorld } from './world.ts'

const FRAME = 1000 / 60
/** O quadro dos clients enquanto o relógio é adiantado. */
const SKIP_FRAME = 100
/** O quadro mais longo de um pulo que não cabe no prazo, em ms, e quanto tempo real ele tenta levar. */
const SKIP_SLOWEST = 1000
const SKIP_TARGET = 40_000
/**
 * Limpeza completa da memória do Node. A de um client está quase toda fora do que ele conta, e sem pedir ela ficaria
 * muito tempo ocupada; subir as resources também deixa a dele com o dobro do tamanho. Leva uns 100 ms.
 */
const clean = (() => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as (options: { type: 'major'; execution: 'sync'; flavor: 'last-resort' }) => void
  return () => gc({ type: 'major', execution: 'sync', flavor: 'last-resort' })
})()
/** Quanto o relógio pode ficar para trás antes de desistir de alcançar a hora real. */
const MAX_LAG = 250
/** De quanto em quanto tempo, em ms, se procura que colisão está perto de cada player. */
const SCOUT = 200
/** E de quanto em quanto tempo a colisão que ninguém usa mais sai da memória, em ms. */
const TIDY = 10_000
/** Quanto tempo de máquina cada rajada do relógio acelerado usa antes de devolver a vez à NUI e à rede. */
const BURST = 8
/** Sem movimento da NUI, da rede ou do banco por este tempo real, o relógio pode acelerar. */
const QUIET = { walk: 0, wait: 400 } as const
/** Por quanto tempo real se espera uma ação antes de o relógio acelerar: a que responde no mesmo frame não o adianta. */
const PROMPT = 50
/** Tempo do servidor antes de o primeiro player entrar: os scripts usam os primeiros frames para se registrar. */
const STARTUP = 1000
/** Quanto tempo real um `refresh` espera pelos mapas lidos de novo antes de responder. */
const MAPS = 8000

/** Quanto tempo do servidor um player espera na fila antes de a conexão ser dada como presa. */
const MAX_JOIN = 180_000
/** Quantos ticks do servidor, ao fechar, para os scripts gravarem quem saiu. */
const FAREWELL = 10
/** Quanto as resources de um player esperam, no máximo, a loading screen aparecer, em ms. */
const COVER = 8000

export interface Assets {
  readonly cfxlua: WebAssembly.Module
  readonly quickjs: WebAssembly.Module
  readonly sqlite: WebAssembly.Module
}

export interface SimulatorOptions {
  /** Pasta do servidor, a que tem `resources`. */
  readonly dir: string
  /** Cfg do servidor, a partir de `dir`. */
  readonly cfg: string
  /** Argumentos do FXServer: valem os `+set` e `+exec`. */
  readonly args: readonly string[]
  /** Só estas resources (e as dependências delas) sobem. Vazio: as do cfg. */
  readonly only: readonly string[]
  /** Se os scripts do servidor podem fazer pedidos HTTP de verdade. */
  readonly http: boolean
  /** Dump SQL que enche o banco na partida. */
  readonly seed: string | undefined
  /** Por que o banco simulado está sem a cópia do real. */
  readonly seedProblem: string | undefined
  /** Cria, só na memória, as tabelas que os scripts usam e o banco não tem. */
  readonly createTables: boolean
  /** Os do player de verdade, para o simulado achar os personagens dele no banco. Vazio: um player novo. */
  readonly identifiers: readonly string[]
  /** Quantos players cabem. */
  readonly players: number
  /** Onde ficam guardados as contas e os personagens dos players de teste, entre um início e outro. */
  readonly keep: string
  /** Onde fica guardado o que foi parado na lista de resources da janela. */
  readonly off: string
  readonly map: boolean
  /** A pasta com os corpos freemode que o usuário exportou do jogo dele. */
  readonly peds: string
  /** A pasta com as animações que ele exportou do jogo dele. */
  readonly anims: string
  /** Arquivos da resource agent_bridge, por nome. */
  readonly bridge: Readonly<Record<string, string>>
  readonly token: string
  readonly port: number
}

export interface Client {
  readonly number: number
  readonly manager: ResourceManager
  readonly player: Player
  readonly log: Log
  readonly body: Body
  readonly loading: Loading
  readonly profile: Profile
  /** As resources com o foco da NUI, a de cima primeiro. */
  readonly focus: () => readonly string[]
}

/** O que build.mjs acrescenta ao motor. */
interface Added {
  /** Recebe a partida das resources de um client, no lugar do próximo tick dele. */
  beforeStart: ((run: () => void) => void) | undefined
  /** O nome do processo do client na saída do motor. */
  readonly process: string
  /** De quantos em quantos ms o client roda um quadro. */
  pace(interval: number): void
  /** Para de rodar um client que saiu, e larga a memória dele. */
  leave(): void
}

type Pace = keyof typeof QUIET

/** O que um cartão da tela de conexão (deferrals.presentCard) diz a quem entra. */
function cardText(json: string | undefined): string | undefined {
  if (json === undefined) return undefined
  const said: string[] = []
  try {
    JSON.parse(json, (key, value: unknown) => {
      if ((key === 'text' || key === 'title') && typeof value === 'string' && value.trim() !== '') said.push(value.trim())
      return value
    })
  } catch {
    return undefined
  }
  return said.length === 0 ? undefined : `o servidor mostrou um cartão e parou nele: ${said.join(' | ')}`
}

const nameOf = (number: number) => (number === 1 ? 'Agente' : `Agente ${number}`)

/**
 * O player 1 é a pessoa da config, com um inventado de cada tipo que falte. Os outros são sempre contas novas, com os mesmos
 * tipos: com a do 1, ele veria os personagens dele, e o mesmo personagem nos dois derruba um.
 */
function identifiersOf(number: number, real: readonly string[]): string[] {
  const kind = (identifier: string) => identifier.split(':')[0]!
  const kinds = new Set(real.map(kind))
  const license = licenseOf(nameOf(number))
  const always = [license, `steam:11000010000000${number}`, `discord:10000000000000000${number}`]
  const others = [license.replace('license', 'license2'), `fivem:${90000000 + number}`]
  if (number === 1) return [...real.filter((identifier) => kind(identifier) !== 'ip'), ...always.filter((identifier) => !kinds.has(kind(identifier))), 'ip:127.0.0.1']
  return [...always, ...others.filter((identifier) => kinds.has(kind(identifier))), 'ip:127.0.0.1']
}

/**
 * O servidor e os clients simulados, vivos entre uma chamada e outra. O relógio anda com a hora real;
 * enquanto o agente espera algo do jogo (andar, Wait, wait_until) e nada de fora está em curso, ele
 * corre tão rápido quanto a máquina deixa.
 */
export class Simulator {
  readonly engine: Engine
  readonly map = new GameMap()
  /** Os mapas das resources já foram lidos. */
  mapped: Promise<void> = Promise.resolve()
  readonly database: Database
  readonly keeper: Keeper
  readonly tables: Tables
  readonly serverLog: Log
  /** O que o simulador finge: natives que não fazem nada aqui e o que elas devolvem. */
  readonly notes: Log
  readonly started: { resources: number; ms: number; seedErrors: string[]; readonly created: string[] }
  readonly #options: SimulatorOptions
  readonly #files: ServerFiles
  readonly #clients = new Map<number, Client>()
  readonly #outfits = new Outfits()
  #models: ModelNames | undefined
  readonly #natives: ServerNatives
  readonly #field: Field
  readonly #clientLogs = new Map<string, Log>()
  readonly #profile: Profile
  /** O texto dos scripts citados no relatório de desempenho, relido depois de um tempo. */
  readonly #sources = new Map<string, { at: number; found: ReturnType<Source> }>()
  /** O que o servidor espera de fora: respostas HTTP e o banco abrindo. */
  readonly #pending: Set<Promise<unknown>>
  readonly #waits = new Map<symbol, { pace: Pace; since: number }>()
  /** Quem entrou como conta nova: não ganha personagem pronto até o próximo início. */
  readonly #renewed = new Set<number>()
  #touched = 0
  #real = 0
  #scouted = 0
  #tidied = 0
  /** As pastas das resources iniciadas na última vez que #carry olhou. */
  #carried: readonly string[] = []
  /** E elas mesmas, para saber a cada quadro se alguma subiu ou parou. */
  #running: ReadonlySet<unknown> = new Set()
  #timer: NodeJS.Timeout | NodeJS.Immediate | undefined
  #stopped = false
  readonly #skip: Skip
  readonly #off: Off
  /** O banco como os scripts o veem, e a conexão dele sem a gravação. */
  readonly #scripts: Scripts
  /** Só existe enquanto se grava (ou há o que ler). */
  #trace: Trace | undefined
  /** Tempo simulado que passou além do real. */
  skipped = 0
  crash: string | undefined

  private constructor(engine: Engine, parts: Parts, options: SimulatorOptions) {
    this.engine = engine
    this.database = parts.database
    this.keeper = parts.keeper
    const tables = parts.tables
    this.tables = tables
    this.started = {
      resources: 0,
      ms: 0,
      seedErrors: [],
      // Um getter: o env_status vê também o que for criado depois da partida.
      get created() {
        return tables.created
      },
    }
    this.serverLog = parts.serverLog
    this.notes = parts.notes
    this.#clientLogs = parts.clientLogs
    this.#pending = parts.pending
    this.#files = parts.files
    this.#options = options
    this.#skip = parts.skip
    this.#off = parts.off
    this.#scripts = parts.scripts
    this.#profile = this.#watch(engine.server)
    this.#field = new Field(engine.server, () => [...this.#clients.values()].map(({ manager, player, body }) => ({ manager, netId: player.netId, combat: body.combat })), () => engine.clock.now)
    this.#natives = new ServerNatives(engine.server, () => [...this.#clients.values()].map(({ manager, player }) => ({ manager, netId: player.netId })))
  }

  static async start(options: SimulatorOptions, assets: Assets): Promise<Simulator> {
    const begin = performance.now()
    ignoreCase()
    // A bridge do simulador é a da memória; a cópia instalada para o jogo real não pode aparecer duas vezes.
    const files = new ServerFiles(options.dir, ['agent_bridge'])
    const disk = new MemoryFileSystem()
    disk.mount('', files)
    const serverLog = new Log()
    const notes = new Log()
    const clientLogs = new Map<string, Log>()
    const pending = new Set<Promise<unknown>>()
    const track = <T>(promise: Promise<T>): Promise<T> => {
      pending.add(promise)
      const done = () => void pending.delete(promise)
      promise.then(done, done)
      return promise
    }
    const database = new Database()
    const testers = new Map(Array.from({ length: options.players }, (_, i) => [i + 1, identifiersOf(i + 1, options.identifiers)]))
    // Sem a cópia do banco, as tabelas são criadas pelos scripts depois: não há para onde devolver nada.
    const keeper = new Keeper(database, options.seed === undefined ? undefined : options.keep, testers, (text) => {
      serverLog.push({ channel: 'fxpilot', text })
      notes.push({ channel: 'server oxmysql', text })
    })
    let running: Simulator | undefined
    const skip = new Skip(() => running?.engine.clock.now ?? 0)
    const scripts: Scripts = {}
    const tables = new Tables(
      database,
      options.createTables,
      options.dir,
      () => (running === undefined ? [] : running.#started(true)),
      (text) => {
        serverLog.push({ channel: 'fxpilot', text })
        // O agente não lê daqui o console do servidor: a linha vai também para as notas, que ele lê.
        notes.push({ channel: 'fxpilot', text })
      },
    )
    /** Endereços que os scripts já tentaram: cada um é avisado uma vez. */
    const blocked = new Set<string>()
    const seedErrors: string[] = []
    const output = new LineOutput((line) => {
      // O que o simulador finge não é do console do jogo: fica no log dele, que o agente consulta.
      if (line.kind === 'diagnostic') return notes.push({ channel: `${line.process} ${line.channel}`, text: line.text })
      const log = line.process === 'server' ? serverLog : clientLogs.get(line.process)
      log?.push(entryOf(line))
    })
    const open = sqliteDatabase(assets.sqlite)
    const { seed } = options
    // Importar o dump leva segundos: começa já, e o banco abre com ele pronto.
    const seeded = () => (seed === undefined ? undefined : aside('database', { sqlite: assets.sqlite, path: seed }))
    let seeding = seeded()
    seeding?.catch(() => {})
    const http: HttpClient = options.http
      ? (request) => track(fetchHttpClient(request))
      : async ({ url }) => {
          const host = URL.canParse(url) ? new URL(url).host : url
          if (!blocked.has(host)) {
            blocked.add(host)
            serverLog.push({
              channel: 'fxpilot',
              text: `^5pedido a ${host} não saiu: neste modo os scripts rodam sem internet. Falha de login, licença ou Discord por causa disso só acontece aqui (sim.http = true libera).`,
            })
          }
          return { code: 7, message: 'os pedidos HTTP estão desligados neste modo (sim.http = false)' }
        }
    const off = new Off(options.off)
    const lines = commands(options)
    const engine = await Engine.create({
      cfxlua: assets.cfxlua,
      quickjs: assets.quickjs,
      output: ({ name }) => {
        if (name !== 'server' && !clientLogs.has(name)) clientLogs.set(name, new Log())
        return carryColors(output.of(name))
      },
      server: {
        wallClock: skip.now,
        files: disk,
        http,
        watchdog: { timeoutMs: 15_000 },
        gameBuild: gameBuildOf(lines),
        oneSync: !lines.some((line) => /^set\s+onesync\s+"?(off|false|0)\b/i.test(line)),
        database: (connection) => {
          const ready = seeding ?? seeded()
          seeding = undefined
          return track(
            Promise.all([open(connection), ready]).then(([client, copy]) => {
              database.opened(client)
              const ready = (wrapped: DatabaseClient) => {
                Object.assign(scripts, { client: wrapped, connection: wrapped.connection })
                if (running !== undefined) running.#trace?.database(wrapped)
                return wrapped
              }
              if (copy === undefined) return ready(tables.wrap(client))
              ;(client as typeof client & Portable).adopt(copy)
              seedErrors.push(...copy.errors)
              notes.push({
                channel: 'server oxmysql',
                text: options.createTables
                  ? "the database is a copy of the real one, so the .sql files of the resources did not run. A table missing there is created here only, and listed by db_tables; a column missing here is missing there too. To try one of those files, run it with db_query."
                  : "the database is a copy of the real one, so the .sql files of the resources did not run: a table or column missing here is missing there too. To try one of those files, run it with db_query.",
              })
              Object.assign(client, { seeded: true })
              keeper.open()
              return ready(tables.wrap(keeper.watch(client)))
            }),
          )
        },
      },
    })
    const { server } = engine
    const simulator = new Simulator(
      engine,
      { database, keeper, tables, serverLog, notes, clientLogs, pending, files, skip, scripts, off },
      options,
    )
    running = simulator
    simulator.#survive(() => {
      server.scanResources()
      server.addResource('agent_bridge', { files: options.bridge })
      // Nem o ensure da pasta dela, nem quem depende dela: até o servidor estar no ar, a que foi parada na lista não sobe.
      const held = off.names.flatMap((name) => server.getResource(name, false) ?? [])
      for (const resource of held) resource.onBeforeStart.connect(() => server.configured, INT32_MIN)
      if (held.length > 0) serverLog.push({ channel: 'fxpilot', text: `^5${held.length} resources seguem paradas, como ficaram na lista de resources: ${held.map(({ name }) => name).join(', ')}` })
      const run = (line: string) => server.security.runAs('system.console', () => server.console.commands.invoke(line, ''))
      // A build já valeu ao criar o servidor: o motor não a troca mais, e avisaria que é só de leitura.
      for (const line of lines) if (!ENFORCED.test(line) && !off.has(/^(?:ensure|start)\s+"?([^"\s]+)/i.exec(line)?.[1] ?? '')) run(line)
      // Por último: o cfg do servidor não pode trocar o modo nem o token.
      run('set server_mode development')
      run(`set agent_bridge_token ${options.token}`)
      run('ensure agent_bridge')
      server.endInitialConfiguration()
    })
    simulator.#carry()
    while (engine.clock.now < STARTUP && simulator.crash === undefined) {
      await Promise.allSettled([...pending])
      simulator.#survive(() => engine.advance(50))
    }
    simulator.#carry()
    simulator.#survey(false)
    simulator.started.seedErrors.push(...seedErrors)
    simulator.started.resources = simulator.#started().length
    simulator.started.ms = Math.round(performance.now() - begin)
    simulator.#real = performance.now()
    simulator.#schedule()
    return simulator
  }

  get clients(): ReadonlyMap<number, Client> {
    return this.#clients
  }

  /** A pasta do servidor no disco, os comandos que o cfg dele roda e o nome que os scripts dão a um modelo. */
  get dir(): string {
    return this.#options.dir
  }

  get commandLines(): string[] {
    return commands(this.#options)
  }

  nameOf(model: number): string | undefined {
    return this.#names.of(model)
  }

  /** Resources no ar (e, com `starting`, as que estão subindo), com a pasta delas no disco. */
  #started(starting = false): { name: string; path: string }[] {
    return this.#placed([...this.engine.server.resources].filter(({ state }) => state === 'started' || (starting && state === 'starting')))
  }

  /** Se alguma resource no ar abre uma página na tela de quem entra. */
  get pages(): boolean {
    return [...this.engine.server.resources].some((resource) => resource.state === 'started' && resource.name !== BRIDGE && resource.entries('ui_page').length > 0)
  }

  /** Resources com o caminho delas no disco. */
  #placed(resources: readonly { name: string; path: string }[]): { name: string; path: string }[] {
    return resources.map(({ name, path }) => ({ name, path: join(this.#options.dir, normalizePath(path)) }))
  }

  /**
   * Conecta o player `number` e espera ele entrar. As resources dele só começam a subir quando `cover` termina: o
   * tempo de a loading screen aparecer.
   */
  async connect(number: number, ready: (client: Client) => void, cover: () => Promise<void>): Promise<Client> {
    const existing = this.#clients.get(number)
    if (existing?.player.state === 'joined') return existing
    // Expulso pelo servidor, ele volta como outro client.
    if (existing !== undefined) this.#forget(existing.manager)
    if (!this.#renewed.has(number) && this.keeper.equip(number)) this.notes.push({ channel: 'server oxmysql', text: `player ${number} had no character, so it got a copy of the most complete one of player 1, only here` })
    const { client: manager, player } = await this.engine.connect(
      { name: nameOf(number), identifiers: identifiersOf(number, this.#options.identifiers) },
      { watchdog: { timeoutMs: 15_000 }, wallClock: this.#skip.now },
    )
    const added = manager as unknown as Added
    const log = this.#clientLogs.get(added.process) ?? new Log()
    const playerOf = (netId: number | undefined) => {
      const other = netId === undefined ? undefined : [...this.#clients.values()].find(({ player }) => player.netId === netId)
      return netId === undefined ? { number } : other && { number: other.number, posture: other.body.posture }
    }
    const body = new Body(manager, this.map, (model) => this.#names.of(model), playerOf, this.#outfits, (dict, name) => findMask(this.#started().map(({ path }) => path), dict, name), this.#field, (text) =>
      this.notes.push({ channel: `${added.process} game`, text }),
    )
    const client: Client = { number, manager, player, log, body, profile: this.#watch(manager), loading: new Loading(manager, this.engine.server), focus: watchFocus(manager) }
    this.#clients.set(number, client)
    this.#natives.join(manager)
    this.#trace?.join(manager, number)
    // Esperando a entrada, o relógio pode correr; esperando a tela, não: quem já está no jogo o veria acelerar.
    const done = this.expect('wait')
    let started = false
    added.beforeStart = (run) => {
      added.beforeStart = undefined
      done()
      const covered = Promise.race([cover().catch(() => {}), sleep(COVER)])
      void Promise.all([covered, this.mapped]).then(() =>
        manager.enqueue(() => {
          run()
          started = true
        }),
      )
    }
    ready(client)
    try {
      // O prazo fica abaixo dos 90 s do fxpilot: quem espera recebe o motivo, não um timeout. Um servidor de
      // 150 resources leva uns 15 s para carregar no client.
      const deadline = performance.now() + 60_000
      const patience = this.engine.clock.now + MAX_JOIN
      while (player.state === 'connecting' && performance.now() < deadline && this.engine.clock.now < patience && this.crash === undefined) await sleep(5)
      while (!started && player.state === 'joined' && performance.now() < deadline && this.crash === undefined) await sleep(5)
      // Mais uns frames para o que os scripts fazem ao subir.
      const until = this.engine.clock.now + 250
      while (this.engine.clock.now < until && this.crash === undefined) await sleep(2)
    } finally {
      done()
    }
    if (player.state !== 'joined') {
      this.#clients.delete(number)
      if (player.state === 'connecting' && this.crash === undefined) this.#survive(() => player.quit('Exiting'))
      this.#forget(manager)
      const reason = this.crash ?? player.rejection ?? cardText(player.card) ?? player.message ?? `ficou em "${player.state}"`
      const database = this.#options.seedProblem === undefined ? '' : `. O banco emulado está vazio: ${this.#options.seedProblem}`
      throw new Error(`o player ${number} não entrou no servidor emulado: ${reason}${database}`)
    }
    client.loading.loaded(this.notes)
    clean()
    return client
  }

  disconnect(number: number): boolean {
    const client = this.#clients.get(number)
    if (client === undefined) return false
    try {
      this.#survive(() => client.player.quit('Exiting'))
    } finally {
      this.#clients.delete(number)
      this.#forget(client.manager)
    }
    return true
  }

  #forget(manager: ResourceManager): void {
    const added = manager as unknown as Added
    this.#clientLogs.delete(added.process)
    this.#trace?.leave(manager)
    try {
      added.leave()
    } catch (error) {
      this.notes.push({ channel: 'fxpilot', text: `part of the memory of a player who left stays in use: ${(error as Error).message}` })
    }
    // Quem chamou ainda o segura.
    setTimeout(clean, 1000).unref()
  }

  /** Comando no console do servidor; devolve o que ele imprimiu até o tick seguinte. */
  async command(line: string): Promise<string> {
    const output = await this.#console([line])
    this.#off.set(this.off)
    return output
  }

  async #console(lines: readonly string[]): Promise<string> {
    const from = this.serverLog.cursor
    const { server } = this.engine
    let reloads = false
    let maps = false
    this.#survive(() => {
      const again: string[] = []
      for (const line of lines) {
        const [name, target] = line.trim().split(/\s+/)
        if (/^(refresh|ensure|restart|start)$/i.test(name ?? '')) {
          reloads = true
          again.push(...this.#reload(target?.replaceAll('"', '')))
        }
        server.security.runAs('system.console', () => server.console.commands.invoke(line, ''))
      }
      // Já: os scripts que acabaram de subir procuram os modelos deles.
      maps = this.#carry(again)
    })
    const until = this.engine.clock.now + 50
    this.#touch()
    while (this.engine.clock.now < until && this.crash === undefined && !this.#stopped) await sleep(1)
    if (reloads) this.#survey(true)
    // Um mapa salvo por cima, ligado ou desligado vale para quem já está no servidor.
    if (maps) await Promise.race([this.mapped, sleep(MAPS)])
    this.serverLog.flush()
    return this.serverLog.since(from).lines.join('\n')
  }

  /** As que foram paradas na lista da janela e seguem paradas. Quem as iniciou por fora também as tirou dela. */
  get off(): ReadonlySet<string> {
    const { server } = this.engine
    // Uma que sumiu do disco fica: pode ser só outra branch do servidor.
    return new Set(this.#off.names.filter((name) => !isUp(server.getResource(name, false))))
  }

  /**
   * Inicia, para ou reinicia as resources da lista da janela. Parar uma leva junto quem depende dela, como no jogo; num
   * restart, essas voltam. `also` são as que pararam junto, e `failed`, as que não chegaram ao estado pedido.
   */
  async manage(action: 'start' | 'stop' | 'restart', names: readonly string[]): Promise<{ also: string[]; failed: string[]; output: string }> {
    const { server } = this.engine
    for (const name of names) if (name === BRIDGE || server.getResource(name, false) === undefined) throw new Error(`não há a resource ${name} no emulador (nova na pasta? leia as pastas de novo)`)
    const up = () => [...server.resources].filter((resource) => resource.name !== BRIDGE && isUp(resource)).map(({ name }) => name)
    const before = up()
    const off = this.off
    let output = ''
    if (action !== 'start') output = await this.#console(names.map((name) => `stop "${name}"`))
    let after = new Set(up())
    const also = before.filter((name) => !after.has(name) && !names.includes(name))
    if (action !== 'stop') {
      output += `\n${await this.#console([...names, ...also].map((name) => `start "${name}"`))}`
      after = new Set(up())
    }
    const gone = before.filter((name) => !after.has(name))
    this.#off.set(action === 'stop' ? [...off, ...gone] : [...off].filter((name) => !after.has(name)))
    return { also: also.filter((name) => !after.has(name)), failed: names.filter((name) => after.has(name) === (action === 'stop')), output: output.trim() }
  }

  /** Um comando do F8 de um client; devolve o que o console dele imprimiu logo depois. */
  async typed({ manager, log }: Client, line: string): Promise<string[]> {
    log.push({ channel: 'console', text: `> ${line}` })
    log.flush()
    const from = log.cursor
    try {
      this.#survive(() => manager.console.commands.invoke(line.replace(/^\//, ''), ''))
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)]
    }
    this.#touch()
    // O tempo de um comando ir ao servidor e voltar.
    await sleep(300)
    log.flush()
    return log.since(from).lines.map((text) => text.replace(/\^\d/g, ''))
  }

  /** Relê do disco o que mudou na resource (ou em todas): é o que o restart de verdade faz. Devolve as pastas relidas. */
  #reload(name: string | undefined): string[] {
    const { server } = this.engine
    const resource = name === undefined ? undefined : server.getResource(name)
    const folder = resource === undefined ? undefined : join(this.#options.dir, normalizePath(resource.path))
    // Um modelo novo na pasta stream também vale depois do restart.
    for (const read of [props, vehicleMetas, weaponMetas, scriptWords]) read.forget(folder)
    this.tables.forget(folder)
    const changed = this.#files.changed(resource === undefined ? '' : normalizePath(resource.path))
    if (server.files instanceof MemoryFileSystem) for (const path of changed) server.files.refresh(path)
    return folder === undefined ? [...this.#carried] : [folder]
  }

  /** Uma falha aqui é do emulador, e não pode impedir o servidor de subir. */
  #survey(reloaded: boolean): void {
    try {
      this.tables.survey(reloaded)
    } catch (error) {
      this.serverLog.push({ channel: 'fxpilot', text: `^1não conferi as tabelas que faltam: ${error instanceof Error ? error.message : String(error)}` })
    }
  }

  /** Um pedido da NUI de um client. */
  async request(client: Client, host: string, request: NuiRequest): Promise<NuiResponse> {
    // As ações da bridge esperam o jogo: é nelas que o relógio pode correr.
    if (host.toLowerCase() === 'agent_bridge') {
      const pace = paceOf(request.body)
      if (pace === undefined) return client.manager.nui!.request(host, request)
      const done = this.expect(pace)
      return client.manager.nui!.request(host, request).finally(done)
    }
    this.#touch()
    const answer = client.manager.nui!.request(host, request)
    if (this.#trace !== undefined) this.#trace.nui(client.number, host, request, answer)
    return answer.finally(() => this.#touch())
  }

  /** game_trace, e o `trace` do game_run (`mark` antes dos passos, `since` depois). */
  async record({ action, mark, ...given }: Record<string, unknown>): Promise<unknown> {
    // O fxpilot manda null no que não veio.
    const options = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null))
    if (action === 'status') return this.#hooked()
    if ((action === 'read' || action === 'stop') && this.#trace === undefined) throw new Error('nada gravado: chame game_trace com action "start" antes')
    const trace = (this.#trace ??= new Trace({
      server: this.engine.server,
      now: () => this.engine.clock.now,
      clients: () => this.#clients.values(),
      database: () => this.#scripts.client,
    }))
    switch (action) {
      case 'start':
        return trace.start(options)
      case 'read':
        return trace.read(options)
      case 'stop': {
        const result = trace.stop(options)
        this.#trace = undefined
        return result
      }
      case 'mark':
        return trace.mark()
      case 'since': {
        // O que o último passo causou ainda pode estar a caminho: um tick do servidor, a query e a resposta.
        const until = this.engine.clock.now + 250
        while (this.engine.clock.now < until && this.crash === undefined && !this.#stopped) await sleep(5)
        const result = trace.since(mark as Parameters<Trace['since']>[0])
        if (!trace.on) this.#trace = undefined
        return result
      }
      default:
        throw new Error(`game_trace não conhece a ação ${String(action)}`)
    }
  }

  /** O que a gravação tem ligado nos processos agora: desligada, nada. */
  #hooked(): { recording: boolean; hooks: string[] } {
    const managers = [this.engine.server, ...[...this.#clients.values()].map(({ manager }) => manager)]
    const { oxmysql } = this.engine.server
    const { client, connection } = this.#scripts
    const hooks = {
      events: managers.some(({ events }) => events.onTrigger.connected),
      statebags: managers.some(({ states }) => states.onChange.connected),
      commands: managers.some(({ console }) => Object.hasOwn(console.commands, 'invokeDirect')),
      queries: oxmysql !== undefined && Object.hasOwn(oxmysql, 'query'),
      database: client !== undefined && client.connection !== connection,
    }
    return { recording: this.#trace?.on === true, hooks: Object.entries(hooks).flatMap(([name, on]) => (on ? [name] : [])) }
  }

  /** Adianta o relógio do jogo e o de parede dos scripts. */
  async skip(seconds: number) {
    const before = this.engine.clock.now
    // Num pulo longo os clients rodam a 10 quadros: uma hora a 60 são 216 mil, e os Wait vencem do mesmo jeito.
    const clients = seconds > 60 && !this.#skip.active ? [...this.#clients.values()] : []
    let frame = SKIP_FRAME
    const pace = () => {
      for (const { manager } of clients) (manager as unknown as Added).pace(frame)
    }
    pace()
    // Num servidor pesado nem assim cabe no prazo: os quadros ficam mais raros, até 1 por segundo de jogo.
    const [start, end] = [performance.now(), before + seconds * 1000]
    let [last, at] = [start, before]
    const hurry = setInterval(() => {
      const [real, now] = [performance.now(), this.engine.clock.now]
      const needed = ((end - now) * (real - last)) / Math.max(1, now - at)
      const left = Math.max(1000, SKIP_TARGET - (real - start))
      if (clients.length > 0 && needed > left && frame < SKIP_SLOWEST) {
        frame = Math.min(SKIP_SLOWEST, Math.ceil((frame * needed) / left))
        pace()
      }
      ;[last, at] = [real, now]
    }, 1000)
    let result
    try {
      result = await this.#skip.run(seconds, () => this.#schedule())
    } finally {
      clearInterval(hurry)
      for (const client of clients) if (this.#clients.get(client.number) === client) (client.manager as unknown as Added).pace(client.profile.frame)
    }
    this.skipped += this.engine.clock.now - before
    if (this.crash !== undefined) throw new Error(this.crash)
    return result
  }

  /** Alguém espera o jogo andar: enquanto isso, e com tudo quieto, o relógio acelera. */
  expect(pace: Pace): () => void {
    const id = Symbol(pace)
    this.#waits.set(id, { pace, since: performance.now() })
    // Já: o laço pode estar dormindo até o próximo frame.
    this.#schedule()
    return () => void this.#waits.delete(id)
  }

  /** Algo de fora do relógio aconteceu: a NUI recebeu ou mandou alguma coisa. */
  touch = (): void => this.#touch()

  #touch(): void {
    this.#touched = performance.now()
  }

  /** Os nomes dos modelos que os scripts citam, lidos na primeira vez que alguém pergunta. */
  get #names(): ModelNames {
    return (this.#models ??= new ModelNames(this.#started().map(({ path }) => path)))
  }

  /** Se alguma resource subiu ou parou desde que #carry olhou. */
  #restarted(): boolean {
    let running = 0
    for (const resource of this.engine.server.resources) {
      if (resource.state !== 'started') continue
      if (!this.#running.has(resource)) return true
      running++
    }
    return running !== this.#running.size
  }

  /**
   * Só entra no jogo o que vem de uma resource iniciada: a que subiu traz os modelos, os mapas, os veículos e as armas dela, e
   * a que parou os leva, seja quem for que a parou. As de `again` contam como mudadas. Diz se os mapas mudaram.
   */
  #carry(again: readonly string[] = []): boolean {
    this.#running = new Set([...this.engine.server.resources].filter(({ state }) => state === 'started'))
    const now = this.#started().map(({ path }) => path)
    const before = this.#carried
    const changed = new Set([...again, ...now.filter((path) => !before.includes(path)), ...before.filter((path) => !now.includes(path))])
    if (changed.size === 0) return false
    this.#carried = now
    const maps = [...changed].some(hasMaps)
    if (maps) this.#readMaps()
    this.#models = undefined
    learnWeapons(now)
    props.learn(now, learnVehicles(now))
    props.learnClips(this.#options.anims)
    clothes.learnBodies(this.#options.peds)
    clothes.onLacking = (ped, slot, drawable) =>
      void this.notes.push({ channel: 'clothes', text: `${ped} has no file for component ${slot} drawable ${drawable}, so the last piece that has one stays on screen: export the clothes of the GTA pack to ${join(this.#options.peds ?? '', 'dlc', '<pack>')}, or start the resource that has it` })
    clothes.learn(props.racks, (extension, name) => props.fileOf(extension, name))
    clothes.build = parseGameBuild(this.engine.server.console.variables.find('sv_enforceGameBuild')?.value ?? '') ?? 0
    clips.forget()
    return maps
  }

  /** Lê os mapas das resources que estão rodando, noutra thread. Enquanto isso vale o que já se sabia. */
  #readMaps(): void {
    if (!this.#options.map) return
    const resources = this.#started()
    this.mapped = this.mapped
      .then(() => aside('map', { resources, root: join(this.#options.dir, 'resources') }))
      .then(
        (index) => this.map.fill(index),
        (error: Error) => void this.notes.push({ channel: 'map', text: `the maps of the resources were not read: ${error.message}` }),
      )
  }

  /** As peças de mapa perto de um lugar, para uma tela desenhar. */
  around(x: number, y: number, z: number, margin: number) {
    return this.map.around(x, y, z, margin).map(({ model, ...piece }) => ({ shape: props.nameOf(model), ...piece }))
  }

  /** O mundo de um client agora, para a tela dele; `shot`, pela câmera de uma foto. */
  world(client: Client, shot?: Scene['forced']) {
    // O timer do Node no Windows só acorda a cada 16 ou 31 ms: sem isto o player andaria aos trancos na tela.
    if (!this.#stopped && this.crash === undefined && performance.now() - this.#real > FRAME * 0.8) this.#turn()
    const players = new Map([...this.#clients.values()].map(({ player }) => [player.netId, player.name]))
    client.body.scene.forced = shot
    try {
      return describeWorld(this.engine, client.manager, client.body, client.player.name, players, this.map, this.#names)
    } finally {
      client.body.scene.forced = undefined
    }
  }

  /** Quantos quadros por segundo o jogo de um client roda: 30 ou 60. */
  pace(client: Client, fps: number): void {
    if (this.#clients.get(client.number) !== client) return
    client.profile.frame = 1000 / fps
    ;(client.manager as unknown as Added).pace(1000 / fps)
  }

  /** Uma tecla do teclado de um client, pelo nome dela no FiveM: aperta os controles e roda os comandos do RegisterKeyMapping. */
  key(client: Client, key: string, down: boolean): void {
    const { console, world } = client.manager
    const { input } = world!
    this.#survive(() => {
      for (const command of down ? input.keyDown(key) : input.keyUp(key)) console.commands.invoke(command, '')
    })
    this.#touch()
  }

  /** Passa a medir um processo, antes de as resources dele subirem. */
  #watch(manager: ResourceManager): Profile {
    const profile = new Profile(manager, () => this.#clients.size)
    const names = manager.side === 'server' ? { client: ['TriggerClientEventInternal', 'TriggerLatentClientEventInternal'] } : { server: ['TriggerServerEventInternal', 'TriggerLatentServerEventInternal'] }
    for (const [way, natives] of Object.entries({ ...names, local: ['TriggerEventInternal'] })) {
      for (const native of natives) {
        before(manager, native, (...args: unknown[]) => {
          profile.event(way as 'client' | 'server' | 'local', String(args[0]))
          if (this.#trace !== undefined) this.#trace.sent(manager, native, args)
        })
      }
    }
    return profile
  }

  /** As resources com problema de desempenho, onde está cada um, e quanto cada uma custa. */
  performance(only: string | undefined, reset: boolean) {
    const clients = [...this.#clients.values()]
    const report = performanceReport(
      [{ reading: this.#profile.read() }, ...clients.map(({ number, profile }) => ({ reading: profile.read(), player: number }))],
      (file) => this.#source(file),
      only,
    )
    if (reset) for (const profile of [this.#profile, ...clients.map((client) => client.profile)]) profile.reset()
    return report
  }

  /** Confere os arquivos de uma resource, iniciada ou não, noutra thread (sim/src/assets.ts). */
  checkAssets(name: string, file: string | undefined, all: boolean) {
    const found = this.engine.server.getResource(name, false)
    if (found === undefined) throw new Error(`não há a resource ${name} no emulador (nova na pasta? rode server_command "refresh")`)
    const started = found.state === 'started'
    const folders = [...this.#started(), ...(started ? [] : this.#placed([found]))]
    const build = parseGameBuild(this.engine.server.console.variables.find('sv_enforceGameBuild')?.value ?? '') ?? 0
    return aside('assets', { resource: found.name, started, folders, metadata: found.metadata, build, file, all })
  }

  /** Um arquivo `resource/caminho`, como os scripts o chamam, no disco. */
  #source(file: string): ReturnType<Source> {
    const known = this.#sources.get(file)
    if (known !== undefined && performance.now() - known.at < 10_000) return known.found
    const slash = file.indexOf('/')
    const resource = this.engine.server.getResource(file.slice(0, slash))
    let found: ReturnType<Source>
    if (resource !== undefined) {
      const path = join(this.#options.dir, normalizePath(resource.path), file.slice(slash + 1))
      try {
        found = { path, lines: readFileSync(path, 'utf8').split('\n') }
      } catch {
        found = undefined
      }
    }
    this.#sources.set(file, { at: performance.now(), found })
    return found
  }

  stop(): void {
    this.#stopped = true
    this.#skip.stop()
    clearTimeout(this.#timer as NodeJS.Timeout)
    clearImmediate(this.#timer as NodeJS.Immediate)
    // Como no jogo: é na saída do player que os scripts gravam onde ele estava e o que ele tinha.
    try {
      if (this.crash === undefined && this.#clients.size > 0) {
        for (const { player } of this.#clients.values()) this.#survive(() => player.quit('Exiting'))
        for (let i = 0; i < FAREWELL; i++) this.#survive(() => this.engine.advance(50))
      }
    } catch {
      // O script que falhou na saída já está fora; o que foi gravado até aqui vale.
    }
    this.keeper.save()
  }

  /** Na próxima entrada o player é uma conta nova, sem o personagem que tinha. */
  async renew(number: number): Promise<void> {
    if (number === 1) throw new Error('o player 1 é a pessoa da config: conta nova só para os players 2 em diante')
    if (this.disconnect(number)) {
      // O que os scripts gravam na saída dele chega antes de tudo ser apagado.
      const until = this.engine.clock.now + 1000
      while (this.engine.clock.now < until && this.crash === undefined && !this.#stopped) await sleep(5)
    }
    this.keeper.forget(number)
    this.#renewed.add(number)
  }

  #hurry(): boolean {
    if (this.#waits.size === 0 || this.#pending.size > 0) return false
    const now = performance.now()
    let long = false
    for (const { pace, since } of this.#waits.values()) {
      if (now - this.#touched < QUIET[pace]) return false
      long ||= now - since >= PROMPT
    }
    return long
  }

  #schedule(): void {
    if (this.#stopped || this.crash !== undefined) return
    clearTimeout(this.#timer as NodeJS.Timeout)
    clearImmediate(this.#timer as NodeJS.Immediate)
    // Adiantando, um turno atrás do outro; esperando a rede ou o banco, sem girar à toa.
    const now = this.#skip.active ? this.#pending.size === 0 : this.#hurry()
    this.#timer = now ? setImmediate(this.#turn) : setTimeout(this.#turn, this.#skip.active ? 1 : Math.max(1, FRAME - (performance.now() - this.#real)))
  }

  readonly #turn = (): void => {
    const now = performance.now()
    const lag = now - this.#real
    if (this.#skip.active) {
      this.#skip.burst(BURST, () => this.crash === undefined && this.#pending.size === 0, (ms) => this.#survive(() => this.engine.advance(ms)))
      // Um script que derruba o servidor também encerra o pedido.
      if (this.crash !== undefined) this.#skip.stop()
    } else if (this.#hurry()) {
      const before = this.engine.clock.now
      while (performance.now() - now < BURST && this.crash === undefined && this.#hurry()) {
        this.#survive(() => this.engine.advance(FRAME))
      }
      this.skipped += Math.max(0, this.engine.clock.now - before - lag)
    } else {
      this.#survive(() => this.engine.advance(Math.min(lag, MAX_LAG)))
    }
    this.#real = now
    // Um script também liga e desliga resources.
    if (this.#restarted()) this.#carry()
    if (now > this.#scouted + SCOUT) {
      this.#scouted = now
      for (const { manager } of this.#clients.values()) this.map.approach(manager.world!.playerPed.x, manager.world!.playerPed.y, (source) => reader.read('cells', source, true))
    }
    if (now > this.#tidied + TIDY) {
      this.#tidied = now
      this.map.tidy()
    }
    this.#schedule()
  }

  /** Um runtime que estoura leva o simulador junto; o erro fica para quem perguntar. */
  #survive(run: () => void): void {
    if (this.crash !== undefined) throw new Error(this.crash)
    try {
      run()
    } catch (error) {
      if (!(error instanceof LuaFatalError)) throw error
      this.crash = `um script derrubou o servidor: ${error.message} (reinicie com env_control sim restart)`
      this.serverLog.push({ channel: 'fxpilot', text: `^1${this.crash}` })
    }
  }
}

const isUp = (resource: { state: string } | undefined) => resource?.state === 'started' || resource?.state === 'starting'

interface Parts {
  readonly database: Database
  readonly keeper: Keeper
  readonly tables: Tables
  readonly serverLog: Log
  readonly notes: Log
  readonly clientLogs: Map<string, Log>
  readonly pending: Set<Promise<unknown>>
  readonly files: ServerFiles
  readonly skip: Skip
  readonly off: Off
  readonly scripts: Scripts
}

interface Scripts {
  client?: DatabaseClient
  connection?: DatabaseClient['connection']
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Andar e segurar controle não dependem de nada fora do jogo; o resto pode estar esperando a NUI. Mostrar um texto não
 *  espera nada: com o relógio correndo até a resposta voltar, o aviso venceria antes de alguém o ler. */
function paceOf(body: Uint8Array): Pace | undefined {
  const action = /^\{"action":"(\w+)"/.exec(Buffer.from(body.subarray(0, 40)).toString('latin1'))?.[1]
  if (action === 'say') return undefined
  return action === 'go_to' || action === 'controls' ? 'walk' : 'wait'
}

function entryOf({ kind, channel, text }: OutputLine): Entry {
  if (kind === 'console') return { channel, text }
  return { channel, text: kind === 'warning' ? `^3warning: ${text}` : text }
}

/** Os comandos que o FXServer rodaria: os dos argumentos e, no lugar de cada exec, os do cfg. */
export function commands({ dir, cfg, args, only }: Pick<SimulatorOptions, 'dir' | 'cfg' | 'args' | 'only'>): string[] {
  const lines: string[] = []
  const read = (file: string, open: readonly string[]) => {
    if (open.includes(file) || open.length > 16) return
    let text
    try {
      text = readFileSync(join(dir, file), 'utf8')
    } catch {
      return
    }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (line === '' || line.startsWith('#') || line.startsWith('//')) continue
      const exec = /^exec\s+"?([^"#]+?)"?\s*(#.*)?$/i.exec(line)
      if (exec !== null) read(exec[1]!, [...open, file])
      else lines.push(line)
    }
  }
  let executed = false
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('+')) continue
    const words = [args[i]!.slice(1)]
    while (i + 1 < args.length && !args[i + 1]!.startsWith('+')) words.push(args[++i]!)
    if (words[0] === 'exec' && words[1] !== undefined) {
      executed = true
      read(words[1], [])
    } else lines.push(words.map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(' '))
  }
  if (!executed) read(cfg, [])
  if (only.length === 0) return lines
  return [...lines.filter((line) => !/^(ensure|start|restart|stop)\s/i.test(line)), ...only.map((name) => `ensure "${name}"`)]
}
