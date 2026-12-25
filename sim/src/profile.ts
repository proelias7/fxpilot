import type { ResourceManager } from '../engine/src/core/engine/index.ts'
import type { Resource } from '../engine/src/core/engine/resource.ts'

/**
 * Quanto cada resource custa e em que ponto do código dela: cada thread, handler de evento e callback é um lugar
 * (arquivo e linha da função), com o tempo, as natives, os eventos e as queries que saíram dele. As contagens são as
 * mesmas no jogo; o tempo é o do emulador, e serve para comparar.
 */

/** As medidas valem pelos últimos WINDOW ms do relógio do jogo, guardados em baldes de até BUCKET ms. */
const BUCKET = 5000
const WINDOW = 60_000
/** Subir uma resource custa caro uma vez só: o que ela faz nestes primeiros ms fica fora. */
const WARM_UP = 10_000
/** Uma thread que segura o jogo por mais que isto, em ms, de uma vez só. */
export const HITCH = { client: 8, server: 20 } as const
const MAX_SITES = 4000
const MAX_QUERIES = 200

/** Conferência da memória: de quanto em quanto tempo, e quanto ela tem de subir para valer, em bytes. */
const LEAK = { every: 30_000, step: 64 * 1024, total: 256 * 1024, rest: 300_000 } as const

export type Kind = 'thread' | 'timeout' | 'event' | 'call' | 'nui' | 'other'

export interface Place {
  /** `resource/caminho.lua`. */
  readonly file: string
  readonly line: number
}

/** O que o perfil lê de uma native do motor. */
interface Native {
  readonly luaName: string
}

interface Calls {
  readonly name: string
  /** Só vale no frame em que é chamada: quem a usa precisa mesmo rodar a cada frame. */
  readonly perFrame: boolean
  n: number
  /** Quantas desde o começo. */
  seen: number
  /** De que linha ela é chamada, vista numa das chamadas repetidas. */
  place: Place | undefined
}

interface Counted {
  n: number
  /** Quantas no mesmo tick, e o maior número delas. */
  tick: number
  now: number
  burst: number
  place: Place | undefined
  /** A linha de outra resource que levou a esta. */
  via: Place | undefined
}

/** O que aconteceu num lugar durante um balde. */
interface Slice {
  readonly bucket: number
  readonly ms: number
  readonly turns: number
  readonly ticks: number
  readonly slow: number
  readonly peak: number
  readonly alloc: number
  readonly draws: number
  readonly natives: readonly (readonly [Calls, number])[]
  readonly events: readonly (readonly [string, number])[]
  readonly queries: readonly (readonly [string, number, number])[]
}

class Site {
  readonly natives = new Map<Native, Calls>()
  readonly events = new Map<string, Counted>()
  readonly queries = new Map<string, Counted>()
  readonly history: Slice[] = []
  /** ms gastos com cada número de players. */
  readonly byPlayers = new Map<number, number>()
  /** Onde fica o Wait curto da thread. */
  wait: Place | undefined
  ms = 0
  turns = 0
  /** Em quantos ticks rodou, e o último deles. */
  ticks = 0
  lastTick = -1
  firstTick: number
  slow = 0
  peak = 0
  alloc = 0
  /** Vezes em que ela, ou quem ela chamou, desenhou ou leu um controle. */
  draws = 0
  readonly record: Record
  readonly kind: Kind
  readonly name: string
  readonly place: Place | undefined

  constructor(record: Record, kind: Kind, name: string, place: Place | undefined, tick: number) {
    this.record = record
    this.kind = kind
    this.name = name
    this.place = place
    this.firstTick = tick
  }

  clear(): void {
    this.ms = this.turns = this.ticks = this.slow = this.peak = this.alloc = this.draws = 0
    for (const calls of this.natives.values()) calls.n = 0
    for (const counted of [...this.events.values(), ...this.queries.values()]) counted.n = counted.burst = 0
  }

  slice(bucket: number): Slice | undefined {
    if (this.turns === 0 && this.ms === 0) return undefined
    const { ms, turns, ticks, slow, peak, alloc, draws } = this
    return {
      bucket,
      ms,
      turns,
      ticks,
      slow,
      peak,
      alloc,
      draws,
      natives: [...this.natives.values()].filter(({ n }) => n > 0).map((calls) => [calls, calls.n] as const),
      events: [...this.events].filter(([, { n }]) => n > 0).map(([name, { n }]) => [name, n] as const),
      queries: [...this.queries].filter(([, { n }]) => n > 0).map(([sql, { n, burst }]) => [sql, n, burst] as const),
    }
  }
}

/** Uma conferência da memória depois de uma limpeza completa do Lua. */
interface Floor {
  readonly at: number
  readonly bytes: number
}

class Record {
  readonly resource: Resource
  sites: Site[] = []
  /** O que roda sem um lugar conhecido: JavaScript e o que o motor faz pela resource. */
  other: Site
  /** Quando os scripts começaram, no relógio do processo, e se já passou a subida deles. */
  born = 0
  warm = false
  warmTick = 0
  memory = 0
  /** A memória do JavaScript, e quando foi lida. */
  heap = 0
  heapAt = -Infinity
  /** O tempo do balde contando o que ela chamou em outras resources, e o de cada balde. */
  inclusive = 0
  inclusives: { readonly bucket: number; readonly ms: number }[] = []
  /** A menor memória vista desde a última conferência, e a da anterior. */
  low = Infinity
  lastLow = Infinity
  nextCheck = 0
  floors: Floor[] = []

  constructor(resource: Resource) {
    this.resource = resource
    this.other = new Site(this, 'other', '', undefined, 0)
    this.sites.push(this.other)
  }

  /** Os números de antes de um restart não valem para o código novo. */
  reset(now: number, tick: number): void {
    this.other = new Site(this, 'other', '', undefined, tick)
    this.sites = [this.other]
    this.inclusive = 0
    this.inclusives = []
    this.heapAt = -Infinity
    this.born = now
    this.warm = false
    this.forgetMemory(now)
  }

  forgetMemory(now: number): void {
    this.low = this.lastLow = Infinity
    this.floors = []
    this.nextCheck = now + WARM_UP + LEAK.every
  }
}

const PER_FRAME =
  /^(Draw|Disable|Enable(All)?Control|HideHud|ShowHud|Is(Disabled)?Control|Get(Disabled)?Control|SetText|(Begin|End|Add)Text|SetInput|SetCam|SetGameplayCam|SetFollow|InvalidateIdle|SetParticleFx|SetEntityVelocity|SetEntityCoordsNoOffset|SetPedMoveRate|SetMouse|SetScriptGfx|SetDrawOrigin|ClearDrawOrigin|PushScaleform|BeginScaleform|RestrictHud|BlockWeaponWheel|SetPauseMenu|ReplaceHud|OverrideLod|ScreenDraw|IsUsingKeyboard|IsRawKey)|ThisFrame|Multiplier|Density/

/** O perfil de um processo: o servidor ou um client. O motor o avisa pelos trechos de fixes-profile.mjs. */
export class Profile {
  readonly #manager: ResourceManager
  readonly #players: () => number
  readonly #records = new Map<Resource, Record>()
  /** Os lugares que estão rodando, um dentro do outro, com quanto cada um já tinha gasto ao começar. */
  readonly #running: Site[] = []
  readonly #before: number[] = []
  readonly #used: number[] = []
  /** Até onde `#running` ia quando o motor entrou em cada resource. */
  readonly #entered: number[] = []
  /** De quem é cada entrada, e quando foi. */
  readonly #entries: { readonly record: Record; readonly at: number }[] = []
  #last = 0
  #tick = 0
  #bucket = 0
  #bucketTick = 0
  #bucketAt = 0
  #nextSample = 0
  #count = 0
  /** Os baldes que ainda valem. */
  #buckets: { readonly id: number; readonly ticks: number; readonly ms: number; readonly from: number; readonly at: number }[] = []
  /** Ticks com cada número de players. */
  readonly #ticksByPlayers = new Map<number, number>()
  #paused = false

  /** Quanto dura um tick, em ms. No client muda com o limite de FPS. */
  frame: number

  constructor(manager: ResourceManager, players: () => number) {
    this.#manager = manager
    this.frame = manager.side === 'server' ? 50 : 1000 / 60
    this.#players = players
    Object.assign(manager, { profile: this })
    Object.assign(manager.natives, { counted: (native: Native) => this.#native(native) })
  }

  get side(): 'client' | 'server' {
    return this.#manager.side
  }

  #record(resource: Resource): Record {
    let record = this.#records.get(resource)
    if (record === undefined) this.#records.set(resource, (record = new Record(resource)))
    return record
  }

  started(resource: Resource): void {
    this.#record(resource).reset(this.#manager.time(), this.#tick)
  }

  /** Esquece o que mediu, para comparar antes e depois de uma mudança. */
  reset(): void {
    const now = this.#manager.time()
    this.#rotate(now)
    this.#buckets = []
    this.#ticksByPlayers.clear()
    for (const record of this.#records.values()) {
      record.forgetMemory(now - WARM_UP)
      record.inclusives = []
      for (const site of record.sites) {
        site.history.length = 0
        site.byPlayers.clear()
        site.firstTick = this.#tick
      }
    }
  }

  /** O tempo desde a última vez é de quem estava rodando. */
  charge(now: number): void {
    const site = this.#running[this.#running.length - 1]
    if (site !== undefined && !this.#paused) site.ms += now - this.#last
    this.#last = now
  }

  push(resource: Resource): void {
    const record = this.#record(resource)
    this.#entered.push(this.#running.length)
    this.#entries.push({ record, at: this.#last })
    this.#open(record.other)
  }

  /** Uma falha pode sair de uma thread sem passar pelo fim dela. */
  pop(): void {
    const depth = this.#entered.pop() ?? 0
    const entry = this.#entries.pop()
    // Só a entrada de fora conta: as de dentro já estão no tempo dela.
    if (entry !== undefined && !this.#paused && !this.#entries.some(({ record }) => record === entry.record)) entry.record.inclusive += this.#last - entry.at
    this.#running.length = this.#before.length = this.#used.length = depth
  }

  #open(site: Site): void {
    this.#running.push(site)
    this.#before.push(site.ms)
    this.#used.push(0)
  }

  /** O que os scripts de uma resource contam. */
  scripts(resource: Resource) {
    const record = this.#record(resource)
    return {
      site: (kind: string, name: string, file: string, line: number): number => {
        if (record.sites.length >= MAX_SITES) return 0
        record.sites.push(new Site(record, kind as Kind, name, file === '' ? undefined : { file, line }, this.#tick))
        return record.sites.length - 1
      },
      enter: (id: number): void => {
        this.charge(performance.now())
        const site = record.sites[id] ?? record.other
        const at = this.#running.length - 1
        const { other } = record
        this.#open(site)
        // Abrir os argumentos de um evento ou de uma chamada também é custo dela.
        if (this.#running[at] === other && site !== other && site.kind !== 'thread' && site.kind !== 'timeout') {
          const before = Math.min(this.#before[at]!, other.ms)
          site.ms += other.ms - before
          other.ms = before
        }
        this.#used[this.#used.length - 1] = resource.runtime?.state.memoryUsed ?? 0
      },
      leave: (_wait: number): void => {
        const now = performance.now()
        this.charge(now)
        const site = this.#running.pop()
        const before = this.#before.pop()!
        const used = this.#used.pop()!
        if (site === undefined) return
        const took = site.ms - before
        site.turns++
        if (site.lastTick !== this.#tick) {
          site.lastTick = this.#tick
          site.ticks++
        }
        if (took > site.peak) site.peak = took
        if (took > HITCH[this.side]) site.slow++
        const more = (resource.runtime?.state.memoryUsed ?? 0) - used
        if (more > 0) site.alloc += more
      },
      waitsAt: (id: number, file: string, line: number): void => {
        const site = record.sites[id]
        if (site !== undefined) site.wait = { file, line }
      },
    }
  }

  #native(native: Native): void {
    const site = this.#running[this.#running.length - 1]
    if (site === undefined) return
    let calls = site.natives.get(native)
    if (calls === undefined) {
      const name = native.luaName
      site.natives.set(native, (calls = { name, perFrame: PER_FRAME.test(name), n: 0, seen: 0, place: undefined }))
    }
    calls.n++
    calls.seen++
    // Quem chama a função que desenha também precisa rodar a cada frame.
    if (calls.perFrame) for (const each of this.#running) each.draws++
    if (calls.seen === 16) calls.place = this.#frames(site.record.resource.name)[0]
  }

  /** As linhas dos scripts que estão rodando, da mais de dentro para fora, a partir da primeira da resource. */
  #frames(resource: string): Place[] {
    // Os arquivos das resources vêm com um @ na frente; os sem ele são do motor.
    const frames = (this.#manager as unknown as { frames(): Place[] })
      .frames()
      .filter(({ file }) => file.startsWith('@') && !file.startsWith('@oxmysql/'))
      .map(({ file, line }) => ({ file: file.slice(1), line }))
    const own = frames.findIndex(({ file }) => file.startsWith(`${resource}/`))
    return own === -1 ? frames : frames.slice(own)
  }

  #once(counts: Map<string, Counted>, key: string, resource: string): Counted {
    let counted = counts.get(key)
    if (counted === undefined) {
      const frames = this.#frames(resource)
      const [place] = frames
      const via = place && frames.find(({ file }) => file.split('/')[0] !== place.file.split('/')[0])
      counts.set(key, (counted = { n: 0, tick: -1, now: 0, burst: 0, place, via }))
    }
    counted.n++
    if (counted.tick !== this.#tick) {
      counted.tick = this.#tick
      counted.now = 0
    }
    counted.burst = Math.max(counted.burst, ++counted.now)
    return counted
  }

  /** Um evento que o script disparou: `way` diz para onde. */
  event(way: 'server' | 'client' | 'local', name: string): void {
    const site = this.#running[this.#running.length - 1]
    if (site === undefined || name.startsWith('__cfx') || site.events.size >= MAX_QUERIES) return
    this.#once(site.events, `${way} ${name}`, site.record.resource.name)
  }

  /** Uma query que chegou ao oxmysql: ela é de quem o chamou. */
  query(method: string, values: unknown): void {
    if (!Array.isArray(values)) return
    const given: unknown = values[method === 'query' || method === 'transactionQuery' ? 2 : 1]
    const sql = method === 'transaction' && Array.isArray(given) ? 'transaction' : given
    if (typeof sql !== 'string' || !/^(query|execute|transaction|transactionQuery)$/.test(method)) return
    for (let i = this.#running.length - 1; i >= 0; i--) {
      const site = this.#running[i]!
      if (site.record.resource.name === 'oxmysql' || (site === site.record.other && i > 0 && this.#running[i - 1]!.record === site.record)) continue
      if (site.queries.size < MAX_QUERIES) this.#once(site.queries, shape(sql), site.record.resource.name)
      return
    }
  }

  /** O começo de um tick do processo. */
  tick(): void {
    this.#tick++
    const now = this.#manager.time()
    const count = this.#players()
    if (now - this.#bucketAt >= BUCKET || count !== this.#count) this.#rotate(now)
    this.#count = count
    if (now >= this.#nextSample) {
      this.#nextSample = now + 1000
      this.#sample(now)
    }
  }

  #rotate(now: number): void {
    const ticks = this.#tick - this.#bucketTick
    const id = this.#bucket++
    while (this.#buckets.length > 0 && this.#buckets[0]!.at <= now - WINDOW) this.#buckets.shift()
    const oldest = this.#buckets[0]?.id ?? id
    let ms = 0
    for (const [resource, record] of this.#records) {
      if (resource.state === 'uninitialized') this.#records.delete(resource)
      if (record.warm && record.inclusive > 0) record.inclusives.push({ bucket: id, ms: record.inclusive })
      while (record.inclusives.length > 0 && record.inclusives[0]!.bucket < oldest) record.inclusives.shift()
      record.inclusive = 0
      for (const site of record.sites) {
        const slice = record.warm ? site.slice(id) : undefined
        if (slice !== undefined) {
          ms += slice.ms
          site.history.push(slice)
          site.byPlayers.set(this.#count, (site.byPlayers.get(this.#count) ?? 0) + slice.ms)
        }
        while (site.history.length > 0 && site.history[0]!.bucket < oldest) site.history.shift()
        site.clear()
      }
    }
    if (ticks > 0) {
      this.#buckets.push({ id, ticks, ms, from: this.#bucketTick, at: now })
      this.#ticksByPlayers.set(this.#count, (this.#ticksByPlayers.get(this.#count) ?? 0) + ticks)
    }
    this.#bucketTick = this.#tick
    this.#bucketAt = now
  }

  #sample(now: number): void {
    let checked = false
    for (const record of this.#records.values()) {
      if (!record.warm && now - record.born >= WARM_UP && record.resource.state === 'started') {
        record.warm = true
        record.warmTick = this.#tick
        for (const site of record.sites) site.clear()
        record.inclusive = 0
      }
      const { runtime } = record.resource
      if (runtime === null || runtime.state.closed || runtime.state.dead !== undefined) continue
      record.memory = runtime.state.memoryUsed
      record.low = Math.min(record.low, record.memory)
      // Uma limpeza completa por vez: numa resource grande ela leva dezenas de ms.
      if (now < record.nextCheck || checked) continue
      const grew = record.low - record.lastLow
      const suspect = record.floors.length > 0 || grew > LEAK.step
      record.lastLow = record.low
      record.low = Infinity
      record.nextCheck = now + LEAK.every
      if (!suspect) continue
      checked = true
      this.#paused = true
      try {
        record.resource.enter(() => runtime.state.collectGarbage(), runtime)
      } finally {
        this.#paused = false
      }
      const bytes = runtime.state.memoryUsed
      const last = record.floors.at(-1)
      if (last === undefined || bytes - last.bytes > LEAK.step) record.floors.push({ at: now, bytes })
      else {
        // Era só lixo à espera de limpeza.
        record.floors = []
        record.lastLow = Infinity
        record.nextCheck = now + LEAK.rest
      }
      if (record.floors.length > 10) record.floors.splice(1, 1)
    }
  }

  /** Medir a memória do JavaScript custa: uma vez a cada 10 s, só para quem está lendo, e umas poucas por leitura. */
  #heaps(now: number): void {
    const until = performance.now() + 20
    for (const record of this.#records.values()) {
      if (now - record.heapAt < 10_000) continue
      if (performance.now() > until) return
      const runtimes = record.resource.runtimes as readonly { readonly heapUsed?: number }[]
      record.heap = record.resource.state === 'started' ? runtimes.reduce((sum, runtime) => sum + (runtime.heapUsed ?? 0), 0) : 0
      record.heapAt = now
    }
  }

  /** O que se sabe agora. */
  read(): Reading {
    this.#heaps(this.#manager.time())
    const now = this.#manager.time()
    if (now - this.#bucketAt >= 1000) this.#rotate(now)
    const buckets = this.#buckets
    const ticks = buckets.reduce((sum, bucket) => sum + bucket.ticks, 0)
    const records = [...this.#records.values()].filter(({ warm, resource }) => warm && resource.state === 'started')
    const { frame } = this
    return {
      side: this.side,
      ticks,
      frame,
      ms: buckets.reduce((sum, bucket) => sum + bucket.ms, 0),
      ticksByPlayers: this.#ticksByPlayers,
      warming: [...this.#records.values()].filter(({ warm, resource }) => !warm && resource.state === 'started' && resource.runtimes.length > 0).length,
      resources: records.map((record) => ({
        name: record.resource.name,
        ticks: buckets.reduce((sum, bucket) => sum + since(bucket, record.warmTick), 0),
        memory: record.memory + record.heap,
        inclusive: record.inclusives.reduce((sum, { ms }) => sum + ms, 0),
        floors: record.floors,
        sites: record.sites.filter(({ history }) => history.length > 0).map((site) => summary(site, buckets, frame)),
      })),
    }
  }
}

export interface Reading {
  readonly side: 'client' | 'server'
  readonly ticks: number
  /** Quanto dura um tick no relógio do jogo, em ms. */
  readonly frame: number
  readonly ms: number
  readonly ticksByPlayers: ReadonlyMap<number, number>
  /** Resources que acabaram de subir e ainda não contam. */
  readonly warming: number
  readonly resources: readonly {
    readonly name: string
    /** Ticks medidos desde que ela subiu. */
    readonly ticks: number
    /** Do Lua e do JavaScript, em bytes. */
    readonly memory: number
    /** ms, contando o que ela chamou em outras resources. */
    readonly inclusive: number
    readonly floors: readonly Floor[]
    readonly sites: readonly Summary[]
  }[]
}

export type Summary = ReturnType<typeof summary>

interface Bucket {
  readonly id: number
  readonly ticks: number
  /** O tick em que ele começou. */
  readonly from: number
}

/** Quantos ticks do balde vieram a partir de `tick`. */
const since = ({ ticks, from }: Bucket, tick: number) => Math.max(0, ticks - Math.max(0, tick - from))

/** Quanto tempo algo precisa durar para a taxa dele valer: uma rajada mais curta é diluída nele, em ms. */
const SUSTAINED = 8000

/** Quantas vezes aconteceu e em quantos ticks: só os baldes em que aconteceu, para um menu aberto por pouco tempo contar inteiro. */
class Rate {
  n = 0
  ticks = 0
  burst = 0

  add(n: number, ticks: number, burst = 0): void {
    this.n += n
    this.ticks += ticks
    this.burst = Math.max(this.burst, burst)
  }

  perSecond(frame: number): number {
    return (this.n * 1000) / Math.max(SUSTAINED, this.ticks * frame)
  }
}

function summary(site: Site, buckets: readonly Bucket[], frame: number) {
  const { history } = site
  const sum = (of: (slice: Slice) => number) => history.reduce((total, slice) => total + of(slice), 0)
  const natives = new Map<Calls, Rate>()
  const events = new Map<string, Rate>()
  const queries = new Map<string, Rate>()
  const rate = <K>(rates: Map<K, Rate>, key: K) => {
    let found = rates.get(key)
    if (found === undefined) rates.set(key, (found = new Rate()))
    return found
  }
  /** Ticks dos baldes em que ela rodou em todos eles: um balde cortado no meio conta só a partir dela. */
  let everyTick = 0
  let turnsThen = 0
  for (const slice of history) {
    const bucket = buckets.find(({ id }) => id === slice.bucket)
    if (bucket === undefined) continue
    const ticks = since(bucket, Math.max(site.firstTick, site.record.warmTick))
    if (slice.ticks > 0 && slice.ticks >= ticks * 0.95) {
      everyTick += slice.ticks
      turnsThen += slice.turns
    }
    for (const [calls, n] of slice.natives) rate(natives, calls).add(n, ticks)
    for (const [name, n] of slice.events) rate(events, name).add(n, ticks)
    for (const [sql, n, burst] of slice.queries) rate(queries, sql).add(n, ticks, burst)
  }
  return {
    kind: site.kind,
    name: site.name,
    place: site.place,
    wait: site.wait,
    ms: sum((slice) => slice.ms),
    turns: sum((slice) => slice.turns),
    ticks: sum((slice) => slice.ticks),
    slow: sum((slice) => slice.slow),
    peak: Math.max(0, ...history.map(({ peak }) => peak)),
    alloc: sum((slice) => slice.alloc),
    draws: sum((slice) => slice.draws),
    everyTick,
    /** Quantas ao mesmo tempo, quando roda a cada tick. */
    copies: everyTick === 0 ? 0 : turnsThen / everyTick,
    byPlayers: site.byPlayers,
    natives: [...natives].map(([{ name, place }, found]) => ({ name, n: found.n, rate: found.perSecond(frame), place })).sort((a, b) => b.n - a.n),
    events: [...events].map(([key, found]) => ({ way: key.split(' ')[0]!, name: key.slice(key.indexOf(' ') + 1), n: found.n, rate: found.perSecond(frame), place: site.events.get(key)?.place })),
    queries: [...queries].map(([sql, found]) => ({ sql, n: found.n, rate: found.perSecond(frame), burst: found.burst, place: site.queries.get(sql)?.place, via: site.queries.get(sql)?.via })),
  }
}

/** A query sem os valores: a mesma, com outro id, é a mesma. */
function shape(sql: string): string {
  return sql
    .slice(0, 2000)
    .replace(/'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.)*"/g, '?')
    .replace(/\b\d+(\.\d+)?\b/g, '?')
    .replace(/\s+/g, ' ')
    .replace(/\(\s*\?(\s*,\s*\?)+\s*\)/g, '(?)')
    .trim()
    .slice(0, 240)
}
