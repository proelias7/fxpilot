// Teste de ponta a ponta do simulador pelo MCP do fxpilot. Não precisa de FiveM, FXServer nem MariaDB:
//   node sim/build.mjs && cargo build && node sim/test/run.mjs [caminho do fxpilot]
// SIM_BROWSER aponta o navegador, se não for o Edge ou o Chrome instalado.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const exe = process.argv[2] ?? join(here, '../../target/debug', process.platform === 'win32' ? 'fxpilot.exe' : 'fxpilot')
const dir = mkdtempSync(join(tmpdir(), 'fxpilot-sim-'))
cpSync(join(here, 'server'), join(dir, 'server'), { recursive: true })
const q = (path) => JSON.stringify(path.replaceAll('\\', '/'))
writeFileSync(
  join(dir, 'fxpilot.toml'),
  `[server]
dir = ${q(join(dir, 'server'))}
exe = "FXServer.exe"
args = ["+set", "onesync", "on", "+exec", "server.cfg"]
cfg = "server.cfg"
endpoint = "127.0.0.1:30920"
bridge_dir = "resources"
[db]
bin_dir = ${q(dir)}
args = []
[client]
exe = ${q(join(dir, 'FiveM.exe'))}
devtools = "127.0.0.1:13972"
[daemon]
listen = "127.0.0.1:30925"
[sim]
listen = "127.0.0.1:30940"
devtools = "127.0.0.1:13982"
seed = "base"
${process.env.SIM_BROWSER ? `browser = ${q(process.env.SIM_BROWSER)}` : ''}
`,
)

// O começo e o fim que o mysqldump do MariaDB põe em volta de cada tabela.
mkdirSync(join(dir, 'snapshots'))
writeFileSync(
  join(dir, 'snapshots/base.sql'),
  `/*M!999999\\- enable the sandbox mode */
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET NAMES utf8mb4 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*M!100616 SET @OLD_NOTE_VERBOSITY=@@NOTE_VERBOSITY, NOTE_VERBOSITY=0 */;
DROP TABLE IF EXISTS \`itens\`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE \`itens\` (\`id\` int(11) NOT NULL, \`nome\` varchar(50) DEFAULT NULL, PRIMARY KEY (\`id\`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
/*!40101 SET character_set_client = @saved_cs_client */;
LOCK TABLES \`itens\` WRITE;
set autocommit=0;
INSERT INTO \`itens\` VALUES (1,'água\\nSET NAMES'),(2,'pão');
UNLOCK TABLES;
commit;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*M!100616 SET NOTE_VERBOSITY=@OLD_NOTE_VERBOSITY */;
`,
)

const env = { ...process.env, FXPILOT_NO_UPDATE: '1' }
const child = spawn(exe, ['--config', join(dir, 'fxpilot.toml'), 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'], env })
let buffer = ''
let seq = 0
const waiting = new Map()
child.stdout.on('data', (data) => {
  buffer += data
  for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) {
    const line = buffer.slice(0, i).trim()
    if (line === '') continue
    const message = JSON.parse(line)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  }
})
const rpc = (method, params) =>
  new Promise((resolve) => {
    waiting.set(++seq, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: seq, method, params })}\n`)
  })
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sim', version: '0' } })
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

async function call(name, args = {}) {
  const { result, error } = await rpc('tools/call', { name, arguments: args })
  const content = result?.content?.[0]
  if (error || result.isError) throw new Error(`${name}: ${error?.message ?? content?.text}`)
  return content.type === 'image' ? content : JSON.parse(content.text)
}
const run = async (...steps) => {
  const result = await call('game_run', { steps })
  if (!result.ok) throw new Error(JSON.stringify(result.steps.at(-1)))
  return result.steps.at(-1).result
}
const lua = async (code, more = {}) => (await run({ do: 'lua', code, ...more })).result
const equal = (got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`esperava ${JSON.stringify(want)}, veio ${JSON.stringify(got)}`)
}
const saldo = async () => (await call('db_query', { sql: "SELECT saldo FROM contas WHERE nome = 'Agente'" })).rows[0].saldo

let failed = 0
async function test(name, body) {
  const start = performance.now()
  try {
    await body()
    console.log(`ok     ${name} (${Math.round(performance.now() - start)} ms)`)
  } catch (error) {
    failed++
    console.log(`FALHOU ${name}\n       ${String(error.message).slice(0, 600)}`)
  }
}

await test('navegador que não abre dá erro e não derruba o simulador', async () => {
  await call('env_control', { target: 'sim', action: 'start' })
  const taken = createServer((_request, response) => response.end('[]')).listen(13982, '127.0.0.1')
  await once(taken, 'listening')
  const error = await call('game_connect').then(() => '', (error) => error.message)
  taken.closeAllConnections()
  await new Promise((resolve) => taken.close(resolve))
  equal([error.includes('outro programa'), (await call('env_status')).sim.running], [true, true])
})
await test('game_connect sobe o simulador e entra', async () => equal((await call('game_connect')).ok, true))
await test('comando, NUI, evento e banco numa chamada', async () => {
  const { screen } = await run(
    { do: 'command', command: 'painel' },
    { do: 'nui_wait', resource: 'painel', text: 'Sacar' },
    { do: 'nui_type', resource: 'painel', selector: 'input', text: '120' },
    { do: 'nui_click', resource: 'painel', text: 'Sacar' },
  )
  if (!screen.snapshot.text.includes('Saldo: 380')) throw new Error(JSON.stringify(screen))
  equal(await saldo(), 380)
})
await test('snapshot e restore do banco', async () => {
  await call('db_snapshot', { name: 'antes' })
  await call('db_query', { sql: 'UPDATE contas SET saldo = 1' })
  await call('db_restore', { name: 'antes' })
  equal(await saldo(), 380)
})
await test('o dump do MariaDB entra sem erro', async () => {
  equal((await call('env_status')).sim.start.seedErrors, [])
  equal((await call('db_query', { sql: 'SELECT nome FROM itens ORDER BY id' })).rows, [{ nome: 'água\nSET NAMES' }, { nome: 'pão' }])
})
await test('information_schema com mais de 500 colunas', async () => {
  const columns = Array.from({ length: 600 }, (_, i) => `c${i} INT`).join(', ')
  await call('db_query', { sql: `CREATE TABLE larga (${columns})` })
  const sql = "SELECT COLUMN_NAME, ORDINAL_POSITION FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'larga' AND ORDINAL_POSITION > 599"
  equal((await call('db_query', { sql })).rows, [{ COLUMN_NAME: 'c599', ORDINAL_POSITION: 600 }])
})
await test('GetFrameTime anda', async () => equal(await lua('Wait(0) local t = GetFrameTime() return t > 0 and t <= 0.1'), true))
await test('Escape chega à NUI com foco', async () => {
  await run({ do: 'nui_key', key: 'Escape' }, { do: 'sleep', ms: 100 })
  equal(await lua('return IsNuiFocused()'), false)
})
await test('controles chegam a IsControlJustPressed', async () => {
  await run({ do: 'controls', controls: [{ id: 38, value: 1 }], ms: 100 })
  equal((await run({ do: 'command', command: 'apertou' }, { do: 'lua', code: 'return LocalPlayer.state.apertou' })).result, true)
})
await test('floats chegam inteiros às natives de andar e de raio', async () => {
  await run({ do: 'lua', code: 'SetEntityCoords(PlayerPedId(), 10.0, 10.0, 30.0)' }, { do: 'go_to', x: 10, y: -10.5, z: 30 })
  const { y } = (await call('game_state')).coords
  if (Math.abs(y + 10.5) > 1.3) throw new Error(`parou em y = ${y}`)
  equal(await lua('local _, z = GetGroundZFor_3dCoord(1.5, 2.5, 33.25, false) return z'), 33.25)
})
await test('um minuto de Wait passa em menos de 5 s', async () => {
  const start = performance.now()
  await lua('Wait(60000) return true')
  if (performance.now() - start > 5000) throw new Error(`${Math.round(performance.now() - start)} ms`)
})
await test('restart relê o script editado', async () => {
  const file = join(dir, 'server/resources/[demo]/painel/server.lua')
  writeFileSync(file, `${readFileSync(file, 'utf8')}\nGlobalState.versao = 2\n`)
  await call('server_command', { command: 'restart painel' })
  equal(await lua('return GlobalState.versao', { side: 'server' }), 2)
})
await test('@Lib/Util.lua acha lib/util.lua', async () => equal(await lua('return GlobalState.maiusculas', { side: 'server' }), true))
await test('player 2 entra com o próprio log e a própria NUI', async () => {
  equal((await call('game_connect', { player: 2 })).ok, true)
  equal(await lua('return #GetActivePlayers()'), 2)
})
await test('capturas em JPEG', async () => {
  for (const tool of ['game_screenshot', 'nui_screenshot']) equal((await call(tool)).mimeType, 'image/jpeg')
})
await test('coords_check sem mapa ali responde desconhecido', async () => {
  const { points } = await call('coords_check', { points: [{ x: 0, y: 0, z: 70 }] })
  equal([points[0].status, points[0].nearest], ['unknown', null])
})
await test('a planta 2D sai pelo daemon, só com o token', async () => {
  const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
  const world = await (await fetch('http://127.0.0.1:30925/sim/world?player=1', { headers: { 'x-fxpilot-token': token } })).json()
  equal(typeof world.x, 'number')
  const joined = await fetch('http://127.0.0.1:30925/sim/connect?player=1', { method: 'POST', headers: { 'x-fxpilot-token': token } })
  equal((await joined.json()).already, true)
  equal((await fetch('http://127.0.0.1:30925/sim/world')).status, 403)
  equal((await fetch('http://127.0.0.1:30940/sim/status', { method: 'POST' })).status, 403)
})
await test('o console da janela lê o log do simulador e manda o comando para ele', async () => {
  const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
  const api = (path, body) =>
    fetch(`http://127.0.0.1:30925${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-fxpilot-token': token, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, ...(await r.json()) }))
  const { cursor } = await api('/logs/server?env=sim&raw=1')
  equal((await api('/command?env=sim', { command: 'ensure painel' })).status, 200)
  await new Promise((resolve) => setTimeout(resolve, 500))
  const after = await api(`/logs/server?env=sim&raw=1&since=${cursor}`)
  equal([after.status, after.lines.some((line) => line.includes('painel'))], [200, true])
  equal([(await api('/logs/client?env=sim')).status, (await api('/logs/nui?env=sim')).status], [200, 200])
  // Sem env é o servidor de verdade, que aqui não está rodando.
  equal((await api('/logs/server')).status, 500)
})
await test('a planta mostra quem está longe, fora do escopo do client', async () => {
  await lua('SetEntityCoords(PlayerPedId(), 3000.0, 4000.0, 30.0) Wait(2000)', { player: 2 })
  const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
  const world = await (await fetch('http://127.0.0.1:30925/sim/world?player=1', { headers: { 'x-fxpilot-token': token } })).json()
  const far = world.entities.filter((entity) => entity.x > 2900)
  equal([far.length, far[0]?.type, !!far[0]?.name, Math.round(far[0]?.y / 10)], [1, 'ped', true, 400])
})
await test('a janela acompanha o modo de quem foi iniciado', async () => {
  const mode = async () => (await call('env_status')).mode
  equal(await mode(), 'headless')
  const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
  await fetch('http://127.0.0.1:30925/mode/game', { method: 'POST', headers: { 'x-fxpilot-token': token } })
  equal(await mode(), 'game')
  await call('game_connect')
  equal(await mode(), 'headless')
})
await test('para limpo', async () => equal((await call('env_control', { target: 'sim', action: 'stop' })).status.sim.running, false))

child.kill()
const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
await fetch('http://127.0.0.1:30925/shutdown', { method: 'POST', headers: { 'x-fxpilot-token': token } }).catch(() => {})
await new Promise((resolve) => setTimeout(resolve, 500))
try {
  rmSync(dir, { recursive: true, force: true })
} catch {
  // No Windows o daemon pode ainda segurar um arquivo; a pasta é temporária.
}
console.log(failed === 0 ? '\ntudo certo' : `\n${failed} falharam`)
process.exit(failed === 0 ? 0 : 1)
