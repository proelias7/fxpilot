/** O que o agente precisa saber das resources sem abrir arquivo por arquivo (resource_info). Só roda quando pedem. */
import { readdir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'

import { normalizePath } from '../engine/src/core/engine/glob.ts'
import type { Resource } from '../engine/src/core/engine/resource.ts'
import { entityTypeOf } from '../engine/src/core/engine/world/entity.ts'
import { joaat } from './geometry/meta.ts'
import type { Simulator } from './simulator.ts'

/** A do fxpilot não é do servidor de quem testa. */
const HIDDEN = 'agent_bridge'
const [NAMES, PROBLEMS, LISTED, ERRORS] = [200, 30, 40, 10]
/** Eventos que o próprio FiveM dispara: dizem pouco do que a resource faz. */
const BUILTIN =
  /^(on(Client|Server)?Resource(Start|Stop|Starting)|onResourceListRefresh|playerConnecting|playerJoining|playerDropped|player(Entered|Left)Scope|gameEventTriggered|entityCreat(ing|ed)|entityRemoved|populationPedCreating|respawnPlayerPedEvent|rconCommand|__cfx_.*)$/

/** Os nomes mais parecidos com um que não existe. */
export function similar(name: string, names: readonly string[], most = 5): string[] {
  const wanted = name.toLowerCase()
  const distance = (other: string) => {
    let row = Array.from({ length: other.length + 1 }, (_, i) => i)
    for (let i = 1; i <= wanted.length; i++) {
      const next = [i]
      for (let j = 1; j <= other.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (wanted[i - 1] === other[j - 1] ? 0 : 1))
      row = next
    }
    return row[other.length]!
  }
  return names
    .map((other) => ({ other, far: other.toLowerCase().includes(wanted) || wanted.includes(other.toLowerCase()) ? 0.5 : distance(other.toLowerCase()) }))
    .sort((a, b) => a.far - b.far || a.other.localeCompare(b.other))
    .slice(0, most)
    .map(({ other }) => other)
}

const ERROR = /SCRIPT ERROR|Error (running|loading)|error during|Failed to load script|Could not |Couldn't |can't run/i

/** As linhas de erro de um log (`[canal] texto`), com as resources que cada uma cita. */
export function errorsIn(lines: readonly string[]): { resources: string[]; text: string }[] {
  const found: { resources: string[]; text: string }[] = []
  for (const entry of lines) {
    const channel = /^\[([^\]]*)\] /.exec(entry)
    const own = channel?.[1]?.startsWith('script:') ? channel[1].slice(7) : undefined
    for (const line of entry.slice(channel?.[0].length ?? 0).split('\n')) {
      // Um print vermelho de um script é como ele avisa do que deu errado.
      if (!ERROR.test(line) && !(own !== undefined && line.startsWith('^1'))) continue
      const text = line.replace(/\^\d/g, '').trim()
      const cited = [...text.matchAll(/@([\w.-]+)\/|\b(?:resource|dependency) ['`"]?([\w.-]*\w)/gi)].map((match) => (match[1] ?? match[2])!)
      found.push({ resources: [...new Set([...(own === undefined ? [] : [own]), ...cited])], text: text.length > 240 ? `${text.slice(0, 240)}…` : text })
    }
  }
  return found
}

/** Os erros do servidor e de cada client, do mais antigo ao mais novo, sem repetir o mesmo. */
function logged(simulator: Simulator) {
  simulator.serverLog.flush()
  const logs = [['server', simulator.serverLog] as const, ...[...simulator.clients.values()].map(({ number, log }) => [`client ${number}`, log] as const)]
  return logs.flatMap(([side, log]) => {
    const seen = new Map<string, { side: string; resources: string[]; text: string; times: number }>()
    for (const { resources, text } of errorsIn(log.since(0).lines)) {
      const times = (seen.get(text)?.times ?? 0) + 1
      seen.delete(text)
      seen.set(text, { side, resources, text, times })
    }
    return [...seen.values()]
  })
}

const shown = ({ times, side, text }: { times: number; side: string; text: string }) => `${side}: ${text}${times > 1 ? ` (x${times})` : ''}`

const dependenciesOf = (resource: Resource) => [...resource.entries('dependency'), ...resource.entries('dependencie')]

/** O que falta nos arquivos que o manifest pede. */
function missingFiles(resource: Resource): string[] {
  const keys = ['client_script', 'server_script', 'shared_script', 'file', 'ui_page', 'loadscreen']
  return keys.flatMap((key) =>
    resource.missingEntries(key).flatMap(({ value, found }) => {
      if (/^(https?|nui):/i.test(value) || (key === 'file' && found)) return []
      // @outra/arquivo é de outra resource.
      const other = /^@([^/]+)\/(.+)$/.exec(value)
      if (other === null) return [`${key} ${value}`]
      return resource.manager.getResource(other[1]!)?.file(normalizePath(other[2]!)) === undefined ? [`${key} ${value}`] : []
    }),
  )
}

/** As resources que o cfg manda subir: por nome ou pela categoria entre colchetes. */
function ensured(simulator: Simulator): string[] {
  const all = [...simulator.engine.server.resources]
  const names = simulator.commandLines.flatMap((line) => {
    const name = /^(?:ensure|start)\s+"?([^"\s]+)/i.exec(line)?.[1]
    if (name === undefined) return []
    return name.startsWith('[') ? all.filter(({ categories }) => categories.includes(name)).map((resource) => resource.name) : [name]
  })
  return [...new Set(names)].filter((name) => name !== HIDDEN)
}

/** A lista da janela, relida de poucos em poucos segundos: só o que já está na memória. */
export function listResources(simulator: Simulator) {
  const { off } = simulator
  return [...simulator.engine.server.resources]
    .filter(({ name }) => name !== HIDDEN)
    .map((resource) => {
      const first = (key: string) => resource.entries(key)[0]
      return {
        name: resource.name,
        state: resource.state,
        folder: resource.categories.join('/'),
        version: first('version'),
        author: first('author'),
        description: first('description'),
        // Parada por quem usa a lista: segue assim quando o emulador sobe de novo.
        ...(off.has(resource.name) ? { off: true } : {}),
      }
    })
}

/** O resumo do servidor: o que está no ar, o que não está e o que tem problema. */
function summary(simulator: Simulator, contains: string | undefined) {
  const { server } = simulator.engine
  const all = [...server.resources].filter(({ name }) => name !== HIDDEN)
  const match = (name: string) => contains === undefined || name.toLowerCase().includes(contains.toLowerCase())
  const errors = logged(simulator)
  const wanted = new Set(ensured(simulator))
  const { off } = simulator
  const problems = new Map<string, string[]>()
  const add = (name: string, why: string) => void problems.set(name, [...(problems.get(name) ?? []), why])

  for (const name of wanted) {
    if (server.getResource(name) === undefined) add(name, 'o cfg manda subir, mas ela não carregou (não está em resources ou o manifest falhou: veja logs server)')
  }
  for (const resource of all) {
    const { name, state } = resource
    const up = state === 'started' || state === 'starting'
    const blocked: string[] = []
    for (const dependency of dependenciesOf(resource)) {
      if (dependency.startsWith('/')) continue
      const other = server.getResource(dependency)
      if (other === undefined) blocked.push(`dependência ${dependency} não existe`)
      else if (other.state !== 'started' && wanted.has(name)) blocked.push(`dependência ${dependency} parada`)
    }
    const failed = errors.filter(({ resources }) => resources.includes(name))
    if (!up && (wanted.has(name) || failed.length > 0)) add(name, blocked.length > 0 && !off.has(name) ? `não subiu: ${blocked.join(', ')}` : off.has(name) ? 'parada pelo usuário na lista de resources da janela; server_command "ensure" a traz de volta' : wanted.has(name) ? 'o cfg manda subir, mas está parada' : 'parada')
    else for (const why of blocked) add(name, why)
    const missing = missingFiles(resource)
    if (missing.length > 0) add(name, `arquivo do manifest que não existe: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` (+${missing.length - 3})` : ''}`)
    if (failed.length > 0) add(name, `${failed.length} erro(s) nos logs, o último em ${shown(failed.at(-1)!)}`)
  }

  const names = (up: boolean) => all.filter(({ name, state }) => (state === 'started' || state === 'starting') === up && match(name)).map(({ name }) => name)
  const [started, stopped] = [names(true), names(false)]
  const listed = [...problems].filter(([name]) => match(name)).map(([resource, why]) => ({ resource, why: why.join('; ') }))
  const omitted = {
    ...(started.length > NAMES ? { started: started.length - NAMES } : {}),
    ...(stopped.length > NAMES ? { stopped: stopped.length - NAMES } : {}),
    ...(listed.length > PROBLEMS ? { problems: listed.length - PROBLEMS } : {}),
  }
  return {
    started: started.slice(0, NAMES),
    ...(stopped.length > 0 ? { stopped: stopped.slice(0, NAMES) } : {}),
    ...(listed.length > 0 ? { problems: listed.slice(0, PROBLEMS) } : {}),
    ...(Object.keys(omitted).length > 0 ? { omitted } : {}),
  }
}

/** Quantos arquivos a pasta stream tem, por extensão, e o tamanho deles. Assíncrono: num mapa são milhares. */
async function streamOf(folder: string) {
  const files: Record<string, number> = {}
  let bytes = 0
  const walk = async (path: string): Promise<void> => {
    const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.isDirectory()) return walk(join(path, entry.name))
        const extension = extname(entry.name).slice(1).toLowerCase() || '?'
        files[extension] = (files[extension] ?? 0) + 1
        bytes += (await stat(join(path, entry.name)).catch(() => undefined))?.size ?? 0
      }),
    )
  }
  await walk(folder)
  return Object.keys(files).length === 0 ? undefined : { files, mb: Math.round(bytes / 1024 / 10.24) / 100 }
}

/** Tudo de uma resource. */
async function detail(simulator: Simulator, resource: Resource) {
  const { server } = simulator.engine
  const { name } = resource
  const omitted: Record<string, number> = {}
  /** Uma lista curta, sem repetir; vazia, o campo some. */
  const cut = <T>(key: string, list: readonly T[], most = LISTED) => {
    const unique = [...new Set(list)]
    if (unique.length > most) omitted[key] = unique.length - most
    return unique.length === 0 ? undefined : unique.slice(0, most)
  }
  const first = (key: string) => resource.entries(key)[0]
  const clients = [...simulator.clients.values()]
  const client = clients[0]
  const onClient = client?.manager.getResource(name, false)

  const exportsOf = (side: Resource | undefined, key: string) => {
    if (side === undefined) return []
    const prefix = `__cfx_export_${name}_`
    return [...side.entries(key), ...[...side.handledEvents].filter((event) => event.startsWith(prefix)).map((event) => event.slice(prefix.length))]
  }
  const handled = (side: Resource | undefined) => [...(side?.handledEvents ?? [])]
  const events = (side: Resource | undefined) => handled(side).filter((event) => !BUILTIN.test(event)).sort()
  const callbacks = handled(onClient).filter((event) => event.startsWith('__cfx_nui:')).map((event) => event.slice(10))
  const commands = (list: readonly { name: string; resource: string }[] | undefined) => (list ?? []).filter((command) => command.resource === name).map((command) => command.name)
  const keys = [...(client?.manager.world!.input.mappings.values() ?? [])]
    .filter((mapping) => mapping.resource === name)
    .map(({ command, key, description }) => ({ command, key, ...(description === '' ? {} : { description }) }))

  // O que ela criou e ainda existe: no client as entidades dela, e no servidor as que só ele tem.
  const entities: Record<string, number> = {}
  const count = (type: number) => {
    const kind = ['?', 'ped', 'vehicle', 'object'][type] ?? '?'
    entities[kind] = (entities[kind] ?? 0) + 1
  }
  const counted = new Set<number>()
  for (const { manager } of clients) {
    for (const entity of manager.world!.entities) {
      if (entity.script !== name || (entity.objectId !== undefined && counted.has(entity.objectId))) continue
      if (entity.objectId !== undefined) counted.add(entity.objectId)
      count(entityTypeOf(entity.type))
    }
  }
  const hash = joaat(name)
  for (const entity of server.gameState?.entities ?? []) {
    if (entity.state.scriptHash >>> 0 === hash && !counted.has(entity.objectId)) count(entityTypeOf(entity.type))
  }

  const errors = logged(simulator).filter(({ resources }) => resources.includes(name))
  if (errors.length > ERRORS) omitted.errors = errors.length - ERRORS
  const folder = resource.path.startsWith('citizen/') ? undefined : join(simulator.dir, normalizePath(resource.path))
  const scripts = (key: string) => cut(key, resource.globEntries(key))
  const dataFiles = resource.entries('data_file')
  const paths = resource.entries('data_file_extra')
  const missing = missingFiles(resource)
  const clientState = client !== undefined && resource.state === 'started' && onClient?.state !== 'started' ? (onClient?.state ?? 'missing') : undefined

  const value = {
    name,
    state: resource.state,
    client_state: clientState,
    path: folder,
    manifest: {
      fx_version: first('fx_version'),
      version: first('version'),
      author: first('author'),
      description: first('description'),
    },
    dependencies: cut('dependencies', dependenciesOf(resource))?.map((dependency) => (dependency.startsWith('/') ? { name: dependency } : { name: dependency, state: server.getResource(dependency)?.state ?? 'missing' })),
    used_by: cut('used_by', [...server.resources].filter((other) => dependenciesOf(other).includes(name)).map((other) => other.name)),
    provides: cut('provides', resource.entries('provide')),
    scripts: { client: scripts('client_script'), server: scripts('server_script'), shared: scripts('shared_script') },
    ui_page: first('ui_page'),
    data_files: cut('data_files', dataFiles.map((type, i) => `${type} ${(paths[i] ?? '').replace(/^"|"$/g, '')}`.trim())),
    stream: folder === undefined ? undefined : await streamOf(join(folder, 'stream')),
    missing_files: cut('missing_files', missing),
    exports: { client: cut('client_exports', exportsOf(onClient, 'export')), server: cut('server_exports', exportsOf(resource, 'server_export')) },
    commands: { client: cut('client_commands', commands(client?.manager.console.commands.list)), server: cut('server_commands', commands(server.console.commands.list)) },
    keys: cut('keys', keys),
    events: { client: cut('client_events', events(onClient)), server: cut('server_events', events(resource)) },
    builtin_events: cut('builtin_events', [...handled(onClient), ...handled(resource)].filter((event) => BUILTIN.test(event) && !event.startsWith('__cfx_')).sort()),
    nui_callbacks: cut('nui_callbacks', callbacks.sort()),
    entities,
    errors: errors.slice(-ERRORS).map(shown),
    note: client === undefined ? 'nenhum player conectado: o lado client só aparece depois de game_connect' : undefined,
    omitted,
  }
  return compact(value)
}

/** Sem campos vazios: cada um custa contexto do agente. */
function compact(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 0 ? undefined : value
  if (typeof value !== 'object' || value === null) return value === '' ? undefined : value
  const entries = Object.entries(value).flatMap(([key, each]) => {
    const kept = compact(each)
    return kept === undefined ? [] : [[key, kept] as const]
  })
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

export async function resourceInfo(simulator: Simulator, args: { name?: unknown; contains?: unknown }) {
  const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined)
  const name = text(args.name)
  if (name === undefined) return summary(simulator, text(args.contains))
  const { server } = simulator.engine
  const resource = server.getResource(name)
  if (resource === undefined || resource.name === HIDDEN) {
    const names = [...server.resources].map((each) => each.name).filter((each) => each !== HIDDEN)
    throw new Error(`não há a resource ${name}; parecidas: ${similar(name, names).join(', ')}`)
  }
  return detail(simulator, resource)
}
