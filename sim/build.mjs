// Monta dist/: o motor (fiverunner, no commit de engine.json) mais o simulador do fxpilot num arquivo só.
// O motor não é copiado para o repositório: é baixado para engine/, que o git ignora.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { PROFILE_FIXES } from './fixes-profile.mjs'
import { countAtJumps } from './watchdog.mjs'

const here = (path) => fileURLToPath(new URL(path, import.meta.url))
const { repository, commit } = JSON.parse(readFileSync(here('engine.json'), 'utf8'))
const engine = here('engine')
const run = (command, args) => execFileSync(command, args, { cwd: engine, stdio: 'inherit', shell: process.platform === 'win32' })

if (!existsSync(here('engine/package.json'))) {
  mkdirSync(engine, { recursive: true })
  run('git', ['init', '-q'])
  run('git', ['fetch', '-q', '--depth', '1', repository, commit])
  run('git', ['checkout', '-q', 'FETCH_HEAD'])
}
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: engine, encoding: 'utf8' }).trim()
if (head !== commit) throw new Error(`sim/engine está em ${head}, e engine.json pede ${commit}: apague sim/engine e rode de novo`)
if (!existsSync(here('engine/node_modules/vite'))) run('npm', ['ci', '--no-audit', '--no-fund'])

/**
 * Correções no motor que ainda não estão no commit fixado, aplicadas só no pacote. Um trecho que não existe
 * mais derruba o build: é o aviso para conferir se o motor já corrigiu.
 */
const FIXES = {
  // O client que passa a sincronizar uma entidade criada pelo servidor não sabe de que resource ela é, e apagava isso.
  'core/engine/world/server.ts': [
    [
      `    entity.state = state\n    entity.hasSynced = true`,
      `    entity.state = state.scriptHash || entity.firstOwner !== undefined ? state : { ...state, scriptHash: entity.state.scriptHash }\n    entity.hasSynced = true`,
    ],
  ],
  // O dump é importado noutra thread (aside.ts), e o banco pronto passa para cá inteiro.
  'core/db/client.ts': [
    [
      `  /** Takes a connection back into the pool. */`,
      `  image() {
    const { sqlite, db } = this.#database
    return { bytes: sqlite.capi.sqlite3_js_db_export(db), tables: this.#database.tables(), views: this.#database.views() }
  }

  adopt({ bytes, tables, views }) {
    const { sqlite: { capi, wasm }, db } = this.#database
    const flags = capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE
    db.checkRc(capi.sqlite3_deserialize(db.pointer, 'main', wasm.allocFromTypedArray(bytes), bytes.byteLength, bytes.byteLength, flags))
    for (const table of tables) this.#database.setTable(table)
    for (const view of views) this.#database.setView(view)
  }

  /** Takes a connection back into the pool. */`,
    ],
  ],
  // Por cima da cópia do banco de verdade, os .sql das resources (instalação, migração, dados de exemplo) mudariam os
  // dados que os scripts vão ler, e o FXServer não os roda.
  'core/engine/oxmysql.ts': [[`const seeds = this.#host.seeds()`, `const seeds = client.seeded ? [] : this.#host.seeds()`]],
  // Uma linha do information_schema virava um SELECT do UNION ALL, e o SQLite aceita 500: bastava um banco de verdade.
  'core/db/compile.ts': [
    [
      `: values
            .map(
              (row) =>
                \`SELECT \${row.map((value, i) => \`\${typeof value === 'number' ? String(value) : value === null ? 'NULL' : this.bind(value)} AS \${sqliteName(columns[i]![0])}\`).join(', ')}\`,
            )
            .join(' UNION ALL ')`,
      `: \`SELECT \${columns.map(([column], i) => \`value ->> \${i} AS \${sqliteName(column)}\`).join(', ')} FROM json_each(\${this.bind(JSON.stringify(values, (_key, value) => (typeof value === 'bigint' ? Number(value) : value)))})\``,
    ],
  ],
  // Cada player copiava os arquivos de NUI de todas as resources, e o servidor os lia inteiros na partida: num
  // servidor de 144 resources, 0,5 GB dele e 1 GB do player. Agora os bytes vêm quando alguém os pede, e são os mesmos.
  'core/engine/files.ts': [
    [
      `  list(path: string): readonly FileEntry[] | undefined {
    const entries`,
      `  defer(path: string, read: () => string | Uint8Array): void {
    this.makeDirectory(parentOf(path))
    this.#directory(parentOf(path))!.set(nameOf(path), false)
    this.#files.delete(path)
    const bytes = () => { const data = read(); return typeof data === 'string' ? encoder.encode(data) : data }
    this.#unread.set(path, { source: { list: () => [], read: bytes }, path })
  }

  /** Uma imagem, um vídeo ou um som que veio do disco volta para lá 30 s depois do último uso: as interfaces de um servidor grande têm centenas de MB deles. */
  #lend(path, entry, file) {
    if (!/\\.(png|jpe?g|webp|gif|svg|mp4|webm|ogg|mp3|wav|ttf|otf|woff2?)$/i.test(path)) return
    this.lent ??= new Map()
    this.lent.set(path, { entry, file })
    this.lending ??= setTimeout(this.#take, 10_000).unref()
  }

  #take = () => {
    this.lending = undefined
    for (const [path, { entry, file }] of this.lent) {
      // O que um script escreveu por cima, ou o que mudou de lugar, já não é o do disco.
      const same = this.#files.get(path) === file && file.shared
      if (same && performance.now() - file.used < 30_000) continue
      this.lent.delete(path)
      if (!same) continue
      this.#files.delete(path)
      this.#unread.set(path, entry)
    }
    if (this.lent.size > 0) this.lending = setTimeout(this.#take, 10_000).unref()
  }

  list(path: string): readonly FileEntry[] | undefined {
    const entries`,
    ],
    [
      `    if (stored !== undefined) return stored
    if (this.#entry(path) !== false) return undefined
    const { source, path: inSource } = this.#unread.get(path)!`,
      `    if (stored !== undefined) {
      if (stored.used !== undefined) stored.used = performance.now()
      return stored
    }
    if (this.#entry(path) !== false) return undefined
    const entry = this.#unread.get(path)!
    const { source, path: inSource } = entry`,
    ],
    [
      `    const file = { bytes: view, length: bytes.length, shared: true }
    this.#unread.delete(path)
    this.#files.set(path, file)`,
      `    const file = { bytes: view, length: bytes.length, shared: true, used: performance.now() }
    this.#unread.delete(path)
    this.#files.set(path, file)
    this.#lend(path, entry, file)`,
    ],
  ],
  // A memória dos scripts crescia de 64 em 64 KB, e a cada passo o V8, que a conta inteira de novo, fazia uma limpeza
  // geral: com 4 players eram 9 por segundo e dois núcleos ocupados. Agora ela cresce um oitavo do que já tem.
  'core/lua/runtime.ts': [
    [
      `emscripten_notify_memory_growth: (): void => this.#refreshViews(),`,
      `emscripten_notify_memory_growth: (): void => {
          try {
            this.#memory.grow(Math.max(16, this.#memory.buffer.byteLength >>> 19))
          } catch {
            // No limite do WebAssembly: fica só o que o módulo pediu.
          }
          this.#refreshViews()
        },`,
    ],
  ],
  // Atrasado, o relógio rodava todos os quadros perdidos dos players de uma vez, o que atrasava mais ainda: a 200 por segundo,
  // uma parada curta virava segundos de tela travada. Como no jogo, um quadro atrasado só fica mais longo.
  'core/engine/clock.ts': [
    [`every(interval: number, fn: () => void): () => void {`, `every(interval: number, fn: () => void, frame = false): () => void {`],
    [`const timer: Timer = { interval, fn,`, `const timer: Timer = { frame, interval, fn,`],
    [
      `    const end = this.#now + ms
`,
      `    const end = this.#now + ms
    const gap = Math.max(1000 / 60, ms / 4)
    const skip = (timer, from) => {
      while (timer.next < from + gap && dueTime(timer.start, timer.interval, timer.runs + 2) <= end) timer.next = dueTime(timer.start, timer.interval, ++timer.runs + 1)
    }
    for (const timer of this.#timers) if (timer.frame) skip(timer, this.#now)
`,
    ],
    [
      `      due.next = dueTime(due.start, due.interval, due.runs + 1)
`,
      `      due.next = dueTime(due.start, due.interval, due.runs + 1)
      if (due.frame) skip(due, this.#now)
`,
    ],
  ],
  // Quem tem rodas anda com a física de sim/src/game/driving.ts: aqui só se confere que o player pode dirigir agora.
  'core/engine/world/movement.ts': [[`else if (ped.seat === -1) drive(`, `else if (ped.seat === -1 && !input.rolls?.(vehicle)) drive(`]],
  // As teclas dos controles vêm de sim/src/controls.ts: o motor só conhece parte delas.
  'core/engine/world/input.ts': [
    [`return CONTROL_KEYS.get(control) ?? AXES.get(control) ?? []`, `return this.keys?.get(control) ?? this.axes?.get(control) ?? CONTROL_KEYS.get(control) ?? AXES.get(control) ?? []`],
    [`const axis = AXES.get(control)`, `const axis = (this.axes ?? AXES).get(control)`],
  ],
  // O hook de contagem parava a VM antes de cada instrução, e um campo que o motor não zera ligava junto o de linhas: uma
  // ida ao JavaScript por linha de Lua. Quem o liga agora é o próprio módulo (watchdog.mjs).
  'core/lua/state.ts': [
    [`    this.runtime.exports.fr_sethook(this.L, interval)\n`, ``],
    [`    this.#entries++\n`, `    this.#entries++\n    this.entered = (this.entered ?? 0) + 1\n`],
  ],
  // A cada tick o motor entrava duas vezes no Lua de cada resource, mesmo sem nenhuma thread na hora: num servidor de 147,
  // de cada player. Agora o Lua diz quando a próxima thread acorda, e até lá, se ninguém mais entrou nele, não há o que fazer.
  'core/scripting/lua/scheduler.lua': [
    [
      `    local count, kept = #queue, 0
    for i = 1, count do
        local thread = queue[i]
        if thread.deadline <= now then
            due[#due + 1] = thread
        else
            kept = kept + 1
            queue[kept] = thread
        end
    end
    for i = kept + 1, count do
        queue[i] = nil
    end
`,
      `    local count, kept = #queue, 0
    local wake = math.huge
    for i = 1, count do
        local thread = queue[i]
        local deadline = thread.deadline
        if deadline <= now then
            due[#due + 1] = thread
        else
            kept = kept + 1
            queue[kept] = thread
            if deadline < wake then
                wake = deadline
            end
        end
    end
    for i = kept + 1, count do
        queue[i] = nil
    end
    if #due == 0 and #pending == 0 then
        return wake
    end
`,
    ],
  ],
  'core/scripting/runtime.ts': [
    [
      `    this.state.call(this.#collect!)
  }
`,
      `    if (this.idle && this.host.clock() < this.wake) return
    const [wake] = this.state.call(this.#collect!)
    this.wake = wake === undefined ? undefined : Number(wake)
    this.left = this.state.entered
  }

  /** Se não há thread para acordar até \`wake\`: ninguém entrou no Lua desde que ele disse isso. */
  get idle() {
    return this.wake !== undefined && this.left === this.state.entered && this.state.dead === undefined
  }
`,
    ],
  ],
  'core/engine/manager.ts': [
    [
      `      if (resource.runtimes.includes(runtime)) resource.enter(() => runtime.resume(), runtime)`,
      `      if (!runtime.idle && resource.runtimes.includes(runtime)) resource.enter(() => runtime.resume(), runtime)`,
    ],
  ],
  // Quem saía continuava rodando escondido, com os scripts e a memória dele (uns 200 MB), e cada volta somava outro.
  'core/engine/engine.ts': [
    [`const name = \`client \${this.#clients.length + 1}\``, `const name = \`client \${(this.connected = (this.connected ?? 0) + 1)}\``],
    [
      `this.clock.every(this.#options.clientFrameTime ?? CLIENT_FRAME_TIME, () => client.tick())`,
      `let stop
    client.pace = (interval) => {
      stop?.()
      stop = this.clock.every(interval, () => client.tick(), true)
    }
    client.pace(this.#options.clientFrameTime ?? CLIENT_FRAME_TIME)
    client.leave = () => {
      stop()
      // O JavaScript de todos os processos vive num módulo só, que segura o de quem não se fecha.
      for (const resource of client.resources) {
        for (const runtime of resource.runtimes) {
          if (runtime === resource.runtime) continue
          client.pushCall(resource, runtime)
          try {
            runtime.close()
          } finally {
            client.popCall()
          }
        }
      }
      if (this.#clients.includes(client)) this.#clients.splice(this.#clients.indexOf(client), 1)
    }
    client.process = name`,
    ],
  ],
  // As resources do player só começam com a loading screen já à vista: elas ocupam o emulador inteiro por segundos.
  'core/engine/session.ts': [
    // As funções do playerConnecting ficam no servidor para sempre, e cada uma segurava o player que saiu com a memória dele.
    [
      `      message: (message) => player.update({ message }),
      card: (card) => player.update({ card }),
      resolve: () => this.#allow(player, deferral),
      reject: (message) => this.#reject(player, message),`,
      `      message: (message) => who.deref()?.update({ message }),
      card: (card) => who.deref()?.update({ card }),
      resolve: () => this.#allow(who.deref()!, deferral),
      reject: (message) => this.#reject(who.deref()!, message),`,
    ],
    [`    const deferral: Deferral = new Deferral(server, {`, `    const who = new WeakRef(player)\n    const deferral: Deferral = new Deferral(server, {`],
    [
      `      client.enqueue(() => {
        for (const resource of added) {`,
      `      (client.beforeStart ?? ((run) => client.enqueue(run)))(() => {
        for (const resource of added) {`,
    ],
  ],
  'core/engine/resource.ts': [
    // Carregar os scripts deixa muito lixo (o texto, o compilador, as tabelas de config relidas), e a memória do WebAssembly
    // só cresce: limpo já, o espaço serve à próxima resource.
    [
      `      if (!loaded) this.manager.trace('citizen-scripting-core', \`Failed to load script \${path}.\\n\`)
    }`,
      `      if (!loaded) this.manager.trace('citizen-scripting-core', \`Failed to load script \${path}.\\n\`)
    }
    if (luaRuntime !== null && this.#runtime === luaRuntime) this.enter(() => luaRuntime.state.collectGarbage(), luaRuntime)`,
    ],
    [
      `    for (const [path, data] of Object.entries(files)) {
      addFile(own, normalizePath(\`\${this.#root}/\${path}\`), data)
    }`,
      `    for (const path of Object.keys(files)) own.defer(normalizePath(\`\${this.#root}/\${path}\`), () => files[path])`,
    ],
    [
      `addFile(files, path, given.read(path)!)`,
      `if (files instanceof MemoryFileSystem) files.defer(path, () => given.read(path)!)
          else addFile(files, path, given.read(path)!)`,
    ],
    [
      `      const data = files.read(\`\${this.#root}/\${path}\`)
      if (data !== undefined) packed[path] = data`,
      // Os scripts ficam como estavam na partida, como no pacote do FXServer.
      `      const at = \`\${this.#root}/\${path}\`
      if (path.endsWith('.lua')) packed[path] = files.read(at)!
      else Object.defineProperty(packed, path, { enumerable: true, get: () => files.read(at) ?? new Uint8Array() })`,
    ],
  ],
}
/** O texto de um arquivo do motor com as correções dele. */
function fixed(code, path) {
  for (const fixes of [FIXES, PROFILE_FIXES]) {
    const file = Object.keys(fixes).find((name) => path.replaceAll('\\', '/').endsWith(`/engine/src/${name}`))
    for (const [from, to] of fixes[file] ?? []) {
      if (code.split(from).length !== 2) throw new Error(`a correção de ${file} não se aplica mais a este commit do motor: ${from.trim().split('\n')[0]}`)
      code = code.replace(from, () => to)
    }
  }
  return code
}
const fixes = {
  name: 'fxpilot-fixes',
  enforce: 'pre',
  // O Lua do motor entra como texto, já pronto quando chega ao transform.
  load(id) {
    if (!id.replaceAll('\\', '/').includes('/sim/engine/src/') || !id.endsWith('.lua?raw')) return null
    const path = id.slice(0, -'?raw'.length)
    return `export default ${JSON.stringify(fixed(readFileSync(path, 'utf8').replaceAll('\r\n', '\n'), path))}`
  },
  transform(code, id) {
    if (!id.replaceAll('\\', '/').includes('/sim/engine/src/')) return null
    // Quem usa o fxpilot não conhece o motor: nas mensagens, nos rastros de erro e no banco, é o fxpilot. O crédito vai na
    // licença. Ficam o sal de 20 bytes do node.js e, em runtime.ts, o namespace de importação que o wasm exige.
    code = code.replaceAll('FiveRunner', 'fxpilot').replaceAll('FIVERUNNER', 'FXPILOT').replaceAll('Fiverunner', 'Fxpilot')
    if (!id.replaceAll('\\', '/').endsWith('/core/lua/runtime.ts')) code = code.replace(/(?:fiverunner){1,2}/g, (name) => (name === 'fiverunner' ? 'fxpilot' : name))
    return { code: fixed(code, id), map: null }
  },
}

const require = createRequire(here('engine/package.json'))
const { build, transformWithOxc } = await import(pathToFileURL(require.resolve('vite')).href)
/** `?script`: o texto de um arquivo em TypeScript do motor como o navegador o lê, para as páginas. */
const scripts = {
  name: 'fxpilot-scripts',
  enforce: 'pre',
  async load(id) {
    if (!id.endsWith('?script')) return null
    const file = id.slice(0, -'?script'.length)
    const { code } = await transformWithOxc(readFileSync(file, 'utf8'), file, { sourcemap: false })
    return `export default ${JSON.stringify(code)}`
  },
}
const out = here('dist')
rmSync(out, { recursive: true, force: true })
await build({
  configFile: false,
  root: here('.'),
  logLevel: 'warn',
  plugins: [scripts, fixes],
  ssr: { noExternal: true },
  build: {
    ssr: here('src/main.ts'),
    outDir: out,
    target: 'node22',
    minify: true,
    rolldownOptions: { output: { entryFileNames: 'fxpilot-sim.js', codeSplitting: false } },
  },
})
writeFileSync(here('dist/cfxlua.wasm'), countAtJumps(readFileSync(here('engine/src/core/lua/cfxlua.wasm'))))
copyFileSync(here('engine/node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm'), here('dist/quickjs.wasm'))
copyFileSync(here('engine/node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm'), here('dist/sqlite3.wasm'))
copyFileSync(here('engine/LICENSE'), here('dist/FIVERUNNER-LICENSE.txt'))
copyFileSync(here('engine/THIRD_PARTY_NOTICES.md'), here('dist/THIRD_PARTY_NOTICES.md'))
