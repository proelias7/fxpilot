import { HITCH, type Place, type Reading, type Summary } from './profile.ts'

/**
 * Do que o perfil mediu ao que está errado: cada problema diz a resource, o ponto do código e o motivo. "measured" é
 * uma contagem, igual no jogo; "suspect" sai do tempo do emulador, que não é o do FiveM, ou de um indício.
 */

export type Severity = 'high' | 'medium' | 'low'

export interface Problem {
  readonly kind: 'loop' | 'native' | 'nui' | 'event' | 'statebag' | 'query' | 'disk' | 'hitch' | 'heavy' | 'memory' | 'players'
  readonly severity: Severity
  readonly certainty: 'measured' | 'suspect'
  readonly resource: string
  readonly side: 'client' | 'server'
  /** Em quais players, para o que roda no client. */
  readonly players?: number[]
  readonly file?: string
  /** Falta quando o arquivo é uma linha só (ofuscado ou minificado): ali ela não aponta nada. */
  readonly line?: number
  /** O texto da linha, e o caminho do arquivo no disco. */
  readonly code?: string
  readonly path?: string
  /** O que roda ali: a thread, o evento, o callback. */
  readonly context?: string
  /** Os números, para a interface. */
  readonly data: Readonly<Record<string, number | string>>
  readonly text: string
  readonly fix: string
}

/** O que um lugar do código tem escrito. */
export type Source = (file: string) => { readonly path: string; readonly lines: readonly string[] } | undefined

/** Natives que leem ou gravam no disco, ou saem para a rede: caras no jogo e de graça aqui. */
const DISK = /^(LoadResourceFile|SaveResourceFile|SetResourceKvp\w*|PerformHttpRequest\w*|ExecuteCommand)$/
/** O oxmysql e a bridge aqui são do emulador, e não os do servidor. */
const OURS = new Set(['oxmysql', 'agent_bridge'])

/** Uma linha maior que isto é código ofuscado ou minificado. */
const PACKED = 2000
const packed = (source: Source, { file, line }: Place) => (source(file)?.lines[Math.max(0, line - 1)]?.length ?? 0) > PACKED

const round = (value: number, digits = 2) => Number(value.toFixed(digits))
const grade = (value: number, medium: number, high: number): Severity | undefined => (value >= high ? 'high' : value >= medium ? 'medium' : undefined)
const RANK = { high: 0, medium: 1, low: 2 } as const

const CONTEXT = { thread: 'thread', timeout: 'SetTimeout', event: 'evento', call: 'export ou callback', nui: 'callback da NUI', other: '' } as const
const contextOf = ({ kind, name }: Summary) => (kind === 'event' ? `evento ${name}` : CONTEXT[kind])

type Found = Omit<Problem, 'resource' | 'side' | 'players' | 'code' | 'path' | 'file' | 'line'> & { readonly place: Place | undefined }

function problemsOf({ sites, ticks }: Reading['resources'][number], reading: Reading, source: Source, total: number): Found[] {
  const { side, frame } = reading
  const found: Found[] = []
  for (const site of sites) {
    const context = contextOf(site)
    const add = (problem: Omit<Found, 'context'>) => found.push({ ...problem, ...(context === '' ? {} : { context }) })
    const natives = site.natives.reduce((sum, { n }) => sum + n, 0)
    /** O que ela custa enquanto roda. */
    const ms = site.ms / Math.max(1, site.ticks)

    // Dois segundos seguidos sem falhar um tick.
    if ((site.kind === 'thread' || site.kind === 'timeout') && site.everyTick * frame >= 2000 && (side === 'server' || site.draws < site.everyTick / 2)) {
      const perTick = natives / site.ticks
      // Num arquivo de uma linha só, threads diferentes têm o mesmo lugar: são vários loops, e não cópias de um.
      const mixed = site.place !== undefined && packed(source, site.place)
      const running = Math.round(site.copies)
      const copies = mixed ? 1 : running
      const line = mixed ? undefined : site.wait?.line
      const severity: Severity = ms >= 0.1 || perTick >= 50 || copies >= 10 ? 'high' : ms >= 0.02 || perTick >= 5 || copies >= 3 ? 'medium' : 'low'
      const wait = line === undefined ? '' : ` (Wait na linha ${line})`
      add({
        kind: 'loop',
        severity,
        certainty: 'measured',
        place: site.place,
        data: { copies, ...(mixed ? { loops: running } : {}), natives: round(perTick, 1), ms: round(ms, 3), ...(line === undefined ? {} : { wait: line }) },
        text: `${copies > 1 ? `${copies} cópias do loop rodam` : mixed && running > 1 ? `${running} loops rodam` : 'o loop roda'} a cada ${side === 'server' ? 'tick' : 'frame'}${wait}, com ${round(perTick, 1)} natives por vez, ${side === 'server' ? 'e o servidor não desenha nada' : 'e não desenhou nem leu controle'}`,
        fix: copies > 1 ? 'crie a thread uma vez só, ou encerre a anterior, e aumente o Wait' : `aumente o Wait (250 a 1000 ms), e só o reduza enquanto precisar`,
      })
    }

    for (const { name: native, rate, place } of site.natives) {
      const at = place ?? site.place
      if (native === 'SendNuiMessage' || native === 'SetStateBagValue') {
        const nui = native === 'SendNuiMessage'
        const severity = nui ? grade(rate, 15, 50) : grade(rate, 10, 50)
        if (severity === undefined) continue
        add({
          kind: nui ? 'nui' : 'statebag',
          severity,
          certainty: 'measured',
          place: at,
          data: { rate: round(rate, 1) },
          text: nui ? `manda ${round(rate, 1)} mensagens por segundo para a NUI` : `muda state bags ${round(rate, 1)} vezes por segundo, e cada mudança pode ir para a rede`,
          fix: 'guarde o último valor e mande só quando ele mudar',
        })
      } else if (DISK.test(native)) {
        const severity = grade(rate, 1, 5)
        if (severity !== undefined) add({ kind: 'disk', severity, certainty: 'measured', place: at, data: { native, rate: round(rate, 1) }, text: `chama ${native} ${round(rate, 1)} vezes por segundo`, fix: 'leia uma vez e guarde numa variável, ou grave em intervalos maiores' })
      } else {
        const perTick = (rate * frame) / 1000
        const severity = grade(perTick, 100, 500)
        if (severity !== undefined) {
          add({
            kind: 'native',
            severity,
            certainty: 'measured',
            place: at,
            data: { native, per_tick: Math.round(perTick) },
            text: `chama ${native} ${Math.round(perTick)} vezes por ${side === 'server' ? 'tick' : 'frame'}`,
            fix: 'chame uma vez e guarde o valor, ou olhe só o que está perto do player',
          })
        }
      }
    }

    for (const { way, name: event, rate, place } of site.events) {
      const severity = way === 'local' ? grade(rate, 55, 300) : grade(rate, 10, 30)
      if (severity === undefined) continue
      const to = way === 'local' ? '' : way === 'server' ? ' para o servidor' : ' para os clients'
      add({
        kind: 'event',
        severity,
        certainty: 'measured',
        place: place ?? site.place,
        data: { event, way, rate: round(rate, 1) },
        text: `dispara o evento ${event}${to} ${round(rate, 1)} vezes por segundo`,
        fix: way === 'local' ? 'chame a função direto, ou dispare só quando algo mudar' : 'junte os dados e mande em intervalos maiores, ou use uma state bag',
      })
    }

    for (const { sql, rate, burst, place, via } of site.queries) {
      const severity = [grade(burst, 10, 50), grade(rate, 2, 10)].filter((each) => each !== undefined).sort((a, b) => RANK[a] - RANK[b])[0]
      if (severity === undefined) continue
      const times = burst >= 10 ? `${burst} vezes no mesmo tick` : `${round(rate, 1)} vezes por segundo`
      add({
        kind: 'query',
        severity,
        certainty: 'measured',
        place: place ?? site.place,
        data: { sql, burst, rate: round(rate, 1), ...(via === undefined ? {} : { via: `${via.file}:${via.line}` }) },
        text: `repete a mesma query ${times}: ${sql.slice(0, 120)}${via === undefined ? '' : ` (chamada por ${via.file}:${via.line})`}`,
        fix: burst >= 10 ? 'busque tudo numa query só, com IN ou JOIN, fora do loop' : 'guarde o resultado na memória e grave em intervalos maiores',
      })
    }

    // Uma vez só pode ser a máquina ocupada com outra coisa.
    if (site.slow >= 2) {
      add({
        kind: 'hitch',
        severity: site.peak >= 50 ? 'high' : 'medium',
        certainty: 'suspect',
        place: site.place,
        data: { peak: round(site.peak, 1), times: site.slow },
        text: `segurou o jogo ${site.slow} vezes por mais de ${HITCH[side]} ms seguidos, até ${round(site.peak, 1)} ms no emulador`,
        fix: 'divida o trabalho com Wait(0) entre as partes, ou faça menos de cada vez',
      })
    }
  }

  const ms = sites.reduce((sum, site) => sum + site.ms, 0) / ticks
  const share = total === 0 ? 0 : Math.min(1, ms / total)
  const top = [...sites].filter(({ place }) => place !== undefined).sort((a, b) => b.ms - a.ms)[0]
  if (ms >= 0.1 && share >= 0.15 && top !== undefined) {
    found.push({
      kind: 'heavy',
      severity: ms >= 0.5 ? 'high' : 'medium',
      certainty: 'suspect',
      place: top.place,
      ...(contextOf(top) === '' ? {} : { context: contextOf(top) }),
      data: { ms: round(ms, 3), share: Math.round(share * 100), here: Math.round((top.ms / ticks / ms) * 100) },
      text: `é ${Math.round(share * 100)}% do tempo de todas as resources deste lado (${round(ms, 3)} ms no emulador), e ${Math.round((top.ms / ticks / ms) * 100)}% dele sai daqui`,
      fix: 'comece por este ponto, e confirme com o resmon no jogo',
    })
  }
  const crowd = crowded(sites, reading.ticksByPlayers)
  if (crowd !== undefined) found.push(crowd)
  return found
}

/** Se a resource custa bem mais com mais gente dentro. */
function crowded(sites: readonly Summary[], ticksByPlayers: ReadonlyMap<number, number>): Found | undefined {
  const counts = [...ticksByPlayers].filter(([players, ticks]) => players > 0 && ticks >= 200).map(([players]) => players).sort((a, b) => a - b)
  const [few, many] = [counts[0], counts.at(-1)]
  if (few === undefined || many === undefined || few === many) return undefined
  const cost = (site: Summary, players: number) => (site.byPlayers.get(players) ?? 0) / ticksByPlayers.get(players)!
  const total = (players: number) => sites.reduce((sum, site) => sum + cost(site, players), 0)
  const [before, after] = [total(few), total(many)]
  if (after < before * 2 || after - before < 0.05) return undefined
  const top = [...sites].sort((a, b) => cost(b, many) - cost(b, few) - (cost(a, many) - cost(a, few)))[0]!
  return {
    kind: 'players',
    severity: after - before >= 0.3 ? 'high' : 'medium',
    certainty: 'suspect',
    place: top.place,
    context: contextOf(top),
    data: { few, many, before: round(before, 3), after: round(after, 3) },
    text: `custa ${round(after / Math.max(before, 0.001), 1)}x mais com ${many} players do que com ${few} (${round(before, 3)} para ${round(after, 3)} ms no emulador)`,
    fix: 'procure aqui um loop por todos os players ou entidades, e um evento mandado para todos',
  }
}

function leaking(sites: readonly Summary[], floors: Reading['resources'][number]['floors']): Found | undefined {
  const [first, last] = [floors[0], floors.at(-1)]
  if (first === undefined || last === undefined || floors.length < 3 || last.bytes - first.bytes < 256 * 1024) return undefined
  const minutes = (last.at - first.at) / 60_000
  const rate = (last.bytes - first.bytes) / 1048576 / minutes
  const top = [...sites].filter(({ place }) => place !== undefined).sort((a, b) => b.alloc - a.alloc)[0]
  return {
    kind: 'memory',
    severity: rate >= 1 ? 'high' : 'medium',
    certainty: 'measured',
    place: top?.place,
    ...(top === undefined ? {} : { context: contextOf(top) }),
    data: { from_mb: round(first.bytes / 1048576, 1), to_mb: round(last.bytes / 1048576, 1), mb_per_min: round(rate) },
    text: `a memória só cresce, mesmo depois de limpar o lixo: de ${round(first.bytes / 1048576, 1)} para ${round(last.bytes / 1048576, 1)} MB em ${round(minutes, 1)} min. O lugar é suspeita: é o que mais aloca`,
    fix: 'procure uma tabela que só recebe itens, e apague o que não usa mais (na saída do player, por exemplo)',
  }
}

export interface Side {
  readonly reading: Reading
  /** O player, para um client. */
  readonly player?: number
}

/** O relatório: os problemas, do pior ao mais leve, e o custo de cada resource. */
export function performanceReport(sides: readonly Side[], source: Source, only?: string) {
  const problems = new Map<string, Problem>()
  const table = new Map<string, Row>()
  const totals: Total[] = []
  for (const { reading, player } of sides) {
    const { side, frame } = reading
    const theirs = reading.resources.filter(({ name, ticks }) => !OURS.has(name) && ticks > 0)
    const total = theirs.reduce((sum, { sites, ticks }) => sum + sites.reduce((ms, site) => ms + site.ms, 0) / ticks, 0)
    totals.push({ side, ...(player === undefined ? {} : { player }), resources: theirs.length, ms: round(total, 3), memory_mb: round(theirs.reduce((sum, { memory }) => sum + memory, 0) / 1048576, 1) })
    for (const resource of theirs) {
      const { name, memory, floors, sites, ticks, inclusive } = resource
      if (only !== undefined && name !== only) continue
      const found = ticks * frame < 2000 ? [] : problemsOf(resource, reading, source, total)
      const leak = leaking(sites, floors)
      if (leak !== undefined) found.push(leak)
      for (const { place, ...rest } of found) {
        const key = [side, name, rest.kind, place?.file, place?.line, rest.data.native ?? rest.data.event ?? rest.data.sql].join('|')
        const old = problems.get(key)
        const players = player === undefined ? undefined : [...(old?.players ?? []), player]
        if (old !== undefined && RANK[old.severity] <= RANK[rest.severity]) {
          problems.set(key, { ...old, ...(players === undefined ? {} : { players }) })
          continue
        }
        const text = place && source(place.file)
        const blind = place !== undefined && packed(source, place)
        const code = place && !blind && text?.lines[Math.max(0, place.line - 1)]?.trim().slice(0, 160)
        problems.set(key, {
          resource: name,
          side,
          ...(players === undefined ? {} : { players }),
          ...(place === undefined ? {} : { file: place.file, ...(blind ? {} : { line: Math.max(1, place.line) }) }),
          ...(code ? { code } : {}),
          ...(text === undefined ? {} : { path: text.path }),
          ...rest,
          ...(blind ? { text: `${rest.text}. O arquivo é ofuscado ou minificado, sem linha para apontar` } : {}),
        })
      }
      const seconds = (ticks * frame) / 1000
      const sum = (of: (site: Summary) => number) => sites.reduce((total, site) => total + of(site), 0)
      const ms = sum((site) => site.ms) / ticks
      const row: Row = {
        resource: name,
        side,
        ms: round(ms, 3),
        share: total === 0 ? 0 : round((ms / total) * 100, 1),
        inclusive_ms: round(Math.max(ms, inclusive / ticks), 3),
        peak_ms: round(Math.max(0, ...sites.map(({ peak }) => peak)), 1),
        memory_mb: round(memory / 1048576, 1),
        threads: sites.filter(({ kind, turns }) => kind === 'thread' && turns > 1).length,
        natives_per_tick: round(sum(({ natives }) => natives.reduce((total, { n }) => total + n, 0)) / ticks, 1),
        events_per_s: round(sum(({ events }) => events.reduce((total, { n }) => total + n, 0)) / seconds, 1),
        queries_per_s: round(sum(({ queries }) => queries.reduce((total, { n }) => total + n, 0)) / seconds, 1),
      }
      const key = `${side}|${name}`
      const old = table.get(key)
      // Com mais de um player, o client onde ela custa mais.
      const worst = old === undefined || old.ms < row.ms ? row : old
      const each = player === undefined ? undefined : { ...old?.ms_by_player, [player]: row.ms }
      table.set(key, each === undefined ? worst : { ...worst, ms_by_player: each })
    }
  }
  const measured = Math.max(0, ...sides.map(({ reading }) => (reading.ticks * reading.frame) / 1000))
  const list = [...problems.values()].sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.certainty === b.certainty ? 0 : a.certainty === 'measured' ? -1 : 1) || a.resource.localeCompare(b.resource))
  return {
    seconds: Math.round(measured),
    warming: sides.reduce((sum, { reading }) => sum + reading.warming, 0),
    totals,
    problems: list,
    resources: [...table.values()].sort((a, b) => b.ms - a.ms),
  }
}

/** Tudo o que roda no servidor, ou no client de um player. */
interface Total {
  readonly side: 'client' | 'server'
  readonly player?: number
  readonly resources: number
  readonly ms: number
  readonly memory_mb: number
}

interface Row {
  readonly resource: string
  readonly side: 'client' | 'server'
  readonly ms: number
  /** Quanto isso é do tempo de todos os scripts deste lado, em %. */
  readonly share: number
  /** O ms com o que ela chamou em outras resources. */
  readonly inclusive_ms: number
  /** Num client, o ms em cada player; os outros números são do player em que ela custa mais. */
  readonly ms_by_player?: Readonly<Record<number, number>>
  readonly peak_ms: number
  readonly memory_mb: number
  readonly threads: number
  readonly natives_per_tick: number
  readonly events_per_s: number
  readonly queries_per_s: number
}

/** O mesmo, no tamanho que o agente lê: o que pesa e o que fazer, sem a cauda. */
export function forAgent(report: ReturnType<typeof performanceReport>, only: string | undefined, { all = false, side = undefined as string | undefined } = {}) {
  const { seconds, warming } = report
  const mine = (of: { side: string }) => side === undefined || of.side === side
  const [problems, resources, totals] = [report.problems.filter(mine), report.resources.filter(mine), report.totals.filter(mine)]
  const brief = only === undefined && !all
  const shown = brief ? problems.filter(({ severity }) => severity !== 'low').slice(0, 40) : problems
  const rows = brief ? resources.slice(0, 15) : resources
  return {
    seconds,
    ...(warming > 0 ? { warming: `${warming} resource(s) acabaram de subir e entram na conta em até 10 s` } : {}),
    problems: shown.map(({ data: _data, code, ...problem }) => ({ ...problem, ...(code === undefined ? {} : { code }) })),
    ...(problems.length > shown.length ? { more: `outros ${problems.length - shown.length} mais leves: passe resource ou all para vê-los` } : {}),
    totals,
    resources: rows,
    ...(resources.length > rows.length ? { more_resources: `outras ${resources.length - rows.length} mais baratas: passe all para vê-las` } : {}),
    not_measured: 'memória de streaming (modelos e texturas): só o jogo tem, no resmon',
    note:
      seconds < 20
        ? `só ${seconds} s medidos: deixe o jogo rodar (uns 30 s, usando o que quer medir) e leia de novo`
        : 'measured = contagem, igual no jogo. suspect = sai do tempo do emulador ou é indício: confirme no modo Jogo com resmon 1. O ms daqui não é o do resmon.',
  }
}
