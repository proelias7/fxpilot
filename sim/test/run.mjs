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
const token = () => readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
const api = (path, body) =>
  fetch(`http://127.0.0.1:30925${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-fxpilot-token': token(), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
await test('a janela recebe as NUIs com transparência e devolve teclado e mouse', async () => {
  const frame = async (since) => {
    const response = await api(`/sim/screen?player=1&since=${since}`)
    if (response.status === 204) return undefined
    const bytes = Buffer.from(await response.arrayBuffer())
    // Cabeçalho do PNG: tipo de cor 6 é RGB com transparência.
    return { id: bytes.readUInt32LE(0), width: bytes.readUInt32BE(20), color: bytes[29] }
  }
  const press = (key, code, keyCode) => ['keydown', 'keyup'].map((type) => ({ type, key, code, keyCode, modifiers: 0 }))
  // Um DevTools de fora que se conecta e sai não pode deixar a tela branca.
  const [page] = await (await fetch('http://127.0.0.1:13982/json')).json().then((all) => all.filter(({ type }) => type === 'page'))
  const outside = new WebSocket(page.webSocketDebuggerUrl)
  await once(outside, 'open')
  outside.send(JSON.stringify({ id: 1, method: 'Emulation.setDefaultBackgroundColorOverride', params: {} }))
  await once(outside, 'message')
  outside.close()
  let last = await frame(0)
  equal([last.width, last.color], [1920, 6])
  // Sem NUI com foco a tecla é do jogo: F5 abre o painel pelo RegisterKeyMapping.
  equal((await (await api('/sim/world?player=1')).json()).nui, { cursor: false, focus: false })
  await api('/sim/input?player=1', press('F5', 'F5', 116))
  await run({ do: 'nui_wait', resource: 'painel', text: 'Sacar' })
  equal((await (await api('/sim/world?player=1')).json()).nui, { cursor: true, focus: true })
  const next = await frame(last.id)
  if (next === undefined || next.id === last.id) throw new Error('a tela não mudou quando o painel abriu')
  // F5 numa página de verdade a recarregaria.
  await api('/sim/input?player=1', press('F5', 'F5', 116))
  const at = await call('nui_eval', { resource: 'painel', code: "(() => { const r = document.querySelector('input').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()" })
  const mouse = (type) => ({ type, x: at[0], y: at[1], button: 0, buttons: type === 'down' ? 1 : 0, clicks: 1 })
  await api('/sim/input?player=1', [mouse('move'), mouse('down'), mouse('up'), ...press('7', 'Digit7', 55), { type: 'text', text: '5' }])
  const typed = await call('nui_eval', { resource: 'painel', code: "document.querySelector('input').value" })
  if (!String(typed).endsWith('75')) throw new Error(JSON.stringify([at, typed]))
  await api('/sim/input?player=1', press('Escape', 'Escape', 27))
  await new Promise((resolve) => setTimeout(resolve, 300))
  equal((await (await api('/sim/world?player=1')).json()).nui.focus, false)
})
await test('segurar W anda e soltar para', async () => {
  const place = async () => (await (await api('/sim/world?player=1')).json()).y
  const key = (type) => ({ type, key: 'w', code: 'KeyW', keyCode: 87, modifiers: 0 })
  const start = await place()
  await api('/sim/input?player=1', [key('keydown')])
  await new Promise((resolve) => setTimeout(resolve, 500))
  await api('/sim/input?player=1', [{ type: 'release' }])
  await new Promise((resolve) => setTimeout(resolve, 100))
  const stop = await place()
  if (stop - start < 1) throw new Error(`andou ${stop - start} m`)
  await new Promise((resolve) => setTimeout(resolve, 200))
  equal(await place(), stop)
})
await test('a planta traz veículos no tamanho deles e o que os scripts desenham', async () => {
  await lua(`
    local p = GetEntityCoords(PlayerPedId())
    RequestModel('adder') while not HasModelLoaded('adder') do Wait(0) end
    CreateVehicle('adder', p.x + 5.0, p.y, p.z, 90.0, true, false)
    CreateObject('prop_atm_01', p.x - 3.0, p.y, p.z, false, false, false)
    CreateThread(function()
      for _ = 1, 600 do
        DrawMarker(1, p.x + 2.5, p.y + 1.5, p.z - 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.5, 1.5, 1.0, 247, 129, 53, 180, false, false, 2, false, nil, nil, false)
        SetDrawOrigin(p.x, p.y + 2.0, p.z, 0)
        SetTextEntry('STRING') AddTextComponentString('~g~Garagem') DrawText(0.0, 0.0)
        ClearDrawOrigin()
        BeginTextCommandDisplayHelp('STRING') AddTextComponentSubstringPlayerName('Pressione ~INPUT_CONTEXT~') EndTextCommandDisplayHelp(0, false, false, -1)
        Wait(0)
      end
    end)
    Wait(200)`)
  const world = await (await api('/sim/world?player=1')).json()
  const car = world.entities.find(({ type }) => type === 'vehicle')
  equal([car.model, car.heading, car.box], ['adder', 90, [-1.07, -2.21, -0.6, 1.07, 2.29, 0.63]])
  const [marker] = world.drawn.markers
  equal([world.drawn.markers.length, marker.type, marker.w, marker.color], [1, 1, 1.5, [247, 129, 53, 180]])
  equal([world.drawn.labels[0].text, world.drawn.help], ['Garagem', 'Pressione [E]'])
  equal(await lua('local p = GetEntityCoords(PlayerPedId()) local on, x, y = GetScreenCoordFromWorldCoord(p.x, p.y, p.z) return { on, x, y }'), [1, 0.5, 0.5])
  equal(await lua("local a, b = GetModelDimensions(GetHashKey('adder')) return b.y > a.y"), true)
  // Quem já tem as paredes daqui não as recebe de novo.
  equal([!!world.plan, 'plan' in (await (await api(`/sim/world?player=1&known=${world.plan.at.join(',')}`)).json())], [true, false])
})
await test('a câmera de um script mostra o personagem, e a bone enquadra a cabeça', async () => {
  const world = async () => (await api('/sim/world?player=1')).json()
  equal((await world()).scene, undefined)
  const [x, y] = await lua(`
    local ped = PlayerPedId()
    SetPedComponentVariation(ped, 11, 7, 2, 0)
    cam = CreateCam('DEFAULT_SCRIPTED_CAMERA', true)
    local c = GetOffsetFromEntityInWorldCoords(ped, 0.0, 1.2, 0.6)
    SetCamCoord(cam, c.x, c.y, c.z)
    PointCamAtPedBone(cam, ped, 31086, 0.0, 0.0, 0.0, true)
    RenderScriptCams(true, false, 0, true, true)
    Wait(100)
    local head = GetPedBoneCoords(ped, 31086, 0.0, 0.0, 0.0)
    local _, x, y = GetScreenCoordFromWorldCoord(head.x, head.y, head.z)
    return { x, y }`)
  equal([Math.round(x * 100), Math.round(y * 100)], [50, 50])
  const { scene } = await world()
  equal([scene.actors[0].type, scene.actors[0].components[11]], ['ped', [7, 2]])
  await lua('RenderScriptCams(false, false, 0, true, true) DestroyCam(cam, true) Wait(100)')
  equal((await world()).scene, undefined)
})
await test('natives que guardam estado o devolvem, e o que não faz nada fica no log do simulador', async () => {
  equal(
    await lua(`
      DecorRegister('fx_nivel', 3)
      SetPlayerWantedLevel(PlayerId(), 3, false) SetPlayerWantedLevelNow(PlayerId(), false)
      return { DecorSetInt(PlayerPedId(), 'fx_nivel', 7), DecorGetInt(PlayerPedId(), 'fx_nivel'), GetPlayerWantedLevel(PlayerId()) }`),
    [1, 7, 3],
  )
  await lua('SetPlayerWantedLevel(PlayerId(), 0, false) SetPlayerWantedLevelNow(PlayerId(), false) SetVisualSettingFloat("a", 1.0)')
  const { lines } = await call('logs', { source: 'simulator', contains: 'SetVisualSettingFloat' })
  equal([lines.length, lines[0].includes('FiveRunner')], [1, false])
  equal((await call('logs', { source: 'client', contains: 'SetVisualSettingFloat' })).lines, [])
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
  await lua("print('^1um\\ndois') print('tres')", { side: 'server' })
  await new Promise((resolve) => setTimeout(resolve, 300))
  const colored = (await api(`/logs/server?env=sim&raw=1&since=${after.cursor}`)).lines.map((line) => line.replace(/^\d\d:\d\d:\d\d \x1b\[38;5;\d+m\[ *([^\]]+)\]\x1b\[0m /, '$1|'))
  // A cor atravessa as linhas do mesmo print e não passa para o próximo.
  equal(colored.filter((line) => /um|dois|tres/.test(line)), ['script:agent_bridge|^1um', 'script:agent_bridge|^1dois', 'script:agent_bridge|tres'])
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
const last = token()
await fetch('http://127.0.0.1:30925/shutdown', { method: 'POST', headers: { 'x-fxpilot-token': last } }).catch(() => {})
await new Promise((resolve) => setTimeout(resolve, 500))
const crash = readFileSync(join(dir, 'logs/sim.log'), 'utf8').trim()
if (failed > 0 && crash !== '') console.log(crash.slice(-3000))
try {
  rmSync(dir, { recursive: true, force: true })
} catch {
  // No Windows o daemon pode ainda segurar um arquivo; a pasta é temporária.
}
console.log(failed === 0 ? '\ntudo certo' : `\n${failed} falharam`)
process.exit(failed === 0 ? 0 : 1)
