import type { NuiRequest, NuiResponse, ResourceManager } from '../engine/src/core/engine/index.ts'
import type { DatabaseClient, DatabaseConnection } from '../engine/src/core/db/client.ts'
import { toJson, unpackObject } from '../engine/src/core/engine/msgpack.ts'

/**
 * O que passa entre os scripts, na ordem: eventos, NUI, queries, comandos e state bags. Desligado não custa nada: os
 * hooks do motor entram só na gravação, e o que só tem um ponto fixo no simulador custa um `if`.
 */

/** Linhas guardadas; as mais velhas caem. */
const KEEP = 2000
/** Sem ninguém ler por este tempo real, a gravação desliga sozinha. */
const IDLE = 10 * 60_000
/** Quanto de cada linha vai para o agente, em caracteres. */
const CUT = { args: 300, reply: 150, error: 200 } as const
/** Um payload maior que isto não é decodificado: só o tamanho. */
const HUGE = 64 * 1024

export const KINDS = ['event', 'nui_message', 'nui_callback', 'query', 'command', 'statebag'] as const
export type Kind = (typeof KINDS)[number]

export interface Filter {
  readonly resource?: string
  readonly contains?: string
  readonly kinds?: readonly string[]
  readonly player?: number
}

export interface Read extends Filter {
  /** Cursor de uma leitura anterior: só o que veio depois. */
  readonly since?: number
  readonly limit?: number
}

export interface Mark {
  readonly seq: number
  readonly at: number
  /** A gravação foi ligada por quem marcou, e ele a desliga. */
  readonly owned: boolean
}

interface Line {
  seq: number
  readonly at: number
  readonly kind: Kind
  readonly way?: string
  readonly name: string
  readonly args?: string
  readonly from?: string
  readonly to?: string
  handled?: false
  reply?: string
  pending?: true
  rows?: number
  affected?: number
  ms?: number
  error?: string
  times?: number
  /** O player envolvido, para o filtro. */
  readonly player?: number
  /** As resources envolvidas, para o filtro. */
  readonly res: readonly string[]
  /** De qual resource é o início ou a parada que o evento conta: ruído, a não ser para quem pediu por ela. */
  readonly life?: string
}

export interface TraceHost {
  readonly server: ResourceManager
  now(): number
  clients(): Iterable<{ readonly number: number; readonly manager: ResourceManager; readonly player: { readonly netId: number } }>
  database(): DatabaseClient | undefined
}

/** Eventos do motor por dentro: não são dos scripts. */
const INTERNAL = /^(__|agent_bridge|vRP:agent_bridge)/
const LIFECYCLE = /^on(Client|Server)?Resource(Start|Stop|Starting)$/

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)}…(+${text.length - length})` : text)

/** Os argumentos de um evento ou o valor de um state bag, do msgpack. */
function decoded(payload: Uint8Array): string {
  if (payload.length > HUGE) return `(${payload.length} bytes)`
  try {
    return toJson(unpackObject(payload)) ?? '?'
  } catch {
    return '?'
  }
}

/** Placeholders com nome viram `?` antes de chegar ao banco: a comparação é sem eles. */
const shape = (sql: string) => sql.replace(/[:@]\w+/g, '?').replace(/\s+/g, ' ').trim()

type Method = (...args: unknown[]) => unknown

export class Trace {
  readonly #host: TraceHost
  readonly #idle: number
  #lines: Line[] = []
  #seq = 0
  /** Até onde já se leu: uma linha lida não absorve repetições, que sumiriam da próxima leitura. */
  #read = 0
  #dropped = 0
  #start = 0
  #on = false
  /** Ligada só para um game_run. */
  #private = false
  #filter: Filter = {}
  #timer: NodeJS.Timeout | undefined
  /** Desfaz o que foi ligado, por processo; o do banco fica em `undefined`. */
  readonly #undo = new Map<ResourceManager | undefined, (() => void)[]>()
  /** Quem chamou cada query, do export até o banco. */
  readonly #callers = new Map<string, string[]>()

  constructor(host: TraceHost, idle = IDLE) {
    this.#host = host
    this.#idle = idle
  }

  get on(): boolean {
    return this.#on
  }

  /** Limpa e começa. Os filtros valem para as leituras. */
  start(filter: Filter = {}): { running: true; cursor: number } {
    this.#attach()
    this.#clear()
    this.#private = false
    this.#filter = filter
    this.#start = this.#host.now()
    this.#touch()
    return { running: true, cursor: this.#seq }
  }

  read(options: Read = {}) {
    this.#touch()
    return this.#collect({ ...this.#filter, ...options }, options.since ?? 0, options.limit ?? 100, this.#start)
  }

  stop(options: Read = {}) {
    const result = this.read(options)
    this.#detach()
    this.#clear()
    return { ...result, running: false }
  }

  /** Para o game_run: marca onde os passos começam, ligando a gravação se ninguém a ligou. */
  mark(): Mark {
    const owned = !this.#on
    if (owned) {
      this.start()
      this.#private = true
    }
    this.#read = this.#seq
    return { seq: this.#seq, at: this.#host.now(), owned }
  }

  /** O que aconteceu desde a marca, sem mexer no cursor nem nos filtros de uma gravação já ligada. */
  since(mark: Mark) {
    const read = this.#read
    const { running: _running, cursor: _cursor, ...result } = this.#collect({}, mark.seq, 60, mark.at)
    this.#read = read
    if (mark.owned && this.#private) {
      this.#detach()
      this.#clear()
    }
    return result
  }

  #clear(): void {
    this.#lines = []
    this.#dropped = 0
    this.#read = this.#seq
    this.#callers.clear()
  }

  #touch(): void {
    clearTimeout(this.#timer)
    if (!this.#on) return
    this.#timer = setTimeout(() => this.#detach(), this.#idle)
    this.#timer.unref()
  }

  #collect({ resource, contains, kinds, player }: Filter, since: number, limit: number, origin: number) {
    const needle = contains?.toLowerCase()
    const found = this.#lines.filter(
      (line) =>
        line.seq > since &&
        (line.life === undefined || line.life === resource) &&
        (resource === undefined || line.life === resource || line.res.includes(resource)) &&
        (kinds === undefined || kinds.length === 0 || kinds.includes(line.kind)) &&
        (player === undefined || line.player === undefined || line.player === player) &&
        (needle === undefined || `${line.name} ${line.args ?? ''} ${line.reply ?? ''} ${line.error ?? ''}`.toLowerCase().includes(needle)),
    )
    const shown = found.slice(0, Math.max(1, limit))
    const omitted = found.length - shown.length
    const cursor = omitted > 0 ? shown.at(-1)!.seq : this.#seq
    this.#read = cursor
    return {
      running: this.#on,
      lines: shown.map((line) => output(line, origin)),
      cursor,
      ...(omitted > 0 ? { omitted } : {}),
      ...(this.#dropped > 0 ? { dropped: this.#dropped } : {}),
    }
  }

  #push(line: Omit<Line, 'seq'>): Line {
    const last = this.#lines.at(-1)
    if (last !== undefined && last.seq > this.#read && line.kind !== 'nui_callback' && same(last, line)) {
      last.times = (last.times ?? 1) + 1
      return last
    }
    const added: Line = { ...line, seq: ++this.#seq }
    this.#lines.push(added)
    if (this.#lines.length > KEEP) {
      this.#lines.shift()
      this.#dropped++
    }
    return added
  }

  #attach(): void {
    if (this.#on) return
    this.#on = true
    this.#watch(this.#host.server, undefined)
    for (const { manager, number } of this.#host.clients()) this.#watch(manager, number)
    const client = this.#host.database()
    if (client !== undefined) this.database(client)
  }

  #detach(): void {
    this.#on = false
    clearTimeout(this.#timer)
    for (const undos of this.#undo.values()) for (const undo of undos) undo()
    this.#undo.clear()
  }

  /** Um player que entra durante a gravação também conta. */
  join(manager: ResourceManager, player: number): void {
    if (this.#on) this.#watch(manager, player)
  }

  leave(manager: ResourceManager): void {
    for (const undo of this.#undo.get(manager) ?? []) undo()
    this.#undo.delete(manager)
  }

  #watch(manager: ResourceManager, player: number | undefined): void {
    const undo: (() => void)[] = []
    this.#undo.set(manager, undo)
    const { events, states, console, defaultConsole, nui } = manager
    const event = events.onTrigger.connect((name, payload, source) => void this.#event(manager, player, name, payload, source))
    undo.push(() => events.onTrigger.disconnect(event))
    const bag = states.onChange.connect((source, name, key, value, replicated) => void this.#bag(manager, player, source, name, key, value, replicated))
    undo.push(() => states.onChange.disconnect(bag))
    this.#wrap(undo, console.commands as unknown as Record<string, Method>, 'invokeDirect', (name, args, source) => {
      // O comando que um client manda ao servidor já foi contado nele.
      if (player === undefined && source !== '') return
      const known = console.commands.has(String(name)) || defaultConsole.commands.has(String(name)) || this.#host.server.console.commands.has(String(name))
      const from = manager.currentResource?.name
      const given = args as readonly string[]
      this.#push({
        at: this.#host.now(),
        kind: 'command',
        way: player === undefined ? 'server' : 'client',
        name: String(name),
        ...(given.length > 0 ? { args: cut(JSON.stringify(given), CUT.args) } : {}),
        // O passo `command` do agente sai da bridge: dizer isso não ajuda ninguém.
        ...(from === undefined || from === 'agent_bridge' ? {} : { from: at(from, player) }),
        ...(known ? {} : { handled: false }),
        ...(player === undefined ? {} : { player }),
        res: from === undefined ? [] : [from],
      })
    })
    if (nui !== undefined && player !== undefined) {
      const message = nui.onMessage.connect((resource, json) => void this.#message(player, resource, json))
      undo.push(() => nui.onMessage.disconnect(message))
    }
    const { oxmysql } = manager
    if (player === undefined && oxmysql !== undefined) {
      // O export diz quem pediu; a query só chega ao banco no tick seguinte.
      const target = oxmysql as unknown as Record<string, Method>
      const note = (resource: unknown, sql: unknown) => {
        if (typeof sql !== 'string') return
        const key = shape(sql)
        const queue = this.#callers.get(key)
        if (queue === undefined) this.#callers.set(key, [String(resource)])
        else if (queue.length < 20) queue.push(String(resource))
      }
      this.#wrap(undo, target, 'query', (_token, _type, resource, sql) => note(resource, sql))
      this.#wrap(undo, target, 'execute', (_token, resource, sql) => note(resource, sql))
      this.#wrap(undo, target, 'transaction', (_token, resource, queries) => {
        for (const each of Array.isArray(queries) ? queries : []) {
          note(resource, typeof each === 'string' ? each : Array.isArray(each) ? each[0] : ((each as { query?: unknown })?.query ?? (each as { sql?: unknown })?.sql))
        }
      })
    }
  }

  /** Põe `run` antes de um método, só neste objeto; desfazer devolve o que ele tinha. */
  #wrap(undo: (() => void)[], target: Record<string, Method>, method: string, run: Method): void {
    const own = Object.hasOwn(target, method) ? target[method] : undefined
    const original = target[method]!
    target[method] = function (this: unknown, ...args: unknown[]) {
      run(...args)
      return original.apply(this, args)
    }
    undo.push(() => {
      if (own === undefined) delete target[method]
      else target[method] = own
    })
  }

  /** O banco dos scripts: cada comando que passa por uma conexão dele. */
  database(client: DatabaseClient): void {
    if (!this.#on || this.#undo.has(undefined)) return
    const undo: (() => void)[] = []
    this.#undo.set(undefined, undo)
    const target = client as unknown as Record<string, Method>
    const own = Object.hasOwn(target, 'connection') ? target.connection : undefined
    const original = client.connection
    client.connection = (): DatabaseConnection => {
      const inner = original.call(client)
      return {
        query: (sql, values) => this.#query(sql, values, () => inner.query(sql, values)),
        execute: (sql, values) => this.#query(sql, values, () => inner.execute(sql, values)),
        statement: (sql, values) => this.#query(sql, values, () => inner.statement(sql, values)),
        blocked: (sql) => inner.blocked(sql),
        release: () => inner.release(),
      }
    }
    undo.push(() => {
      if (own === undefined) delete target.connection
      else target.connection = own
    })
  }

  #query<T>(sql: string, values: unknown, run: () => T): T {
    if (!this.#on || /^\s*(START TRANSACTION|COMMIT)\b/i.test(sql)) return run()
    const queue = this.#callers.get(shape(sql))
    const from = queue === undefined ? undefined : queue.length > 1 ? queue.shift() : queue[0]
    const started = performance.now()
    const record = (more: Pick<Line, 'rows' | 'affected' | 'error'>) => {
      const params = values === undefined || values === null || (Array.isArray(values) && values.length === 0) ? undefined : JSON.stringify(values, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value))
      this.#push({
        at: this.#host.now(),
        kind: 'query',
        name: cut(sql.replace(/\s+/g, ' ').trim(), CUT.args),
        ...(params === undefined ? {} : { args: cut(params, CUT.reply) }),
        ...(from === undefined ? {} : { from }),
        ...more,
        ms: Math.round((performance.now() - started) * 10) / 10,
        res: from === undefined ? [] : [from],
      })
    }
    let result: T
    try {
      result = run()
    } catch (error) {
      record({ error: cut((error as Error).message, CUT.error) })
      throw error
    }
    const answer = result as { rows?: unknown[]; affectedRows?: number } | unknown[] | null
    if (Array.isArray(answer)) record({ rows: answer.length })
    else if (answer?.rows !== undefined) record({ rows: answer.rows.length })
    else record({ affected: answer?.affectedRows ?? 0 })
    return result
  }

  /** Quem trata um evento num processo, pelo nome. */
  #handlers(manager: ResourceManager, name: string): string[] {
    const found: string[] = []
    for (const resource of manager.resources) if (resource.state !== 'stopped' && resource.name !== 'agent_bridge' && resource.handledEvents.has(name)) found.push(resource.name)
    return found
  }

  /** Os eventos do próprio processo. Os de rede contam na saída (`sent`), para não aparecerem duas vezes. */
  #event(manager: ResourceManager, player: number | undefined, name: string, payload: Uint8Array, source: string): void {
    if (source.startsWith('net:') || INTERNAL.test(name)) return
    const from = manager.currentResource?.name
    const handlers = this.#handlers(manager, name)
    // O que o motor dispara e ninguém ouve é ruído; o que um script dispara e ninguém ouve é o erro de digitação.
    if (from === undefined && handlers.length === 0) return
    const args = decoded(payload)
    const life = LIFECYCLE.test(name) ? /^\["([^"]*)"/.exec(args)?.[1] : undefined
    this.#push({
      at: this.#host.now(),
      kind: 'event',
      way: player === undefined ? 'local server' : 'local client',
      name,
      ...(args === '[]' ? {} : { args: cut(args, CUT.args) }),
      ...(from === undefined ? {} : { from: at(from, player) }),
      ...(handlers.length === 0 ? { handled: false } : { to: handlers.map((each) => at(each, player)).join(', ') }),
      ...(player === undefined ? {} : { player }),
      res: from === undefined ? handlers : [from, ...handlers],
      ...(life === undefined ? {} : { life }),
    })
  }

  /** Um Trigger*Event pela rede, na hora em que o script o chama, com os argumentos da native. */
  sent(manager: ResourceManager, native: string, args: readonly unknown[]): void {
    const down = native.includes('Client')
    if (!this.#on || (!down && !native.includes('Server'))) return
    const name = String(args[0])
    if (INTERNAL.test(name)) return
    const [payload, length] = (down ? args.slice(2) : args.slice(1)) as [Uint8Array | null, number]
    const json = payload === null ? '[]' : decoded(payload.subarray(0, length))
    const clients = [...this.#host.clients()]
    const source = manager.currentResource?.name
    const sender = down ? undefined : clients.find((client) => client.manager === manager)?.number
    let player = sender
    let to: string
    let handlers: string[]
    if (down) {
      const target = String(args[1])
      const reached = target === '-1' ? clients : clients.filter((client) => String(client.player.netId) === target)
      player = target === '-1' ? undefined : reached[0]?.number
      handlers = [...new Set(reached.flatMap((client) => this.#handlers(client.manager, name)))]
      to =
        target === '-1'
          ? 'all players'
          : player === undefined
            ? `source ${target} (no such player)`
            : handlers.length === 0
              ? `player ${player}`
              : handlers.map((each) => at(each, player)).join(', ')
    } else {
      handlers = this.#handlers(this.#host.server, name)
      to = handlers.join(', ')
    }
    this.#push({
      at: this.#host.now(),
      kind: 'event',
      way: down ? 'server>client' : 'client>server',
      name,
      ...(json === '[]' ? {} : { args: cut(json, CUT.args) }),
      ...(source === undefined ? {} : { from: at(source, sender) }),
      ...(to === '' ? {} : { to }),
      ...(handlers.length === 0 ? { handled: false } : {}),
      ...(player === undefined ? {} : { player }),
      res: source === undefined ? handlers : [source, ...handlers],
    })
  }

  #message(player: number, resource: string, json: string): void {
    let name = resource
    try {
      const data = JSON.parse(json) as { action?: unknown; type?: unknown; event?: unknown } | null
      const said = data?.action ?? data?.type ?? data?.event
      if (typeof said === 'string') name = said
    } catch {
      // O motor só entrega JSON válido; o nome da resource serve.
    }
    this.#push({ at: this.#host.now(), kind: 'nui_message', name, args: cut(json, CUT.args), from: at(resource, player), player, res: [resource] })
  }

  /** Um fetch da página de uma resource, com o que o script respondeu. */
  nui(player: number, resource: string, request: NuiRequest, answer: Promise<NuiResponse>): void {
    if (!this.#on || resource === 'agent_bridge') return
    const body = new TextDecoder().decode(request.body.subarray(0, HUGE))
    const started = this.#host.now()
    const line = this.#push({
      at: started,
      kind: 'nui_callback',
      name: request.path.slice(1),
      ...(body === '' ? {} : { args: cut(body, CUT.args) }),
      to: at(resource, player),
      pending: true,
      player,
      res: [resource],
    })
    void answer.then(
      ({ status, body }) => {
        delete line.pending
        line.ms = Math.round(this.#host.now() - started)
        if (status === 404) line.handled = false
        else line.reply = cut(new TextDecoder().decode(body.subarray(0, HUGE)), CUT.reply)
      },
      () => {},
    )
  }

  #bag(manager: ResourceManager, player: number | undefined, source: number, bag: string, key: string, value: unknown, replicated: boolean): void {
    // O client replicado aparece no servidor; o que o servidor manda volta aqui igual ao que ele já tem.
    if (player !== undefined && (replicated || source !== 0)) return
    const from = manager.currentResource?.name
    if (player !== undefined && from === undefined) return
    const json = toJson(value as Parameters<typeof toJson>[0]) ?? '?'
    this.#push({
      at: this.#host.now(),
      kind: 'statebag',
      way: player !== undefined || source !== 0 ? 'client' : 'server',
      name: `${bag} ${key}`,
      args: cut(json, CUT.args),
      ...(from === undefined ? {} : { from: at(from, player) }),
      ...(player === undefined ? {} : { player }),
      res: from === undefined ? [] : [from],
    })
  }
}

/** `painel@2`: a resource no client do player 2; sem número, no servidor. */
const at = (resource: string, player: number | undefined) => (player === undefined ? resource : `${resource}@${player}`)

const same = (a: Line, b: Omit<Line, 'seq'>) =>
  (['kind', 'way', 'name', 'args', 'from', 'to', 'handled', 'rows', 'affected', 'error'] as const).every((key) => a[key] === b[key])

/** O que o agente lê: o tempo desde o começo, os argumentos como valores quando couberam, e nada vazio. */
function output({ seq: _seq, at: time, player: _player, res: _res, life: _life, args, reply, kind, ...line }: Line, origin: number) {
  const value = (text: string) => {
    try {
      return JSON.parse(text) as unknown
    } catch {
      return text
    }
  }
  return {
    t: Math.round(time - origin),
    kind,
    ...line,
    ...(args === undefined ? {} : { args: value(args) }),
    ...(reply === undefined ? {} : { reply: value(reply) }),
  }
}
