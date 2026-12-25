import { createSocket, type Socket } from 'node:dgram'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

import type { Screen } from './browser.ts'
import { press } from './press.ts'
import { type CameraArgs, look, shots } from './look.ts'
import { listResources, resourceInfo } from './resources.ts'
import { forAgent } from './performance.ts'
import type { Simulator } from './simulator.ts'
import { placeOf } from './world.ts'

/** O que o fxpilot pede ao simulador além do que pediria a um servidor de verdade. */
export interface Control {
  status(): unknown
  /** `fresh`: como uma conta nova, sem o personagem guardado nem um pronto. */
  connect(player: number, fresh: boolean): Promise<unknown>
  disconnect(player: number): unknown
  /** A tela de um player, aberta agora se ainda não estava. */
  screen(player: number): Promise<Screen>
  opened(player: number): boolean
  /** A janela do fxpilot está olhando a tela deste player, ou esperando por ela. */
  look(player: number): ReturnType<Screen['look']> | undefined
  shutdown(): void
}

/**
 * O lado de fora do servidor simulado, igual ao do FXServer: HTTP das resources e RCON por UDP, na
 * mesma porta. Assim a bridge e o RCON do fxpilot falam com ele sem saber que não é o jogo.
 */
export class Wire {
  readonly #simulator: Simulator
  readonly #control: Control
  readonly #token: string
  readonly #http: Server
  readonly #udp: Socket

  constructor(simulator: Simulator, control: Control, token: string) {
    this.#simulator = simulator
    this.#control = control
    this.#token = token
    this.#http = createServer((request, response) => {
      this.#answer(request, response).catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
      })
    })
    this.#udp = createSocket('udp4')
    this.#udp.on('message', (data, from) => {
      void this.#rcon(data).then((text) => {
        if (text === undefined) return
        for (let i = 0; i === 0 || i < text.length; i += 1000) {
          this.#udp.send(Buffer.concat([Buffer.alloc(4, 0xff), Buffer.from(`print ${text.slice(i, i + 1000)}`)]), from.port, from.address)
        }
      })
    })
  }

  async listen(host: string, port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.#udp.once('error', reject)
      this.#udp.bind(port, host, resolve)
    })
    await new Promise<void>((resolve, reject) => {
      this.#http.once('error', reject)
      this.#http.listen(port, host, resolve)
    })
  }

  close(): void {
    this.#udp.close()
    this.#http.close()
    this.#http.closeAllConnections()
  }

  async #rcon(data: Buffer): Promise<string | undefined> {
    const match = /^rcon (\S+) ([^]+?)\s*$/.exec(data.subarray(4).toString('utf8'))
    if (match === null || match[1] !== this.#token) return undefined
    try {
      return await this.#simulator.command(match[2]!)
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Uma página da internet que aponte um domínio dela para 127.0.0.1 não lê nada daqui.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '')) return void response.writeHead(403).end()
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    if (url.pathname.startsWith('/sim/')) {
      if (request.headers['x-agent-token'] !== this.#token) return void response.writeHead(403).end()
      const args = (body.length === 0 ? {} : JSON.parse(body.toString('utf8'))) as Record<string, unknown>
      return json(response, await this.#command(url.pathname.slice('/sim/'.length), args))
    }
    this.#resource(request, response, body)
  }

  async #command(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { database, map, clients } = this.#simulator
    const player = Number(args.player ?? 1)
    switch (name) {
      case 'status':
        return this.#control.status()
      case 'connect':
        return this.#control.connect(player, args.new_account === true)
      case 'disconnect':
        return this.#control.disconnect(player)
      case 'shutdown':
        setTimeout(() => this.#control.shutdown(), 50)
        return { ok: true }
      case 'map':
        await this.#simulator.mapped
        return map.report
      case 'screen': {
        const client = clients.get(player)
        const look = this.#control.look(player)
        return client === undefined || look === undefined ? null : { ...placeOf(client.manager, map), ...look }
      }
      case 'view':
        if (clients.has(player)) (await this.#control.screen(player)).choose(args.view as Record<string, unknown>)
        return { ok: true }
      case 'page':
        if (args.open === true) await this.#control.screen(player)
        return { open: this.#control.opened(player) }
      case 'shoot':
        return await (await this.#control.screen(player)).shoot(args.interfaces !== false)
      case 'act': {
        const client = clients.get(player)
        if (client === undefined) throw new Error(absent(player))
        const body = new TextEncoder().encode(JSON.stringify({ action: args.action, args: args.args }))
        const answer = await this.#simulator.request(client, 'agent_bridge', { method: 'POST', path: '/run', query: '', headers: [], body })
        if (answer.status !== 200) throw new Error('a resource agent_bridge está parada no emulador: ensure agent_bridge')
        return JSON.parse(new TextDecoder().decode(answer.body))
      }
      case 'look':
      case 'film': {
        const client = clients.get(player)
        if (client === undefined) throw new Error(absent(player))
        await this.#simulator.mapped
        if (name === 'look') return look(this.#simulator, client, args)
        return { shots: await (await this.#control.screen(player)).film(shots(this.#simulator, client, args.camera as CameraArgs)) }
      }
      case 'resource_info':
        return resourceInfo(this.#simulator, args)
      case 'resources':
        return listResources(this.#simulator)
      case 'manage': {
        const { action } = args
        if (action === 'refresh') return { also: [], failed: [], output: await this.#simulator.command('refresh') }
        if (action !== 'start' && action !== 'stop' && action !== 'restart') throw new Error(`o emulador não conhece ${String(action)}`)
        return this.#simulator.manage(action, args.names as string[])
      }
      case 'coords': {
        await this.#simulator.mapped
        const radius = Math.min(50, Number(args.radius) || 15)
        const points = args.points as { x: number; y: number; z: number }[]
        return {
          unreadable_files: map.unreadable,
          points: points.map(({ x, y, z }) => {
            const spot = map.spot(x, y, z)
            return { x, y, z, ...spot, ...(spot.status === 'free' ? {} : { nearest: map.nearest(x, y, z, radius) ?? null }) }
          }),
        }
      }
      case 'logs': {
        const { serverLog, notes } = this.#simulator
        const log = args.source === 'server' ? serverLog : args.source === 'notes' ? notes : clients.get(player)?.log
        return log?.since(Number(args.since ?? 0), args.colored === true) ?? { lines: [], cursor: 0 }
      }
      case 'perf': {
        const only = typeof args.resource === 'string' ? args.resource : undefined
        if (only !== undefined && this.#simulator.engine.server.getResource(only) === undefined) throw new Error(`não há a resource ${only} no emulador`)
        const report = this.#simulator.performance(only, args.reset === true)
        return args.full === true ? report : forAgent(report, only, { all: args.all === true, side: typeof args.side === 'string' ? args.side : undefined })
      }
      case 'trace':
        return this.#simulator.record(args)
      case 'skip':
        return this.#simulator.skip(Number(args.seconds))
      case 'key': {
        const client = clients.get(player)
        if (client === undefined) throw new Error(`o player ${player} não está no emulador: chame game_connect`)
        return press(this.#simulator, client, String(args.key), args.ms === undefined || args.ms === null ? 80 : Number(args.ms))
      }
      case 'assets':
        return this.#simulator.checkAssets(String(args.resource), typeof args.file === 'string' ? args.file : undefined, args.all === true)
      case 'db_query': {
        const answer = database.query(String(args.sql))
        // O que o agente dá a um player de teste também volta depois.
        this.#simulator.keeper.wrote(String(args.sql))
        return answer
      }
      case 'db_snapshot':
        return database.snapshot(String(args.name))
      case 'db_restore':
        return database.restore(String(args.name))
      case 'db_snapshots':
        return database.snapshots()
      case 'db_tables': {
        const { tables } = this.#simulator
        if (typeof args.define === 'string') return tables.define(args.define)
        return typeof args.table === 'string' ? tables.describe(args.table) : tables.report()
      }
      default:
        throw new Error(`o emulador não conhece ${name}`)
    }
  }

  /** Um pedido para o SetHttpHandler de uma resource. */
  #resource(request: IncomingMessage, response: ServerResponse, body: Buffer): void {
    // A chamada espera o jogo: o relógio pode correr até a resposta.
    const done = this.#simulator.expect('wait')
    response.once('close', done)
    const headers = Object.entries(request.headers).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value ?? '']).map((each) => [name, each] as const),
    )
    const exchange = this.#simulator.engine.server.httpServer!.request(
      {
        method: request.method ?? 'GET',
        path: request.url ?? '/',
        headers,
        body: new Uint8Array(body),
        address: `127.0.0.1:${request.socket.remotePort ?? 0}`,
      },
      {
        head: (status, list) => {
          for (const [name, value] of list) response.appendHeader(name, value)
          response.writeHead(status)
        },
        write: (data) => void response.write(data),
        end: () => void response.end(),
      },
    )
    response.once('close', () => {
      if (!response.writableFinished) exchange.close()
    })
  }
}

export const absent = (player: number) => `o player ${player} não está no emulador: chame game_connect`

function json(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value ?? null))
}
