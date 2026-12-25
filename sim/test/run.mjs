// Teste de ponta a ponta do simulador pelo MCP do fxpilot. Não precisa de FiveM, FXServer nem MariaDB:
//   node sim/build.mjs && cargo build && node sim/test/run.mjs [caminho do fxpilot]
// SIM_ONLY=<regex> roda só os testes com esse nome.
// SIM_BROWSER aponta o navegador, se não for o Chromium instalado ou, no Windows, o Edge.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { joaat } from '../src/geometry/meta.ts'
import { boxYbn, ymap } from './meta.ts'
import { ycd } from './ycd.ts'
import { boxYdr, carYft, clothYdd } from './ydr.ts'
import { ytd } from './ytd.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const exe = process.argv[2] ?? join(here, '../../target/debug', process.platform === 'win32' ? 'fxpilot.exe' : 'fxpilot')
const dir = mkdtempSync(join(tmpdir(), 'fxpilot-sim-'))
cpSync(join(here, 'server'), join(dir, 'server'), { recursive: true })
// O recorte do minimapa que um HUD põe no lugar do jogo: aqui, só a metade de cima.
mkdirSync(join(dir, 'server/resources/[demo]/painel/stream'))
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/recorte.ytd'), ytd('radarmasksm', 64, 32, (_x, y) => (y < 4 ? 255 : 0)))
// Uma caixa azul de 2 m, com a mesma textura nas seis faces: a máquina em que um script põe a tela.
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/maquina.ydr'), boxYdr([-1, -1, 0], [1, 1, 2], 0x001f))
// Um clipe de 2,5 s que afasta o braço direito do corpo.
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/braco@aberto.ycd'), ycd([{ name: 'abre', frames: 76, seconds: 2.5, tracks: [{ bone: 40269, kind: 1, axes: [-0.0622, 0.3612, 0.1358, 0.9205] }, { bone: 28252, kind: 1, axes: [0, 0, 0.0395, 0.9992] }] }]))
// Uma luz pendurada: a base dela fica bem acima da origem.
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/luz.ydr'), boxYdr([-0.3, -0.3, 0.43], [0.3, 0.3, 0.6], 0x001f))
// Um mapa longe de tudo: um chão verde de 40 m, com colisão, e uma parede azul em cima dele.
const mapa = (...walls) => ymap([{ model: 'laje', at: [3000, 3000, 10], reach: 200 }, ...walls.map((at) => ({ model: 'parede', at, reach: 200 }))])
const mapFile = join(dir, 'server/resources/[demo]/painel/stream/predio.ymap')
writeFileSync(mapFile, mapa([3000, 3005, 10]))
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/laje.ydr'), boxYdr([-20, -20, -1], [20, 20, 0], 0x07e0))
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/laje.ybn'), boxYbn([2980, 2980, 9], [3020, 3020, 10]))
// Num canto da laje, quatro degraus e um muro, para a câmera.
for (let i = 0; i < 4; i++) writeFileSync(join(dir, `server/resources/[demo]/painel/stream/degrau${i}.ybn`), boxYbn([2984, 3010 + i * 0.4, 10], [2988, 3018, 10.2 + i * 0.2]))
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/muro.ybn'), boxYbn([2982, 2985, 10], [2998, 2985.5, 16]))
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/caixa_vermelha.ydr'), boxYdr([-1, -1, 0], [1, 1, 2], 0xf800))
// Um pacote de armas que o server.cfg não sobe: só vale depois do ensure, e o que ele troca na pistola some com o stop.
mkdirSync(join(dir, 'server/resources/[demo]/arsenal/meta/armas'), { recursive: true })
writeFileSync(join(dir, 'server/resources/[demo]/arsenal/fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\n-- data_file 'WEAPONINFO_FILE' 'meta/velho.meta'\ndata_file 'WEAPONINFO_FILE' 'meta/**/*_armas.meta'\ndata_file('WEAPONCOMPONENTSINFO_FILE')('meta/pentes.meta')\n")
const fuzil = (name, damage) => `<Item type="CWeaponInfo"><Name>${name}</Name><DamageType>BULLET</DamageType><FireType>INSTANT_HIT</FireType><Group>GROUP_RIFLE</Group><AmmoInfo ref="AMMO_RIFLE" /><ClipSize value="40" /><Damage value="${damage}" /><TimeBetweenShots value="0.1" /><WeaponRange value="120" /></Item>`
writeFileSync(join(dir, 'server/resources/[demo]/arsenal/meta/armas/novas_armas.meta'), fuzil('WEAPON_FUZILAZUL', 11) + fuzil('WEAPON_FUZILROSA', 21) + fuzil('WEAPON_PISTOL', 1))
writeFileSync(join(dir, 'server/resources/[demo]/arsenal/meta/velho.meta'), fuzil('WEAPON_FUZILVELHO', 31))
writeFileSync(join(dir, 'server/resources/[demo]/arsenal/meta/pentes.meta'), '<Item type="CWeaponComponentClipInfo"><Name>COMPONENT_FUZILROSA_CLIP_02</Name><ClipSize value="90" /></Item>')
writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/parede.ydr'), boxYdr([-4, -0.25, 0], [4, 0.25, 6], 0x001f))
// Um pacote que o server.cfg não sobe: uma caixa, um chão de mapa, um veículo, uma arma e uma camisa, que só entram no jogo com ensure.
const pack = join(dir, 'server/resources/[demo]/pacote')
mkdirSync(join(pack, 'stream'), { recursive: true })
writeFileSync(join(pack, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\n")
writeFileSync(join(pack, 'vehicles.meta'), '<CVehicleModelInfo__InitDataList><InitDatas><Item><modelName>carrinho</modelName><gameName>CARRINHO</gameName><handlingId>CARRINHO_H</handlingId><type>VEHICLE_TYPE_CAR</type><vehicleClass>VC_SUPER</vehicleClass></Item></InitDatas></CVehicleModelInfo__InitDataList>')
// O mesmo carro com dois handlings: o leve e fraco de fábrica, e o que um script põe nele.
writeFileSync(join(pack, 'handling.meta'), '<CHandlingDataMgr><HandlingData><Item type="CHandlingData"><handlingName>CARRINHO_H</handlingName><fMass value="700.0" /><fInitialDriveForce value="0.12" /><fInitialDriveMaxFlatVel value="90.0" /><fInitialDragCoeff value="3.0" /><nInitialDriveGears value="3" /><vecInertiaMultiplier x="1.0" y="1.1" z="1.2" /></Item></HandlingData></CHandlingDataMgr>')
writeFileSync(join(pack, 'weapons.meta'), '<Item type="CWeaponInfo"><Name>WEAPON_PACOTE</Name><Group>GROUP_PISTOL</Group><ClipSize value="7" /></Item>')
writeFileSync(join(pack, 'stream/caixote.ydr'), boxYdr([-1, -1, 0], [1, 1, 2], 0xf800))
writeFileSync(join(pack, 'stream/carrinho.yft'), carYft([-1, -2, -0.5], [1, 2, 1], 0xffff, 0.4, { wheel_lf: [-1, 1.4, -0.5], wheel_rf: [1, 1.4, -0.5], wheel_lr: [-1, -1.4, -0.5], wheel_rr: [1, -1.4, -0.5] }))
// No lugar de uma camisa do jogo, uma caixa vermelha no peito: no esqueleto dos peds, o osso 38 é a coluna de cima.
writeFileSync(join(pack, 'stream/mp_m_freemode_01^jbib_015_u.ydd'), clothYdd('jbib_015_u', [-0.3, -0.25, 0], [0.3, 0.25, 0.5], 0xf800, 38))
writeFileSync(join(pack, 'carvariations.meta'), '<CVehicleModelInfoVariation><variationData><Item><modelName>carrinho</modelName><colors><Item><indices content="char_array">27 0 0 0 0 0</indices></Item></colors></Item></variationData></CVehicleModelInfoVariation>')
writeFileSync(join(pack, 'stream/tapume.ymap'), ymap([{ model: 'tapume', at: [4000, 4005, 10], reach: 200 }]))
writeFileSync(join(pack, 'stream/tapume.ydr'), boxYdr([-4, -0.25, 0], [4, 0.25, 6], 0x001f))
// Para as tools de enxergar: um alvo branco, um cubo de cor em cada lado dele, e uma resource com defeitos. Fora do server.cfg.
const olhar = join(dir, 'server/resources/[demo]/olhar')
mkdirSync(join(olhar, 'stream'), { recursive: true })
mkdirSync(join(olhar, 'web'))
writeFileSync(join(olhar, 'stream/olhar_alvo.ydr'), boxYdr([-0.5, -0.8, 0], [0.5, 0.8, 1.4], 0xffff))
for (const [name, color] of [['frente', 0xf800], ['tras', 0x07e0], ['direita', 0x001f], ['esquerda', 0xffe0]]) writeFileSync(join(olhar, `stream/olhar_${name}.ydr`), boxYdr([-0.2, -0.2, 0], [0.2, 0.2, 0.4], color))
writeFileSync(join(olhar, 'web/index.html'), '<body></body>')
writeFileSync(join(olhar, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\nauthor 'teste'\nversion '1.2.0'\nui_page 'web/index.html'\nfiles { 'web/index.html', 'web/sumiu.js' }\nclient_script 'client.lua'\nserver_scripts { 'server.lua', 'nao_existe.lua' }\n")
writeFileSync(join(olhar, 'server.lua'), `
exports('dobro', function(n) return n * 2 end)
exports('carro', function(x, y, z) return NetworkGetNetworkIdFromEntity(CreateVehicleServerSetter(GetHashKey('carrinho'), 'automobile', x, y, z, 0.0)) end)
RegisterCommand('olhar_server', function() end)
RegisterNetEvent('olhar:oi', function() end)
AddEventHandler('playerDropped', function() end)
CreateThread(function() error('falha de teste do olhar') end)
`)
writeFileSync(join(olhar, 'client.lua'), `
local function obj(name, x, y, z, heading)
  local model = GetHashKey(name)
  RequestModel(model)
  while not HasModelLoaded(model) do Wait(0) end
  local made = CreateObjectNoOffset(model, x, y, z, false, false, false)
  SetEntityHeading(made, heading)
  FreezeEntityPosition(made, true)
  return made
end
exports('montar', function(x, y, z)
  local target = obj('olhar_alvo', x, y, z, 90.0)
  for name, at in pairs({ olhar_frente = vector3(0.0, 2.0, 0.0), olhar_tras = vector3(0.0, -2.0, 0.0), olhar_direita = vector3(2.0, 0.0, 0.0), olhar_esquerda = vector3(-2.0, 0.0, 0.0) }) do
    local p = GetOffsetFromEntityInWorldCoords(target, at.x, at.y, at.z)
    obj(name, p.x, p.y, p.z, 90.0)
  end
  local blip = AddBlipForCoord(x, y, z)
  BeginTextCommandSetBlipName('STRING')
  AddTextComponentSubstringPlayerName('Ponto do olhar')
  EndTextCommandSetBlipName(blip)
  CreateThread(function()
    while GetResourceState('olhar') == 'started' do
      DrawMarker(1, x + 3.0, y, z, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.5, 255, 0, 255, 100, false, false, 2, false, nil, nil, false)
      SetDrawOrigin(x, y, z + 2.0, 0)
      BeginTextCommandDisplayText('STRING')
      AddTextComponentSubstringPlayerName('~r~Alvo do olhar')
      EndTextCommandDisplayText(0.0, 0.0)
      ClearDrawOrigin()
      Wait(0)
    end
  end)
  return target
end)
RegisterCommand('olhar_foco', function() SetNuiFocus(true, true) end)
RegisterCommand('olhar_solta', function() SetNuiFocus(false, false) end)
RegisterKeyMapping('olhar_foco', 'Foca o olhar', 'keyboard', 'F9')
RegisterNUICallback('olhar_ok', function(_, cb) cb('ok') end)
`)
const quebrada = join(dir, 'server/resources/[demo]/olhar_quebrada')
mkdirSync(quebrada)
writeFileSync(join(quebrada, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\ndependency 'naoexiste'\n")
// No Windows o fxpilot só usa um navegador que a config aponte.
const browser = process.env.SIM_BROWSER || (process.platform === 'win32' ? join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe') : undefined)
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
identifiers = ["license:abc", "steam:110000100000001"]
${browser ? `browser = ${q(browser)}` : ''}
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
CREATE TABLE \`contas\` (\`id\` int(11) NOT NULL AUTO_INCREMENT, \`nome\` varchar(50) NOT NULL, \`saldo\` int(11) NOT NULL DEFAULT 0, PRIMARY KEY (\`id\`)) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4;
INSERT INTO \`contas\` VALUES (1,'Agente',500);
CREATE TABLE \`characters\` (\`id\` int(11) NOT NULL AUTO_INCREMENT, \`license\` varchar(50) DEFAULT NULL, \`name\` varchar(50) DEFAULT NULL, \`name2\` varchar(50) DEFAULT NULL, \`bank\` int(11) DEFAULT 0, PRIMARY KEY (\`id\`), KEY \`license\` (\`license\`)) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4;
INSERT INTO \`characters\` VALUES (1,'110000100000001','Ana','Lima',50);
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
/** O que nenhum log do fxpilot diz: o nome do motor, nem simulador ou emulador. */
const BANNED = /fiverunner|simulad|simulator|emulad|emulator|emulated/i
const saldo = async () => (await call('db_query', { sql: "SELECT saldo FROM contas WHERE nome = 'Agente'" })).rows[0].saldo

let failed = 0
/** SIM_ONLY=regex roda, depois da entrada, só os testes com esse nome. */
const only = process.env.SIM_ONLY && new RegExp(process.env.SIM_ONLY)
let inside = false
let page
/** Os testes que usam a tela já podem abri-la: antes disso, `open` nem existe. */
let screens = false
async function test(name, body) {
  if (only && inside && !only.test(name)) return
  if (name.startsWith('game_connect')) inside = true
  const start = performance.now()
  try {
    if (only && screens && only.test(name)) page ??= await open()
    await body()
    console.log(`ok     ${name} (${Math.round(performance.now() - start)} ms)`)
  } catch (error) {
    failed++
    console.log(`FALHOU ${name}\n       ${String(error.message).slice(0, 600)}`)
  }
}

await test('com o emulador parado, o erro diz como subi-lo', async () => {
  for (const [tool, args] of [['game_state'], ['db_query', { sql: 'SELECT 1' }], ['server_command', { command: 'status' }], ['coords_check', { points: [{ x: 0, y: 0, z: 70 }] }]]) {
    const error = await call(tool, args).then(() => '', (error) => error.message)
    if (!error.includes('chame game_connect')) throw new Error(`${tool}: ${error}`)
  }
})
await test('navegador que não abre dá erro e não derruba o emulador', async () => {
  await call('env_control', { target: 'sim', action: 'start' })
  const taken = createServer((_request, response) => response.end('[]')).listen(13982, '127.0.0.1')
  await once(taken, 'listening')
  const error = await call('game_connect').then(() => '', (error) => error.message)
  taken.closeAllConnections()
  await new Promise((resolve) => taken.close(resolve))
  equal([error.includes('outro programa'), (await call('env_status')).sim.running], [true, true])
})
await test('game_connect sobe o emulador e entra', async () => equal((await call('game_connect')).ok, true))
await test('o player emulado é quem a config diz, e inventa só o que falta', async () => {
  const mine = await lua('GetPlayerIdentifiers(GetPlayers()[1])', { side: 'server' })
  equal([mine.slice(0, 2), mine.length, mine[3]], [['license:abc', 'steam:110000100000001'], 4, 'ip:127.0.0.1'])
})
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
await test('o restore devolve datas, bytes e números como estavam', async () => {
  const sql = (sql) => call('db_query', { sql })
  await sql('CREATE TABLE tipos (id BIGINT PRIMARY KEY, quando DATETIME, em TIMESTAMP NULL, dia DATE, hora TIME, ligado TINYINT(1), bits BIT(1), bytes BLOB, dados JSON, preco DECIMAL(10,2), media DOUBLE, tipo ENUM("a","b"), vazio TEXT)')
  await sql(`INSERT INTO tipos VALUES (9007199254740993, '2026-12-22 08:42:32', '2026-01-02 03:04:05', '2026-12-24', '13:05:00', 1, b'1', X'00FF80', '{"a":[1,"é"]}', 12.30, 0.1, 'b', NULL)`)
  const all = 'SELECT CONCAT(id) id, CONCAT(quando) quando, CONCAT(em) em, CONCAT(dia) dia, CONCAT(hora) hora, ligado + 0 ligado, bits + 0 bits, HEX(bytes) bytes, CONCAT(dados) dados, CONCAT(preco) preco, media, tipo, vazio FROM tipos'
  const { rows: before } = await sql(all)
  equal([before[0].quando, before[0].bytes, before[0].bits], ['2026-12-22 08:42:32', '00FF80', 1])
  await call('db_snapshot', { name: 'tipos' })
  await sql('DELETE FROM tipos')
  await call('db_restore', { name: 'tipos' })
  equal((await sql(all)).rows, before)
})
await test('o dump do MariaDB entra sem erro', async () => {
  equal((await call('env_status')).sim.start.seedErrors, [])
  equal((await call('db_query', { sql: 'SELECT nome FROM itens ORDER BY id' })).rows, [{ nome: 'água\nSET NAMES' }, { nome: 'pão' }])
})
await test('os .sql das resources não rodam por cima da cópia do banco', async () => {
  equal((await call('db_query', { sql: 'SELECT COUNT(*) AS n FROM contas' })).rows, [{ n: 1 }])
  equal((await call('logs', { source: 'simulator', contains: '.sql files of the resources did not run' })).lines.length, 1)
})
await test('information_schema com mais de 500 colunas', async () => {
  const columns = Array.from({ length: 600 }, (_, i) => `c${i} INT`).join(', ')
  await call('db_query', { sql: `CREATE TABLE larga (${columns})` })
  const sql = "SELECT COLUMN_NAME, ORDINAL_POSITION FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'larga' AND ORDINAL_POSITION > 599"
  equal((await call('db_query', { sql })).rows, [{ COLUMN_NAME: 'c599', ORDINAL_POSITION: 600 }])
})
// Uma tabela do Lua não tem ordem de chaves.
const sorted = (value) => JSON.parse(JSON.stringify(value), (_key, each) => (each?.constructor === Object ? Object.fromEntries(Object.entries(each).sort()) : each))
const sql = async (text) => sorted((await call('db_query', { sql: text })).rows)
const faltando = (code) => lua(`return exports.faltando:${code}`, { side: 'server' })
const tables = () => call('db_tables')
const entry = async (name) => (await tables()).missing.find(({ table }) => table === name)
const fails = async (name, args, part) => {
  const error = await call(name, args).then(() => 'não falhou', (error) => error.message)
  if (!error.includes(part)) throw new Error(error)
}
const created = async () => (await call('env_status')).sim.start.created.sort()
await test('na partida, só o que tem definição é criado; o palpite fica pendente', async () => {
  equal(await created(), ['adiada', 'loja', 'loja_log'])
  // O .js de uma pasta de interface não fala com o banco.
  equal(await entry('so_na_interface'), undefined)
  const before = await entry('skins_timed_grants')
  equal([before.status, before.origin, before.guess, before.used_by[0].resource, before.used_by[0].file, before.queries.length, 'rows' in before], ['pending', 'guess', true, 'faltando', 'server.lua', 4, false])
  if (!before.create.includes('`skin_ref` VARCHAR(255)')) throw new Error(before.create)
  await fails('db_query', { sql: 'SELECT * FROM users' }, "doesn't exist")
  equal((await call('logs', { source: 'simulator', contains: 'skins_timed_grants' })).lines, [])
})
await test('FOREIGN KEY para tabela sem definição sai, sem inventar a referenciada', async () => {
  const { create, emulator } = await call('db_tables', { table: 'loja_log' })
  equal([create.includes('FOREIGN'), emulator.origin, emulator.problems, await entry('sem_definicao')], [false, 'sql', undefined, undefined])
})
await test('CREATE TABLE de um script que não rodou vale depois da partida', async () => {
  const adiada = await entry('adiada')
  equal([adiada.status, adiada.origin, adiada.source, adiada.guess], ['created', 'script', 'faltando/server.lua', false])
  equal(await faltando('adiada()'), [])
})
await test('tabela sem definição é criada por palpite, com os tipos do que o script manda', async () => {
  equal(await faltando("dar(7, 'abc', 1700000000)"), 1)
  equal(sorted(await faltando('vencidas(1800000000)')), [{ id: 1, skin_ref: 'abc', uid: 7 }])
  equal((await call('db_tables', { table: 'skins_timed_grants' })).columns.map(({ name, type }) => [name, type.replace(/\(.*/, '')]), [['id', 'bigint'], ['uid', 'bigint'], ['skin_ref', 'varchar'], ['expires_at', 'bigint']])
  await faltando('tirar(99)')
  const after = await entry('skins_timed_grants')
  equal([after.status, after.origin, after.queries.length], ['created', 'guess', 4])
  equal(await created(), ['adiada', 'loja', 'loja_log', 'skins_timed_grants'])
})
await test('resource em JavaScript: a tabela que falta é criada na consulta', async () => {
  equal((await entry('do_js')).status, 'pending')
  equal(sorted(await lua('local p = promise.new() exports.faltando:js(function(rows) p:resolve(rows) end) return Citizen.Await(p)', { side: 'server' })), [{ n: 7, nome: 'a' }])
  equal([(await entry('do_js')).status, (await entry('do_js')).origin], ['created', 'guess'])
})
await test('define aceita uma tabela pendente', async () => {
  equal((await entry('users')).status, 'pending')
  const users = await call('db_tables', { define: 'CREATE TABLE users (identifier VARCHAR(60) PRIMARY KEY, money INT)' })
  equal([users.emulator.origin, (await entry('users')).status], ['agent', 'created'])
})
await test('a definição de um .sql vale, sem mudar as tabelas da cópia do banco', async () => {
  equal(sorted(await faltando('loja()')), [{ dono: 1, item: 'pão', preco: 10 }])
  const loja = await entry('loja')
  equal([loja.origin, loja.source, loja.guess, loja.problems], ['sql', 'faltando/sql/01_loja.sql', false, undefined])
  equal(await sql('SELECT COUNT(*) AS n, MIN(saldo) > 0 AS com_saldo FROM contas'), [{ com_saldo: 1, n: 1 }])
})
await test('nome montado em pedaços é criado quando a consulta falha', async () => {
  equal(await entry('montada'), undefined)
  equal(await faltando('montada()'), [])
  equal((await entry('montada')).origin, 'guess')
})
await test('o script que cria a própria tabela é quem a cria', async () => {
  equal(await sql('SELECT n FROM propria'), [{ n: 'inicial' }])
  equal(await entry('propria'), undefined)
})
await test('coluna nova numa query posterior entra no palpite', async () => {
  equal(await faltando("apelido('zé')"), 'zé')
  // O id pedido depois de já haver linhas: elas são numeradas.
  equal(await faltando('semid()'), 'y')
})
await test('consulta do agente a tabela que falta continua dando erro', async () => {
  await fails('db_query', { sql: 'SELECT * FROM nao_existe' }, "doesn't exist")
  equal(await entry('nao_existe'), undefined)
})
await test('define troca a estrutura, guarda as linhas e não toca na cópia do banco', async () => {
  const define = 'CREATE TABLE skins_timed_grants (id BIGINT AUTO_INCREMENT PRIMARY KEY, uid BIGINT, skin_ref VARCHAR(64), expires_at BIGINT, nota VARCHAR(10) DEFAULT "ok")'
  const changed = await call('db_tables', { define })
  equal([changed.rows, changed.emulator.origin, changed.emulator.guess], [1, 'agent', false])
  equal(await sql('SELECT uid, skin_ref, nota FROM skins_timed_grants'), [{ nota: 'ok', skin_ref: 'abc', uid: 7 }])
  await fails('db_tables', { define: 'CREATE TABLE skins_timed_grants (uid BIGINT, UNIQUE KEY (nada))' }, 'nada')
  await fails('db_tables', { define: 'CREATE TABLE skins_timed_grants (skin_ref INT)' }, 'abc')
  equal(await sql('SELECT uid, skin_ref, nota FROM skins_timed_grants'), [{ nota: 'ok', skin_ref: 'abc', uid: 7 }])
  await fails('db_tables', { define: 'CREATE TABLE contas (id INT)' }, 'db_query')
  equal(await sql('SELECT COUNT(*) AS n FROM contas'), [{ n: 1 }])
})
await test('tabela que falta numa transação: falha inteira, e a próxima funciona', async () => {
  equal(await faltando('transacao()'), false)
  equal(await sql('SELECT COUNT(*) AS n FROM skins_timed_grants WHERE uid = 99'), [{ n: 0 }])
  equal(await faltando('transacao()'), true)
  equal(await sql('SELECT n FROM emtransacao'), [{ n: 5 }])
})
await test('com o .sql escrito e um restart, a tabela de palpite vazia é refeita', async () => {
  equal(await faltando('palpite()'), [])
  equal((await entry('so_palpite')).origin, 'guess')
  writeFileSync(join(dir, 'server/resources/[demo]/faltando/sql/04_palpite.sql'), 'CREATE TABLE so_palpite (chave VARCHAR(10) PRIMARY KEY, valor INT);\n')
  await call('server_command', { command: 'restart faltando' })
  const remade = await entry('so_palpite')
  equal([remade.origin, remade.source, remade.guess], ['sql', 'faltando/sql/04_palpite.sql', false])
})
await test('tabela apagada some da lista e volta quando o script a usa', async () => {
  await call('db_query', { sql: 'DROP TABLE montada' })
  equal(await entry('montada'), undefined)
  equal(await faltando('montada()'), [])
  equal((await entry('montada')).status, 'created')
})
await test('o console do servidor diz o que foi criado', async () => {
  const headers = { 'x-fxpilot-token': readFileSync(join(dir, '.bridge-token'), 'utf8').trim() }
  const server = (await (await fetch('http://127.0.0.1:30925/logs/server?env=sim&raw=1', { headers })).json()).lines
  const notes = (await call('logs', { source: 'simulator', contains: 'skins_timed_grants', limit: 100 })).lines
  const told = ['skins_timed_grants', 'não existe no banco real', 'faltando', 'O banco real não foi alterado']
  for (const lines of [server, notes]) {
    if (!lines.some((line) => told.every((part) => line.includes(part)))) throw new Error(JSON.stringify(lines.slice(-20)))
  }
})
await test('GetFrameTime anda', async () => equal(await lua('Wait(0) local t = GetFrameTime() return t > 0 and t <= 0.1'), true))
await test('Escape chega à NUI com foco', async () => {
  await run({ do: 'nui_key', key: 'Escape' }, { do: 'sleep', ms: 100 })
  equal(await lua('return IsNuiFocused()'), false)
})
await test('uma tabela que o JSON não carrega volta mesmo assim', async () => {
  for (const side of ['client', 'server']) {
    equal(await lua("return { 'x', a = 1, [7] = { 'y', 'z' }, fim = math.huge }", { side }), { 1: 'x', 7: ['y', 'z'], a: 1, fim: 'inf' })
  }
})
await test('controles chegam a IsControlJustPressed', async () => {
  await run({ do: 'controls', controls: [{ id: 38, value: 1 }], ms: 100 })
  equal((await run({ do: 'command', command: 'apertou' }, { do: 'lua', code: 'return LocalPlayer.state.apertou' })).result, true)
})
await test('floats chegam inteiros às natives de andar e de raio', async () => {
  await run({ do: 'lua', code: 'SetEntityCoords(PlayerPedId(), 10.0, 10.0, 30.0)' }, { do: 'go_to', x: 10, y: -10.5, z: 30 })
  const { y } = (await call('game_state')).coords
  if (Math.abs(y + 10.5) > 1.3) throw new Error(`parou em y = ${y}`)
})
await test('sem mapa, o chão é o de quem está em pé ali', async () => {
  const ground = (x, z, before = '') => lua(`${before} local found, z = GetGroundZFor_3dCoord(${x}, 12.5, ${z}, false) return { found, z }`)
  const put = (z) => lua(`SetEntityCoords(PlayerPedId(), 10.0, 10.0, ${z}) return GetEntityCoords(PlayerPedId()).z`)
  equal(await put('30.0'), 30)
  equal(await ground('11.5', '40.0'), [1, 29])
  equal(await ground('200.0', '33.25'), [1, 33.25])
  equal(await ground('5000.0', '33.25'), [false, 0])
  equal(await ground('5000.0', '120.0', 'RequestCollisionAtCoord(5000.0, 12.5, 20.5)'), [1, 20.5])
  // Com os pés no chão, ou na altura de quem está em pé nele: nenhum dos dois o tira do lugar.
  equal(await put('29.0'), 30)
  equal(await put('30.0'), 30)
  equal(await put('80.0'), 80)
  equal(await lua('SetEntityCoords(PlayerPedId(), 10.0, 10.0, 30.0) RequestModel(`a_m_y_business_01`) while not HasModelLoaded(`a_m_y_business_01`) do Wait(0) end local p = CreatePed(4, `a_m_y_business_01`, 12.0, 10.0, 29.0, 0.0, false, false) local z = GetEntityCoords(p).z DeleteEntity(p) return z'), 30)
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
  // É outra conta: nada do que identifica o player 1.
  const [one, two] = await lua('(function() local all = {} for _, id in ipairs(GetPlayers()) do all[#all + 1] = GetPlayerIdentifiers(id) end return all end)()', { side: 'server' })
  equal([two.length, two.filter((id) => one.includes(id))], [4, ['ip:127.0.0.1']])
})
await test('capturas em JPEG', async () => {
  for (const tool of ['game_screenshot', 'nui_screenshot']) equal((await call(tool)).mimeType, 'image/jpeg')
  // O que se diz da captura vai em texto, e nunca na tela.
  const { content } = (await rpc('tools/call', { name: 'game_screenshot', arguments: {} })).result
  if (!/^x -?[\d.]+, y .*heading \d+/.test(content[1].text)) throw new Error(JSON.stringify(content[1]))
})
const token = () => readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
const api = (path, body) =>
  fetch(`http://127.0.0.1:30925${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-fxpilot-token': token(), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
/** A página de um player pelo DevTools, como o Windows a entrega a quem usa a janela: mouse e teclado de verdade. */
async function open(player = 1) {
  const pages = await (await fetch('http://127.0.0.1:13982/json')).json()
  const socket = new WebSocket(pages.find(({ url }) => url === `https://cfx-nui-game/ui/root.html?player=${player}`).webSocketDebuggerUrl)
  await once(socket, 'open')
  const calls = new Map()
  let id = 0
  socket.addEventListener('message', ({ data }) => {
    const { id, result, error } = JSON.parse(data)
    calls.get(id)?.(error ? Promise.reject(new Error(error.message)) : result)
    calls.delete(id)
  })
  const call = (method, params = {}) => new Promise((resolve) => (calls.set(++id, resolve), socket.send(JSON.stringify({ id, method, params }))))
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(result.description)
    return result.value
  }
  const mouse = (type, [x, y], buttons = 0, more = {}) =>
    call('Input.dispatchMouseEvent', { type, x, y, buttons, ...(type === 'mouseMoved' && !buttons ? {} : { button: 'left', clickCount: 1 }), ...more })
  return {
    call,
    evaluate,
    mouse,
    close: () => socket.close(),
    world: () => evaluate("fetch('world.json').then((r) => r.json())"),
    async click(at) {
      await mouse('mouseMoved', at)
      await mouse('mousePressed', at, 1)
      await mouse('mouseReleased', at)
    },
    async drag(from, to) {
      await mouse('mouseMoved', from)
      await mouse('mousePressed', from, 1)
      for (let i = 1; i <= 8; i++) await mouse('mouseMoved', from.map((n, axis) => n + ((to[axis] - n) * i) / 8), 1)
      await mouse('mouseReleased', to)
    },
    async press(key, code, keyCode, types = ['keyDown', 'keyUp']) {
      const text = key === 'Enter' ? { text: '\r' } : key.length === 1 ? { text: key } : undefined
      for (const type of types) await call('Input.dispatchKeyEvent', { type: type === 'keyDown' && !text ? 'rawKeyDown' : type, key, code, windowsVirtualKeyCode: keyCode, ...(type === 'keyDown' ? text : {}) })
    },
  }
}
const focus = async () => !!(await lua('return IsNuiFocused()'))
/** Na tela dada, cada um dos `peds` à vista pisa no chão desenhado. */
const onFloor = async (view, peds = 2) => {
  const { floor, actors } = (await view.world()).scene
  const feet = actors.filter(({ type }) => type === 'ped').map(({ z, air }) => Math.abs(z - 1 - floor) < 0.03 && air === 0)
  equal(feet, Array(peds).fill(true))
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const locked = (page) => page.evaluate("document.pointerLockElement === document.querySelector('canvas')")
/** Ctrl+Alt o solta: preso, ele giraria a câmera nos cliques dos outros testes. */
const release = async (page) => {
  if (!(await locked(page))) return
  await page.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 2 })
  await page.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 3 })
  await page.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 2 })
  await page.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17 })
}
/** Prende o mouse com ele no meio da tela: vindo do canto, o primeiro movimento já giraria a câmera. */
const capture = async (page) => {
  if (await locked(page)) return
  await page.mouse('mouseMoved', [960, 540])
  await page.call('Runtime.evaluate', { expression: '__control(true)', userGesture: true })
  await pause(200)
  equal(await locked(page), true)
}
screens = true
await test('a tecla é do jogo até uma NUI ter o foco', async () => {
  page = await open()
  equal(await focus(), false)
  // F5 abre o painel pelo RegisterKeyMapping; numa página qualquer, ele a recarregaria.
  await page.press('F5', 'F5', 116)
  await run({ do: 'nui_wait', resource: 'painel', text: 'Sacar' })
  equal(await focus(), true)
  await page.press('F5', 'F5', 116)
  await run({ do: 'nui_wait', resource: 'painel', text: 'Sacar' })
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal(await focus(), false)
})
await test('numa janela pequena, clique, digitação, controle, lista, rolagem e arrastar chegam à NUI', async () => {
  await run({ do: 'command', command: 'controles' }, { do: 'nui_wait', resource: 'controles', selector: '#nome' })
  await page.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 675, deviceScaleFactor: 1, mobile: false })
  await pause(300)
  const ask = (code) => call('nui_eval', { resource: 'controles', code })
  /** Um ponto da NUI na janela, que a mostra menor. */
  const spot = async (selector, x = 0.5, y = 0.5) => {
    const [left, top] = await ask(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x + r.width * ${x}, r.y + r.height * ${y}] })()`)
    return [left * 0.625, top * 0.625]
  }
  equal(await ask('[innerWidth, innerHeight]'), [1920, 1080])
  await page.click(await spot('#nome'))
  await page.press('J', 'KeyJ', 74)
  await page.press('o', 'KeyO', 79)
  // O acento chega pronto do Windows.
  await page.call('Input.insertText', { text: 'ão' })
  equal(await ask('nome.value'), 'João')
  await page.drag(await spot('#altura', 0.02), await spot('#altura', 0.75))
  const height = Number(await ask('altura.value'))
  if (Math.abs(height - 75) > 3) throw new Error(`o controle foi a ${height}`)
  await page.click(await spot('#sexo'))
  await page.press('ArrowDown', 'ArrowDown', 40)
  await page.press('Enter', 'Enter', 13)
  equal(await ask('sexo.value'), 'Feminino')
  await page.mouse('mouseWheel', await spot('#lista'), 0, { deltaX: 0, deltaY: 200 })
  await pause(300)
  if ((await ask('lista.scrollTop')) < 100) throw new Error('a lista não rolou')
  await page.drag(await spot('.item'), await spot('#b'))
  equal(await ask("document.querySelector('.item').parentElement.id"), 'b')
  // O clique do agente também cai no lugar certo.
  await call('nui_click', { resource: 'controles', selector: '#nome' })
  equal(await ask('document.activeElement.id'), 'nome')
  // Também com uma tela no mundo (CreateDui), que vem antes das interfaces na página e não encolhe com elas.
  await ask('document.activeElement.blur()')
  await lua("_G.Antes = CreateDui('nui://controles/web/tela.html', 256, 128) Wait(300)")
  equal(await page.evaluate("document.querySelector('iframe').className"), 'dui')
  await call('nui_click', { resource: 'controles', selector: '#nome' })
  equal(await ask('document.activeElement.id'), 'nome')
  await lua('DestroyDui(_G.Antes)')
  // Um personagem que o script escondeu continua em cena, translúcido.
  const { scene } = await page.world()
  equal([scene.game, scene.actors[0].self, scene.actors[0].hidden], [false, true, true])
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal([await focus(), (await page.world()).scene.game], [false, true])
  await page.call('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
})
await test('a NUI que ninguém usou sai da memória e volta no primeiro uso, com a mensagem e o foco', async () => {
  const there = (name) => page.evaluate(`[...document.querySelectorAll('iframe')].some(({ name }) => name === '${name}')`)
  // Carregou como no jogo e ficou calada.
  for (let i = 0; (await there('guardada')) && i < 80; i++) await pause(250)
  equal([await there('guardada'), await there('avisa'), await there('painel')], [false, true, true])
  await run({ do: 'command', command: 'guardada' }, { do: 'nui_wait', resource: 'guardada', text: 'Aberta 7' })
  equal(await page.evaluate('document.activeElement.name'), 'guardada')
  await run({ do: 'command', command: 'guardada' })
  // Uma tool do agente também a traz.
  equal(await call('nui_eval', { resource: 'guardada', player: 2, code: 'document.title' }), 'guardada')
})
await test('sem ninguém olhando, as NUIs desenham a metade dos quadros e os scripts seguem', async () => {
  /** Quadros de uma NUI em meio segundo; o pedido cancelado não conta. */
  const frames = () =>
    call('nui_eval', {
      resource: 'painel',
      code: `new Promise((done) => {
        let count = 0
        let id
        const step = () => { count++; id = requestAnimationFrame(step); cancelAnimationFrame(requestAnimationFrame(() => (count += 1000))) }
        step()
        setTimeout(() => { cancelAnimationFrame(id); done(count) }, 500)
      })`,
    })
  const between = async (min, max) => {
    const count = await frames()
    if (count < min || count > max) throw new Error(`${count} quadros em meio segundo`)
  }
  await between(8, 17)
  await lua('Turns = 0 CreateThread(function() while Turns < 1000 do Turns = Turns + 1 Wait(0) end end)')
  await pause(300)
  if ((await lua('return Turns')) < 15) throw new Error('os scripts pararam')
  await api('/sim/screen?player=1')
  await between(20, 33)
  // De quem é a tela: dá a cor dele ao console do F8.
  equal(await page.evaluate('document.body.dataset.player'), '1')
})
await test('o limite de 30 ou 60 FPS é um teto, para a tela e para os scripts', async () => {
  // Quantos quadros por segundo a tela desenha em 2 s, e quantos os scripts dela têm por segundo de jogo: o relógio do jogo
  // corre enquanto o `lua` espera.
  const count = async () => {
    await lua('Ticks = 0 Counting = true CreateThread(function() Since = GetGameTimer() while Counting do Wait(0) Ticks = Ticks + 1 Until = GetGameTimer() end end)')
    const drawn = await page.evaluate(`new Promise((done) => {
      let n = 0
      let from
      const step = (now) => { from ??= now; if (now - from >= 2000) return done((n * 1000) / (now - from)); n++; requestAnimationFrame(step) }
      requestAnimationFrame(step)
    })`)
    return [drawn, await lua('Counting = false return Ticks * 1000 / (Until - Since)')]
  }
  const fits = async (fps, asked = fps) => {
    await api('/sim/view?player=1', { fps: asked })
    await pause(300)
    await api('/sim/screen?player=1')
    const [drawn, ticks] = await count()
    if (drawn > fps + 0.5 || drawn < fps * 0.8 || Math.abs(ticks - fps) > 1) throw new Error(`limite ${asked}: ${drawn.toFixed(1)} quadros e ${ticks.toFixed(1)} ticks por segundo`)
  }
  await fits(30)
  equal(Math.abs((await lua('Wait(0) return GetFrameTime()')) - 1 / 30) < 0.002, true)
  await fits(60)
  // Uma janela mais antiga ainda pede 200.
  await fits(60, 200)
})
await test('a janela pergunta pela tela e escolhe o que ver nela', async () => {
  const look = async () => (await api('/sim/screen?player=1')).json()
  const { x, view, window, playing } = await look()
  equal([typeof x, view, window, playing], ['number', { follow: true, free: false, interfaces: true }, null, false])
  await api('/sim/view?player=1', { city: true, interfaces: false })
  await pause(300)
  equal((await look()).view, { follow: false, free: false, interfaces: false })
  equal(await page.evaluate("getComputedStyle(document.querySelector('iframe')).opacity"), '0')
  // Quem esconde as interfaces não as esconde do agente.
  equal((await call('nui_screenshot')).mimeType, 'image/jpeg')
  await api('/sim/view?player=1', { follow: true, interfaces: true })
  await pause(300)
  equal((await look()).view, { follow: true, free: false, interfaces: true })
  // O FPS da barra do player: a página o mede quando a janela pede, e não desenha nada por cima do jogo.
  await api('/sim/view?player=1', { meter: true })
  for (let i = 0; i < 8; i++) await look().then(() => pause(250))
  const { fps } = await look()
  if (!(fps > 0 && fps <= 61)) throw new Error(`FPS: ${fps}`)
  equal(await page.evaluate("document.querySelectorAll('#corner, #control, #meter').length"), 0)
})
await test('com tudo parado, a tela só recebe o mundo de novo quando ele muda', async () => {
  let live = true
  const looking = (async () => { while (live) await api('/sim/screen?player=1').then(() => pause(150)) })()
  // Pedidos do mundo em 2 s: a cada quadro seriam uns 120.
  const asked = () => page.evaluate("new Promise((done) => { let n = 0; const seen = new PerformanceObserver((list) => { for (const { name } of list.getEntries()) n += name.includes('world.json') }); seen.observe({ type: 'resource' }); setTimeout(() => { seen.disconnect(); done(n) }, 2000) })")
  try {
    await pause(2500)
    const still = await asked()
    if (still > 6) throw new Error(`${still} pedidos com tudo parado`)
    const moving = asked()
    // Pela tecla, e não por um script do agente: enquanto ele espera, o emulador adianta o relógio, e a volta acabaria num instante.
    await page.press('w', 'KeyW', 87, ['keyDown'])
    await pause(1000)
    await page.press('w', 'KeyW', 87, ['keyUp'])
    if ((await moving) < 15) throw new Error(`${await moving} pedidos com o player andando`)
  } finally {
    live = false
    await looking
  }
})
await test('segurar W anda para onde a câmera olha, e soltar para', async () => {
  const place = async () => {
    const { x, y, scene } = await page.world()
    return { x, y, scene }
  }
  /** Quanto o player andou para a frente e para a direita da câmera. */
  const walk = async (key, code, keyCode) => {
    // Sem ninguém olhando, a página não diz de onde se vê o mundo.
    await api('/sim/screen?player=1')
    const start = await place()
    await page.press(key, code, keyCode, ['keyDown'])
    await pause(500)
    await page.press(key, code, keyCode, ['keyUp'])
    // Quem solta a tecla ainda desliza um instante.
    await pause(400)
    const stop = await place()
    await pause(200)
    equal((await place()).y, stop.y)
    const { m } = start.scene.camera
    const [dx, dy, flat] = [stop.x - start.x, stop.y - start.y, Math.hypot(m[1], m[4])]
    return [(dx * m[1] + dy * m[4]) / flat, dx * m[0] + dy * m[3]]
  }
  const [ahead, aside] = await walk('w', 'KeyW', 87)
  if (ahead < 1 || Math.abs(aside) > 0.1) throw new Error(`W andou ${ahead} m para a frente e ${aside} m para o lado`)
  // Com o mouse preso, mexê-lo gira a câmera sem botão nenhum, e a frente vai junto.
  const before = (await place()).scene.camera.m
  await capture(page)
  await page.mouse('mouseMoved', [960 + 875, 540])
  await pause(200)
  const after = (await place()).scene.camera.m
  const turned = (Math.acos(before[0] * after[0] + before[3] * after[3]) * 180) / Math.PI
  if (Math.abs(turned - 70) > 5) throw new Error(`a câmera girou ${turned}°`)
  const [, right] = await walk('d', 'KeyD', 68)
  if (right < 1) throw new Error(`D andou ${right} m para a direita`)
  // No mapa visto de cima, para cima é o norte.
  await api('/sim/view?player=1', { follow: false })
  await pause(300)
  const south = (await place()).y
  await walk('w', 'KeyW', 87)
  const north = (await place()).y
  if (north - south < 1) throw new Error(`no mapa, W andou ${north - south} m para o norte`)
  await api('/sim/view?player=1', { follow: true })
  await pause(300)
  await release(page)
})
await test('a câmera livre solta do player, voa e gira sem o jogo ver, e o ESC volta', async () => {
  const look = async () => (await (await api('/sim/screen?player=1')).json()).view
  const eye = () => page.evaluate("fetch('world.json?scale=2&free').then((r) => r.json()).then((world) => world.scene.camera)")
  const player = () => lua('local p, c = GetEntityCoords(PlayerPedId()), GetGameplayCamCoord() return { p.x, p.y, p.z, c.x, c.y, c.z }')
  const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
  /** Segura o W e diz quanto a câmera andou. */
  const fly = async () => {
    const start = await eye()
    await page.press('w', 'KeyW', 87, ['keyDown'])
    await pause(500)
    await page.press('w', 'KeyW', 87, ['keyUp'])
    await pause(500)
    return far(start, await eye())
  }
  const still = async (before) => (await player()).forEach((value, i) => {
    if (Math.abs(value - before[i]) > 0.01) throw new Error(`o player ou a câmera dele andou: ${before} e depois ${value}`)
  })
  // Sem ninguém olhando, a página não desenha.
  const looking = setInterval(() => api('/sim/screen?player=1'), 1000)
  try {
    await api('/sim/screen?player=1')
    await api('/sim/view?player=1', { free: true })
    await pause(300)
    equal(await look(), { follow: true, free: true, interfaces: true })
    const before = await player()
    const flown = await fly()
    if (flown < 1) throw new Error(`W levou a câmera ${flown} m`)
    await still(before)
    const from = (await eye()).m
    await page.drag([960, 540], [1160, 540])
    await pause(200)
    const to = (await eye()).m
    if (Math.abs(from[0] * to[0] + from[3] * to[3]) > 0.99) throw new Error('arrastar não girou a câmera')
    const there = await eye()
    equal((await call('nui_screenshot')).mimeType, 'image/jpeg')
    equal((await look()).free, true)
    if (far(there, await eye()) > 0.01) throw new Error('a captura mexeu na câmera livre')
    // Uma interface com o foco não toma o teclado de quem voa, e o agente ainda clica e digita nela.
    await run({ do: 'command', command: 'painel' }, { do: 'nui_wait', resource: 'painel', text: 'Sacar' })
    await call('nui_eval', { resource: 'painel', code: "window.vistos = { cliques: 0, teclas: [] }; document.querySelector('button').addEventListener('click', () => vistos.cliques++); addEventListener('keydown', (e) => vistos.teclas.push(e.key)); 1" })
    const open = await fly()
    if (open < 1) throw new Error(`com a interface aberta, W levou a câmera ${open} m`)
    // O Control da barra prende o mouse nela mesmo com a interface em foco, sem sair da câmera livre.
    const mouse = async () => (await (await api('/sim/screen?player=1')).json()).mouse
    await page.mouse('mouseMoved', [960, 540])
    await api('/sim/view?player=1', { control: true })
    await pause(300)
    equal([await locked(page), await mouse(), (await look()).free], [true, 'held', true])
    const held = (await eye()).m
    await page.mouse('mouseMoved', [1160, 540])
    await pause(200)
    const moved = (await eye()).m
    if (Math.abs(held[0] * moved[0] + held[3] * moved[3]) > 0.99) throw new Error('mexer o mouse preso não girou a câmera livre')
    await release(page)
    await pause(200)
    equal([await locked(page), await mouse(), (await look()).free], [false, 'free', true])
    await run({ do: 'nui_click', resource: 'painel', text: 'Sacar' }, { do: 'nui_key', key: 'x' })
    equal(await call('nui_eval', { resource: 'painel', code: 'vistos' }), { cliques: 1, teclas: ['x'] })
    // Passado o empréstimo, o teclado volta a ser da câmera.
    await pause(1200)
    const again = await fly()
    if (again < 1) throw new Error(`depois do clique, W levou a câmera ${again} m`)
    await still(before)
    await page.press('Escape', 'Escape', 27)
    await pause(300)
    equal([await look(), (await page.world()).paused], [{ follow: true, free: false, interfaces: true }, false])
    // De volta ao player, o ESC é da interface de novo.
    await page.press('Escape', 'Escape', 27)
    await pause(300)
    equal(await focus(), false)
  } finally {
    clearInterval(looking)
    await api('/sim/view?player=1', { follow: true })
  }
})
await test('o noclip some com o player, voa igual para a frente e para trás e deixa o chão parado', async () => {
  const where = (player = 1) => lua('local c = GetEntityCoords(PlayerPedId()) return { c.x, c.y, c.z, GetEntityHeading(PlayerPedId()) }', { player })
  const home = [await where(), await where(2)]
  const put = (x, y, z, heading) => `SetEntityCoordsNoOffset(PlayerPedId(), ${x}, ${y}, ${z}, false, false, false) SetEntityHeading(PlayerPedId(), ${heading})`
  await lua(`${put(500.0, 500.0, 30.0, 0.0)} Wait(100) SetGameplayCamRelativeHeading(0.0)`, { player: 2 })
  await lua(`${put(500.0, 505.0, 30.0, 0.0)} Wait(600) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch(0.0, 1.0) Wait(100)`)
  const second = await open(2)
  const seen = async () => (await second.world()).scene.actors.some(({ player }) => player === 1)
  equal(await seen(), true)
  // O loop do noclip do ecco, contando em quantos frames cada tecla andou.
  await lua(`
    noclip = { on = true, frames = {} }
    local ped, speed = PlayerPedId(), 0.2
    SetEntityCollision(ped, false, false)
    SetEntityVisible(ped, false, false)
    CreateThread(function()
      while noclip.on do
        local c = GetEntityCoords(ped)
        local heading = math.rad(GetGameplayCamRelativeHeading() + GetEntityHeading(ped))
        local pitch = math.rad(GetGameplayCamRelativePitch())
        local dx, dy, dz = -math.sin(heading) * math.cos(pitch), math.cos(heading) * math.cos(pitch), math.sin(pitch)
        local x, y, z = c.x, c.y, c.z
        local function held(control)
          if not IsControlPressed(1, control) then return false end
          noclip.frames[control] = (noclip.frames[control] or 0) + 1
          return true
        end
        if held(32) then
          x, y, z = x + speed * dx, y + speed * dy, z + speed * dz
          noclip.only = { not not IsControlPressed(0, 268), not not IsControlPressed(0, 269) }
        end
        if held(269) then x, y, z = x - speed * dx, y - speed * dy, z - speed * dz end
        if held(10) then z = z + speed end
        SetEntityCoordsNoOffset(ped, x, y, z, true, true, true)
        Wait(0)
      end
    end)
    Wait(100)`)
  const hold = async (key, code, keyCode, control) => {
    const from = await where()
    await page.press(key, code, keyCode, ['keyDown'])
    await pause(400)
    await page.press(key, code, keyCode, ['keyUp'])
    await pause(150)
    const to = await where()
    const frames = await lua(`return noclip.frames[${control}] or 0`)
    if (frames < 5) throw new Error(`${key}: só ${frames} frames`)
    return [0, 1, 2].map((n) => (to[n] - from[n]) / frames)
  }
  try {
    const { scene } = await page.world()
    equal([scene.game, scene.actors.some(({ self }) => self), await seen()], [true, false, false])
    const ahead = await hold('w', 'KeyW', 87, 32)
    const back = await hold('s', 'KeyS', 83, 269)
    for (const [name, [x, y, z], sign] of [['W', ahead, 1], ['S', back, -1]]) {
      if (Math.abs(y - sign * 0.2) > 0.01 || Math.abs(x) > 0.01 || Math.abs(z) > 0.01) throw new Error(`${name} andou ${[x, y, z]} por frame`)
    }
    equal(await lua('return noclip.only'), [true, false])
    const [start, [, , low]] = [(await page.world()).scene, await where()]
    await hold('PageUp', 'PageUp', 33, 10)
    const [end, [x, y, high]] = [(await page.world()).scene, await where()]
    if (high - low < 1) throw new Error(`subiu ${high - low} m`)
    equal([end.floor, end.game], [start.floor, true])
    // A câmera vai junto, sem parar no chão nem ficar para trás.
    const far = Math.hypot(end.camera.x - x, end.camera.y - y, end.camera.z - high)
    if (far > 6) throw new Error(`a câmera ficou a ${far} m`)
  } finally {
    await lua(`noclip.on = false Wait(50) ${put(...home[0])} SetEntityCollision(PlayerPedId(), true, true) SetEntityVisible(PlayerPedId(), true, false) SetGameplayCamRelativePitch(-9.0, 1.0)`)
    await lua(put(...home[1]), { player: 2 })
    second.close()
  }
  await pause(300)
  equal((await page.world()).scene.actors.some(({ self }) => self), true)
})
await test('ESC abre o mapa da cidade e volta, e os scripts mandam no menu de pausa', async () => {
  const paused = async () => [await lua('return IsPauseMenuActive() == true or IsPauseMenuActive() == 1'), (await page.world()).paused]
  const esc = async () => {
    await page.press('Escape', 'Escape', 27)
    await pause(200)
    return paused()
  }
  const look = async () => (await (await api('/sim/screen?player=1')).json()).view.follow
  equal(await paused(), [false, false])
  equal([await esc(), await look()], [[true, true], false])
  // Com o menu aberto o player não anda.
  const { x, y } = await page.world()
  await page.press('w', 'KeyW', 87, ['keyDown'])
  await pause(300)
  await page.press('w', 'KeyW', 87, ['keyUp'])
  const after = await page.world()
  equal([after.x, after.y], [x, y])
  // Um clique no mapa marca o destino, e outro nele o tira.
  await page.click([600, 300])
  await pause(200)
  const [there, wx, wy] = await lua('local at = GetBlipInfoIdCoord(GetFirstBlipInfoId(8)) return { IsWaypointActive(), at.x, at.y }')
  if (!there || wx >= x || wy <= y) throw new Error(`o destino foi para ${wx}, ${wy}, e o player está em ${x}, ${y}`)
  await page.click([600, 300])
  await pause(200)
  equal(await lua('return IsWaypointActive()'), false)
  equal([await esc(), await look()], [[false, false], true])
  // Um script que desabilita o controle, ou fecha o menu a cada frame, não o deixa abrir.
  for (const block of ['DisableControlAction(0, 200, true)', 'SetPauseMenuActive(false)']) {
    await lua(`Block = true CreateThread(function() while Block do ${block} Wait(0) end end)`)
    equal(await esc(), [false, false])
    await lua('Block = false')
  }
  await lua("ActivateFrontendMenu('FE_MENU_VERSION_MP_PAUSE', false, -1)")
  equal(await paused(), [true, true])
  await lua('SetFrontendActive(false)')
  equal(await paused(), [false, false])
  // O ESC do agente sem interface aberta não abre o menu.
  equal('note' in (await call('nui_key', { key: 'Escape' })), true)
  equal(await paused(), [false, false])
})
await test('a tecla à esquerda do 1 roda o que o servidor pôs na OEM_3', async () => {
  await lua("RegisterCommand('mochila', function() aberta = true end, false) RegisterKeyMapping('mochila', 'Mochila', 'keyboard', 'OEM_3')")
  await page.press("'", 'Backquote', 192)
  await pause(100)
  equal(await lua('return aberta'), true)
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
  const world = await page.world()
  const car = world.entities.find(({ type }) => type === 'vehicle')
  equal([car.model, car.heading, car.box], ['adder', 90, [-1.07, -2.21, -0.6, 1.07, 2.29, 0.63]])
  const [marker] = world.drawn.markers
  equal([world.drawn.markers.length, marker.type, marker.w, marker.color], [1, 1, 1.5, [247, 129, 53, 180]])
  const [label] = world.drawn.hud
  equal([label.text, label.parts, label.at.map(Math.round), world.drawn.help], ['Garagem', [['Garagem', [114, 204, 114]]], [world.x, world.y + 2, world.z].map(Math.round), 'Pressione [E]'])
  // Pela câmera do jogo o player fica no meio, um pouco abaixo dele.
  const [on, x, y] = await lua('SetGameplayCamRelativeHeading(0.0) local p = GetEntityCoords(PlayerPedId()) local on, x, y = GetScreenCoordFromWorldCoord(p.x, p.y, p.z) return { on, x, y }')
  equal([on, Math.round(x * 100), y > 0.5 && y < 0.7], [1, 50, true])
  equal(await lua("local a, b = GetModelDimensions(GetHashKey('adder')) return b.y > a.y"), true)
})
await test('sprites, markers com textura e textos chegam à tela como o script pediu', async () => {
  const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  const [size, width, loaded] = await lua(`
    local p = GetEntityCoords(PlayerPedId())
    local dict = CreateRuntimeTxd('Desenhos')
    CreateRuntimeTextureFromImage(dict, 'ponto', '${dot}')
    local led = CreateRuntimeTexture(dict, 'led', 8, 2)
    SetRuntimeTexturePixel(led, 7, 1, 10, 20, 30, 255) CommitRuntimeTexture(led)
    CreateRuntimeTextureFromImage(dict, 'sumida', 'nao/existe.png')
    RegisterNamedRendertarget('tv', false)
    CreateThread(function()
      for _ = 1, 600 do
        DrawMarker(3, p.x, p.y + 3.0, p.z, 0.0, 0.0, 0.0, 0.0, 90.0, 0.0, 0.5, 0.5, 0.5, 255, 255, 255, 255, true, true, 2, false, 'desenhos', 'PONTO', false)
        DrawSprite('desenhos', 'led', 0.5, 0.5, 0.2, 0.1, 45.0, 255, 255, 255, 200)
        DrawSprite('commonmenu', 'gradient_bgd', 0.5, 0.5, 0.2, 0.1, 0.0, 0, 0, 0, 200)
        SetTextRenderId(GetNamedRendertargetRenderId('tv'))
        DrawRect(0.5, 0.5, 1.0, 1.0, 255, 255, 255, 255)
        SetTextRenderId(GetDefaultScriptRendertargetRenderId())
        SetTextFont(4) SetTextScale(0.0, 0.35) SetTextOutline() SetTextRightJustify(true) SetTextWrap(0.0, 0.9)
        BeginTextCommandDisplayText('STRING') AddTextComponentSubstringPlayerName('vida ~r~50~s~ de 100') EndTextCommandDisplayText(0.0, 0.8)
        Wait(0)
      end
    end)
    Wait(200)
    SetTextFont(4) SetTextScale(0.0, 1.0)
    BeginTextCommandGetWidth('STRING') AddTextComponentSubstringPlayerName('0123456789')
    return { GetTextureResolution('desenhos', 'led'), EndTextCommandGetWidth(true), HasStreamedTextureDictLoaded('commonmenu') }`)
  equal([[size.x, size.y], Math.round(width * 1000), loaded], [[8, 2], 77, 1])
  const { hud, markers } = (await page.world()).drawn
  const marker = markers.find(({ type }) => type === 3)
  equal([marker.tilt, marker.bob, marker.face, marker.spin, marker.image !== undefined], [[0, 90], true, true, undefined, true])
  equal(hud.filter(({ at }) => !at).map(({ kind, x, turn, name, image }) => [kind, Math.round(x * 100), turn, name, image !== undefined]), [
    ['sprite', 40, 45, 'desenhos/led', true], ['sprite', 40, 0, 'commonmenu/gradient_bgd', false], ['text', 90, undefined, undefined, false],
  ])
  const text = hud.find(({ kind, at }) => kind === 'text' && !at)
  equal([text.text, text.parts, text.align, text.font, text.outline], ['vida 50 de 100', [['vida '], ['50', [224, 50, 50]], [' de 100']], 'right', 4, true])
  const led = hud.find(({ name }) => name === 'desenhos/led').image
  equal(await page.evaluate(`fetch('picture/${led}').then(async (r) => [r.headers.get('x-size'), [...new Uint8Array(await r.arrayBuffer())].slice(-4)])`), ['8x2', [10, 20, 30, 255]])
  equal(await page.evaluate(`fetch('picture/${marker.image}').then(async (r) => (await createImageBitmap(await r.blob())).width)`), 1)
  equal((await call('logs', { source: 'simulator', contains: 'nao/existe.png' })).lines.length, 1)
  // A de um .ytd da pasta stream vai como está no arquivo, e é a placa de vídeo da página que a lê.
  equal(await lua("local r = GetTextureResolution('Recorte', 'radarmasksm') return { r.x, r.y }"), [64, 32])
  const alphas = await page.evaluate(`(async () => {
    const { pictureOf, picturesSettled } = await import('./pictures.js')
    const id = 'recorte/radarmasksm.0'
    pictureOf(id, () => {})
    await picturesSettled()
    const image = pictureOf(id, () => {})
    const g = new OffscreenCanvas(64, 32).getContext('2d')
    g.drawImage(image, 0, 0)
    return [image.width, image.height, g.getImageData(5, 2, 1, 1).data[3], g.getImageData(5, 30, 1, 1).data[3]]
  })()`)
  equal(alphas, [64, 32, 255, 0])
  if (process.env.SIM_SHOTS) writeFileSync(join(process.env.SIM_SHOTS, 'desenhos.jpg'), Buffer.from((await call('game_screenshot')).data, 'base64'))
})
/** As cores da captura em alguns pontos dela, em frações da tela: verde, vermelho, azul ou o que houver do mundo. */
const colors = async (name, ...points) => {
  const { data } = await call('game_screenshot')
  if (process.env.SIM_SHOTS) writeFileSync(join(process.env.SIM_SHOTS, `${name}.jpg`), Buffer.from(data, 'base64'))
  return page.evaluate(`fetch('data:image/jpeg;base64,${data}').then(async (r) => {
    const image = await createImageBitmap(await r.blob())
    const g = new OffscreenCanvas(image.width, image.height).getContext('2d')
    g.drawImage(image, 0, 0)
    return ${JSON.stringify(points)}.map(([x, y]) => {
      const [r, green, b] = g.getImageData(Math.round(x * image.width), Math.round(y * image.height), 1, 1).data
      return green > 150 && r < 60 && b < 120 ? 'verde' : r > 150 && green < 60 && b < 60 ? 'vermelho' : b > 120 && r < 40 && green < 40 ? 'azul' : 'mundo'
    })
  })`)
}
await test('uma página de CreateDui aparece onde o script a desenha, atrás de quem está na frente, e recebe mensagens e cliques', async () => {
  // Longe do marker da garagem, que o fim da caminhada de antes às vezes deixa por perto.
  await lua('local c = GetEntityCoords(PlayerPedId()) SetEntityCoordsNoOffset(PlayerPedId(), c.x - 60.0, c.y, c.z, false, false, false) Wait(300)')
  const [size, handle] = await lua(`
    SetGameplayCamRelativeHeading(0.0)
    _G.Dito = {}
    RegisterNUICallback('tela', function(dados, cb) _G.Dito[#_G.Dito + 1] = dados cb('ok') end)
    local dui = CreateDui('nui://controles/web/tela.html', 256, 128)
    _G.Dui = dui
    CreateRuntimeTextureFromDuiHandle(CreateRuntimeTxd('Telas'), 'tela', GetDuiHandle(dui))
    local o, h = GetEntityCoords(PlayerPedId()), math.rad(GetEntityHeading(PlayerPedId()))
    local frente, direita = vector3(-math.sin(h), math.cos(h), 0.0), vector3(math.cos(h), math.sin(h), 0.0)
    local function canto(a, b) return o + frente * 2.0 + direita * a * 2.0 + vector3(0.0, 0.0, b) end
    _G.Parede = true
    CreateThread(function()
      while _G.Dui do
        if _G.Parede then
          local a, b, c, d = canto(-1.0, 1.0), canto(1.0, 1.0), canto(1.0, -1.0), canto(-1.0, -1.0)
          DrawSpritePoly(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, 255, 255, 255, 255, 'telas', 'tela', 0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0)
          DrawSpritePoly(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z, 255, 255, 255, 255, 'telas', 'tela', 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0, 1.0, 1.0)
        else
          DrawSprite('telas', 'tela', 0.8, 0.25, 0.2, 0.2, 0.0, 255, 255, 255, 255)
        end
        Wait(0)
      end
    end)
    Wait(300)
    return { GetTextureResolution('telas', 'tela'), GetDuiHandle(dui) }`)
  equal([size.x, size.y, handle !== ''], [256, 128, true])
  const at = (a, b) => lua(`
    local o, h = GetEntityCoords(PlayerPedId()), math.rad(GetEntityHeading(PlayerPedId()))
    local p = o + vector3(-math.sin(h), math.cos(h), 0.0) * 2.0 + vector3(math.cos(h), math.sin(h), 0.0) * ${a} + vector3(0.0, 0.0, ${b})
    local _, x, y = GetScreenCoordFromWorldCoord(p.x, p.y, p.z) return { x, y }`)
  const chest = await lua('local p = GetPedBoneCoords(PlayerPedId(), 24818, 0.0, 0.0, 0.0) local _, x, y = GetScreenCoordFromWorldCoord(p.x, p.y, p.z) return { x, y }')
  // Perto de cada canto, no meio de cada lado e no peito do player, que está na frente.
  equal(await colors('dui-parede', await at(-1.9, 0.9), await at(1.9, 0.9), await at(1.9, -0.9), await at(-1.9, -0.9), chest, await at(-2.3, 0.5)), ['verde', 'verde', 'verde', 'verde', 'mundo', 'mundo'])
  const told = async (code) => lua(`${code} local n = #_G.Dito + 1 for _ = 1, 100 do if _G.Dito[n] then break end Wait(20) end return _G.Dito[#_G.Dito] or false`)
  equal(await told("SendDuiMessage(_G.Dui, json.encode({ classe = 'vidro' }))"), { classe: 'vidro', lado: [256, 128] })
  equal(await told("SendDuiMouseMove(_G.Dui, 40, 90) SendDuiMouseDown(_G.Dui, 'left') SendDuiMouseUp(_G.Dui, 'left')"), { clique: [40, 90] })
  // Sem fundo, a página deixa ver o mundo atrás dela.
  await lua('_G.Parede = false Wait(700)')
  equal(await colors('dui-vidro', [0.8, 0.25], [0.8, 0.18], [0.6, 0.25]), ['vermelho', 'mundo', 'mundo'])
  equal(await lua("local antes = IsDuiAvailable(_G.Dui) DestroyDui(_G.Dui) local depois = IsDuiAvailable(_G.Dui) _G.Dui = nil Wait(200) return { antes, depois }"), [1, false])
  equal(await page.evaluate("document.querySelectorAll('iframe.dui').length"), 0)
})
await test('AddReplaceTexture troca a textura de um modelo por uma página ou por uma imagem, e o player na frente a cobre', async () => {
  const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  await lua(`
    SetGameplayCamRelativeHeading(0.0)
    RequestModel('maquina') while not HasModelLoaded('maquina') do Wait(0) end
    local o = GetOffsetFromEntityInWorldCoords(PlayerPedId(), 0.0, 3.0, -1.0)
    _G.Maquina = CreateObject(GetHashKey('maquina'), o.x, o.y, o.z, false, false, false)
    SetEntityHeading(_G.Maquina, GetEntityHeading(PlayerPedId()))
    _G.Dui = CreateDui('nui://controles/web/tela.html', 256, 128)
    CreateRuntimeTextureFromDuiHandle(CreateRuntimeTxd('maquina_tela'), 'tela', GetDuiHandle(_G.Dui))
    CreateRuntimeTextureFromImage(CreateRuntimeTxd('maquina_foto'), 'foto', '${dot}')
    Wait(500)`)
  // Os cantos da face virada para quem olha, o peito do player e um ponto fora dela.
  const points = await lua(`
    local out = {}
    for _, c in ipairs({ { -0.85, 1.8 }, { 0.85, 1.8 }, { 0.85, 0.4 }, { -0.85, 0.4 }, { -1.6, 1.0 } }) do
      local p = GetOffsetFromEntityInWorldCoords(_G.Maquina, c[1], -1.0, c[2])
      local _, x, y = GetScreenCoordFromWorldCoord(p.x, p.y, p.z) out[#out + 1] = { x, y }
    end
    local p = GetPedBoneCoords(PlayerPedId(), 24818, 0.0, 0.0, 0.0) local _, x, y = GetScreenCoordFromWorldCoord(p.x, p.y, p.z) out[#out + 1] = { x, y }
    return out`)
  equal(await colors('maquina-antes', ...points), ['azul', 'azul', 'azul', 'azul', 'mundo', 'mundo'])
  await lua("AddReplaceTexture('Maquina', 'pintura', 'maquina_tela', 'tela') Wait(500)")
  equal(await colors('maquina-dui', ...points), ['verde', 'verde', 'verde', 'verde', 'mundo', 'mundo'])
  await lua("AddReplaceTexture('maquina', 'PINTURA', 'maquina_foto', 'foto') Wait(300)")
  equal(await colors('maquina-foto', ...points), ['vermelho', 'vermelho', 'vermelho', 'vermelho', 'mundo', 'mundo'])
  await lua("RemoveReplaceTexture('maquina', 'pintura') Wait(300)")
  equal(await colors('maquina-depois', ...points), ['azul', 'azul', 'azul', 'azul', 'mundo', 'mundo'])
  // O arquivo salvo por cima vale para o objeto que já está em cena, sem sair do servidor.
  writeFileSync(join(dir, 'server/resources/[demo]/painel/stream/maquina.ydr'), boxYdr([-1, -1, 0], [1, 1, 2], 0xf800))
  await call('server_command', { command: 'refresh' })
  await lua('Wait(500)')
  equal(await colors('maquina-trocada', ...points), ['vermelho', 'vermelho', 'vermelho', 'vermelho', 'mundo', 'mundo'])
  await lua('DeleteEntity(_G.Maquina) DestroyDui(_G.Dui) _G.Dui = nil')
})
await test('as construções de um mapa aparecem com o modelo, escondem o que está atrás delas, e o arquivo salvo por cima vale na hora', async () => {
  const points = await lua(`
    SetEntityCoords(PlayerPedId(), 3000.0, 3000.0, 10.0) SetEntityHeading(PlayerPedId(), 0.0) SetGameplayCamRelativeHeading(0.0)
    RequestModel('caixa_vermelha') RequestModel('a_m_y_business_01') while not (HasModelLoaded('caixa_vermelha') and HasModelLoaded('a_m_y_business_01')) do Wait(0) end
    -- Uma caixa vermelha atrás da parede e outra na frente dela, e um ped atrás.
    _G.Coisas = {
      CreateObject(GetHashKey('caixa_vermelha'), 3002.0, 3009.0, 10.0, false, false, false),
      CreateObject(GetHashKey('caixa_vermelha'), 2998.0, 3003.0, 10.0, false, false, false),
      CreatePed(4, 'a_m_y_business_01', 3001.2, 3006.5, 10.0, 0.0, false, false),
    }
    _G.Marca = true
    CreateThread(function() while _G.Marca do
      DrawMarker(1, 3005.0, 3009.0, 10.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 3.0, 255, 0, 0, 255, false, false, 2, false, nil, nil, false)
      Wait(0)
    end end)
    Wait(500)
    local out = {}
    for _, p in ipairs({ { 3002.6, 3008.0, 11.0 }, { 2998.0, 3002.0, 11.0 }, { 3001.2, 3006.5, 11.2 }, { 3005.0, 3009.0, 11.5 }, { 3000.0, 3004.7, 13.0 }, { 3001.5, 3001.0, 10.0 } }) do
      local _, x, y = GetScreenCoordFromWorldCoord(p[1], p[2], p[3]) out[#out + 1] = { x, y }
    end
    return out`)
  equal(await colors('predio', ...points), ['azul', 'vermelho', 'azul', 'azul', 'azul', 'verde'])
  equal(await lua('return GetEntityCoords(PlayerPedId()).z'), 11)
  // Sem as texturas fica a forma, que esconde do mesmo jeito; os objetos dos scripts continuam com as deles.
  await page.evaluate(`__sim([{ type: 'view', textures: false }])`)
  equal(await colors('predio-sem-textura', ...points), ['mundo', 'vermelho', 'mundo', 'mundo', 'mundo', 'mundo'])
  await page.evaluate(`__sim([{ type: 'view', textures: true }])`)
  equal(await colors('predio-com-textura', ...points), ['azul', 'vermelho', 'azul', 'azul', 'azul', 'verde'])
  // A parede muda de lugar no arquivo: aparece o que estava atrás dela.
  writeFileSync(mapFile, mapa([3015, 3005, 10]))
  await call('server_command', { command: 'refresh' })
  await lua('Wait(500)')
  const [behind, front, ped, marker] = await colors('predio-sem-parede', ...points)
  equal([behind, front, ped, marker !== 'azul'], ['vermelho', 'vermelho', 'mundo', true])
  await lua('_G.Marca = false for _, e in ipairs(_G.Coisas) do DeleteEntity(e) end SetEntityCoords(PlayerPedId(), 10.0, 10.0, 30.0) Wait(300)')
})
await test('o que uma resource traz só entra no jogo com ela iniciada, e sai quando ela para, sem sair do servidor', async () => {
  const points = await lua(`
    SetEntityCoords(PlayerPedId(), 4000.0, 4000.0, 10.0) SetEntityHeading(PlayerPedId(), 0.0) SetGameplayCamRelativeHeading(0.0) FreezeEntityPosition(PlayerPedId(), true)
    RequestModel('caixote') while not HasModelLoaded('caixote') do Wait(0) end
    _G.Caixote = CreateObject(GetHashKey('caixote'), 3998.0, 4003.0, 10.0, false, false, false) FreezeEntityPosition(_G.Caixote, true)
    Wait(500)
    local out = {}
    for _, p in ipairs({ { 3998.0, 4002.0, 11.0 }, { 4001.5, 4004.7, 12.0 } }) do
      local _, x, y = GetScreenCoordFromWorldCoord(p[1], p[2], p[3]) out[#out + 1] = { x, y }
    end
    return out`)
  const known = () => lua(`return { IsModelInCdimage('caixote'), GetVehicleModelNumberOfSeats('carrinho'), GetVehicleClassFromName('carrinho'), not not IsWeaponValid('WEAPON_PACOTE'), GetWeaponClipSize('WEAPON_PACOTE') }`)
  const held = () => page.evaluate(`import('./props.js').then(({ holding }) => holding())`)
  const shirt = await lua(`
    RequestModel('mp_m_freemode_01') while not HasModelLoaded('mp_m_freemode_01') do Wait(0) end
    _G.Manequim = CreatePed(4, GetHashKey('mp_m_freemode_01'), 4004.0, 4002.0, 10.0, 0.0, false, false) FreezeEntityPosition(_G.Manequim, true)
    SetPedComponentVariation(_G.Manequim, 11, 15, 0, 0) Wait(300)
    local p = GetEntityCoords(_G.Manequim) local _, x, y = GetScreenCoordFromWorldCoord(p.x, p.y, p.z + 0.25) return { x, y }`)
  const worn = async () => (await page.world()).scene.actors.flatMap(({ worn = [] }) => worn.map(({ slot }) => slot))
  const out = async (name) => {
    equal(await worn(), [])
    equal((await colors(`${name}-camisa`, shirt))[0] !== 'vermelho', true)
    const [box, wall] = await colors(name, ...points)
    equal([box !== 'vermelho', wall !== 'azul'], [true, true])
    equal((await known()).slice(1), [0, 0, false, 0])
  }
  await out('pacote-parado')
  await call('server_command', { command: 'ensure pacote' })
  await lua('Wait(500)')
  equal(await colors('pacote-iniciado', ...points, shirt), ['vermelho', 'azul', 'vermelho'])
  equal(await worn(), [11])
  // A peça que ninguém veste mais sai da memória da tela, mesmo que caiba, e volta quando a vestem.
  const clothed = async () => (await held()).filter((model) => String(model).startsWith('wear/')).length
  equal(await clothed(), 1)
  await lua('SetPedComponentVariation(_G.Manequim, 11, 7, 0, 0)')
  for (let i = 0; i < 90 && (await clothed()) > 0; i++) await pause(500)
  equal(await clothed(), 0)
  await lua('SetPedComponentVariation(_G.Manequim, 11, 15, 0, 0) Wait(500)')
  equal(await colors('pacote-de-volta', shirt), ['vermelho'])
  equal((await known()).slice(1), [4, 7, true, 7])
  const loaded = await held()
  equal(['caixote', 'tapume'].map((name) => loaded.some((model) => model.startsWith(`${joaat(name)}-`))), [true, true])
  // O veículo tem a forma do mod, nasce na cor do carvariations.meta e pousa nas rodas.
  const spot = await lua(`
    RequestModel('carrinho') while not HasModelLoaded('carrinho') do Wait(0) end
    local c = GetEntityCoords(_G.Caixote)
    _G.Carrinho = CreateVehicle('carrinho', c.x, c.y - 0.5, 14.0, 90.0, false, false) FreezeEntityPosition(_G.Carrinho, true) SetEntityCoordsNoOffset(_G.Carrinho, c.x, c.y - 0.5, 11.0)
    Wait(300)
    local v = GetEntityCoords(_G.Carrinho) local _, x, y = GetScreenCoordFromWorldCoord(v.x, v.y, v.z + 0.4) return { x, y }`)
  const [car] = (await page.world()).scene.actors.filter(({ type }) => type === 'vehicle')
  equal([car.shape.startsWith(`${joaat('carrinho')}-`), Math.round(car.base * 100), car.coats[0]], [true, -90, [105, 0, 0]])
  await lua('SetVehicleCustomPrimaryColour(_G.Carrinho, 255, 0, 0) Wait(200)')
  equal(await colors('pacote-carro', spot), ['vermelho'])
  await lua('SetVehicleCustomPrimaryColour(_G.Carrinho, 0, 0, 255) Wait(200)')
  equal(await colors('pacote-carro-azul', spot), ['azul'])
  // O que sai de vista sai da memória um minuto depois, mesmo que caiba; o que está à vista fica, com a tela parada também.
  const minute = () => page.evaluate('(() => { const now = performance.now.bind(performance); performance.now = () => now() + 61000 })()')
  const kept = async () => {
    const models = await held()
    return ['caixote', 'tapume', 'carrinho'].map((name) => models.some((model) => model.startsWith(`${joaat(name)}-`)))
  }
  const settle = async (wanted) => {
    for (let i = 0; i < 60 && (await kept()).join() !== wanted.join(); i++) await pause(250)
    equal(await kept(), wanted)
  }
  const looking = setInterval(() => api('/sim/screen?player=1'), 1000)
  await api('/sim/screen?player=1')
  await pause(500)
  await lua('DeleteEntity(_G.Carrinho) Wait(500)')
  equal(await kept(), [true, true, true])
  await minute()
  await settle([true, true, false])
  // Sem ninguém olhando nada está à vista, e a próxima captura traz tudo de volta.
  clearInterval(looking)
  await pause(9000)
  await minute()
  await settle([false, false, false])
  equal(await colors('pacote-de-volta-a-tela', ...points), ['vermelho', 'azul'])
  await call('server_command', { command: 'stop pacote' })
  await lua('Wait(500)')
  await out('pacote-parado-de-novo')
  await new Promise((done) => setTimeout(done, 3000))
  const left = await held()
  equal(['caixote', 'tapume', 'carrinho'].map((name) => left.some((model) => model.startsWith(`${joaat(name)}-`) && !model.endsWith('-0'))), [false, false, false])
  // Um script também liga e desliga resources.
  await run({ do: 'lua', side: 'server', code: "StartResource('pacote') Wait(500)" })
  equal((await known()).slice(1), [4, 7, true, 7])
  await run({ do: 'lua', side: 'server', code: "StopResource('pacote') Wait(500)" })
  await out('pacote-parado-por-script')
  await lua('DeleteEntity(_G.Manequim)')
  await lua('DeleteEntity(_G.Caixote) FreezeEntityPosition(PlayerPedId(), false) SetEntityCoords(PlayerPedId(), 10.0, 10.0, 30.0) Wait(300)')
})
await test('as peças de um objeto sem modelo que se encostam viram uma caixa só', async () => {
  const box = (x, z, half, model) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], corners: [[x - half, -half, z], [x + half, half, z + 1]], low: [x - half, -half, z], high: [x + half, half, z + 1], reach: half * 2, model })
  const groups = (boxes) => page.evaluate(`import('./scene.js').then(({ grouped }) => grouped(${JSON.stringify(boxes)}).map(({ models }) => models))`)
  // A lâmpada em cima do rotor, ele em cima da base, e outra base longe deles.
  equal(await groups([box(0, 2, 0.1, 'lampada'), box(0, 0, 0.5, 'base'), box(9, 0, 0.5, 'outra'), box(0, 1, 0.3, 'rotor')]), [['base', 'rotor', 'lampada'], ['outra']])
  // A peça do meio, a menor, liga as duas de fora.
  equal(await groups([box(-1, 0, 0.6, 'a'), box(1, 0, 0.6, 'b'), box(0, 0, 0.5, 'meio')]), [['a', 'meio', 'b']])
  // Um mapa inteiro não junta o que está dentro dele.
  equal(await groups([box(0, 0, 40, 'mapa'), box(0, 0, 0.5, 'base')]), [['mapa'], ['base']])
})
await test('a câmera de um script mostra o personagem, e a bone enquadra a cabeça', async () => {
  equal((await page.world()).scene.game, true)
  const [x, y] = await lua(`
    local ped = PlayerPedId()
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
  const { scene } = await page.world()
  equal([scene.game, scene.actors[0].type, scene.actors[0].self], [false, 'ped', true])
  await lua('RenderScriptCams(false, false, 0, true, true) DestroyCam(cam, true) Wait(100)')
  equal((await page.world()).scene.game, true)
})
await test('natives que guardam estado o devolvem, e o que não faz nada fica nas notas', async () => {
  equal(
    await lua(`
      DecorRegister('fx_nivel', 3)
      SetPlayerWantedLevel(PlayerId(), 3, false) SetPlayerWantedLevelNow(PlayerId(), false)
      return { DecorSetInt(PlayerPedId(), 'fx_nivel', 7), DecorGetInt(PlayerPedId(), 'fx_nivel'), GetPlayerWantedLevel(PlayerId()) }`),
    [1, 7, 3],
  )
  await lua('SetPlayerWantedLevel(PlayerId(), 0, false) SetPlayerWantedLevelNow(PlayerId(), false) SetVisualSettingFloat("a", 1.0) ClearAreaOfPeds(10.5, 20.5, 30.5, 5.0, 0)')
  const { lines } = await call('logs', { source: 'simulator', contains: 'SetVisualSettingFloat' })
  equal([lines.length, BANNED.test(lines[0]), lines[0].includes('is not implemented'), lines[0].includes('returns zero values')], [1, false, true, true])
  equal((await call('logs', { source: 'client', contains: 'SetVisualSettingFloat' })).lines, [])
  equal((await call('logs', { source: 'simulator', contains: 'ClearAreaOfPeds' })).lines, [])
})
await test('a garagem sabe que carro é cada um, e onde fica cada parte dele', async () => {
  const [a, b, ...rest] = await lua(`
    local model = GetHashKey('kuruma')
    local a, b = GetModelDimensions(model)
    return { a, b, IsModelAVehicle(model), IsThisModelACar(model), IsThisModelABike(GetHashKey('bati')), GetLabelText(GetDisplayNameFromVehicleModel(model)), GetVehicleClassFromName(model), GetVehicleModelNumberOfSeats(model), IsModelAVehicle('nao_existe') }`)
  equal([b.y - a.y > 4 && b.y - a.y < 6, ...rest], [true, 1, 1, 1, 'Kuruma', 6, 4, false])
  const [engine, none, forward, back] = await lua(`
    local p = GetEntityCoords(PlayerPedId())
    RequestModel('kuruma') while not HasModelLoaded('kuruma') do Wait(0) end
    kuruma = CreateVehicle('kuruma', p.x, p.y + 8.0, p.z, 0.0, true, false)
    local at = function(part) return (GetWorldPositionOfEntityBone(kuruma, GetEntityBoneIndexByName(kuruma, part)) - GetEntityCoords(kuruma)).y end
    return { GetEntityBoneIndexByName(kuruma, 'engine') >= 0, GetEntityBoneIndexByName(kuruma, 'nada'), at('engine') > 1.0, at('boot') < -1.0 }`)
  equal([engine, none, forward, back], [true, -1, true, true])
})
await test('quem vai numa moto aparece nela', async () => {
  await lua(`
    local p = GetEntityCoords(PlayerPedId())
    RequestModel('bati') while not HasModelLoaded('bati') do Wait(0) end
    bati = CreateVehicle('bati', p.x + 4.0, p.y, p.z, 0.0, true, false)
    SetPedIntoVehicle(PlayerPedId(), bati, -1) Wait(500)`)
  const bikes = (await page.world()).scene.actors.filter(({ bike }) => bike)
  equal([bikes.length, bikes[0]?.riders.map(({ self }) => self)], [1, [true]])
  await lua('TaskLeaveVehicle(PlayerPedId(), bati, 16) Wait(1500) DeleteEntity(bati)')
})
await test('o F entra e sai do carro, menos quando um script o desabilita ou tranca o carro', async () => {
  const seat = () => lua('return { GetVehiclePedIsIn(PlayerPedId(), false) == sultan, GetPedInVehicleSeat(sultan, -1) == PlayerPedId(), GetIsVehicleEngineRunning(sultan) == 1 or GetIsVehicleEngineRunning(sultan) == true }')
  const F = async (ms = 2500) => {
    await page.press('f', 'KeyF', 70, ['keyDown'])
    await pause(100)
    await page.press('f', 'KeyF', 70, ['keyUp'])
    await pause(ms)
  }
  await lua(`
    antes = GetEntityCoords(PlayerPedId()) SetEntityCoords(PlayerPedId(), 150.0, 150.0, 30.0)
    RequestModel('sultan') while not HasModelLoaded('sultan') do Wait(0) end
    sultan = CreateVehicle('sultan', 154.0, 150.0, 30.0, 0.0, true, false) Wait(200)`)
  // Trancado, ele vai até a porta e fica do lado de fora.
  await lua('SetVehicleDoorsLocked(sultan, 2)')
  await F()
  equal(await seat(), [false, false, false])
  await lua(`SetVehicleDoorsLocked(sultan, 1) SetEntityCoords(PlayerPedId(), 150.0, 150.0, 30.0)
    preso = true CreateThread(function() while preso do DisableControlAction(0, 23, true) Wait(0) end end) Wait(100)`)
  await F()
  equal(await seat(), [false, false, false])
  await lua('preso = false Wait(200)')
  await F()
  equal(await seat(), [true, true, true])
  // Desabilitar o 75 é o que o cinto dos servidores faz.
  await lua('preso = true CreateThread(function() while preso do DisableControlAction(0, 75, true) Wait(0) end end) Wait(100)')
  await F(1000)
  equal(await seat(), [true, true, true])
  await lua('preso = false Wait(200)')
  await F(1000)
  equal(await seat(), [false, false, false])
  const side = await lua('local o = GetOffsetFromEntityGivenWorldCoords(sultan, GetEntityCoords(PlayerPedId())) return { o.x, o.z }')
  if (side[0] > -0.9 || side[0] < -2.5) throw new Error(`saiu a ${side[0]} m do meio do carro`)
  // O carro que um script cria na altura do player e o põe ao volante: quem desce volta ao chão de antes.
  await lua(`SetEntityCoords(PlayerPedId(), 170.0, 150.0, 30.0) Wait(100) altura = GetEntityCoords(PlayerPedId()).z
    local car = CreateVehicle('sultan', 170.0, 150.0, altura, 0.0, true, false) SetPedIntoVehicle(PlayerPedId(), car, -1) Wait(300)`)
  await F(1000)
  equal(await lua('local car = GetVehiclePedIsIn(PlayerPedId(), true) DeleteEntity(car) return { IsPedInAnyVehicle(PlayerPedId(), false), math.abs(GetEntityCoords(PlayerPedId()).z - altura) < 0.01 }'), [false, true])
  // Longe de qualquer veículo, o F não faz nada.
  await lua('SetEntityCoords(PlayerPedId(), 190.0, 150.0, 30.0) Wait(100)')
  await F(500)
  equal(await seat(), [false, false, false])
})
await test('ao volante: buzina, farol e freio de mão; a pé: pulo e agachar', async () => {
  const hold = async (key, code, keyCode, during) => {
    await page.press(key, code, keyCode, ['keyDown'])
    await pause(150)
    const result = await lua(during)
    await page.press(key, code, keyCode, ['keyUp'])
    await pause(150)
    return result
  }
  await lua('SetPedIntoVehicle(PlayerPedId(), sultan, -1) Wait(300)')
  equal(await hold('e', 'KeyE', 69, 'return { IsHornActive(sultan) and true, IsControlPressed(0, 86) and true }'), [true, true])
  equal(await lua('return IsHornActive(sultan) and true'), false)
  await page.press('h', 'KeyH', 72)
  await pause(200)
  equal(await lua('local _, on, high = GetVehicleLightsState(sultan) return { on, high }'), [1, 0])
  const drove = async (brake) => {
    if (brake) await page.press(' ', 'Space', 32, ['keyDown'])
    await page.press('w', 'KeyW', 87, ['keyDown'])
    await pause(700)
    const speed = await lua('return GetEntitySpeed(sultan)')
    await page.press('w', 'KeyW', 87, ['keyUp'])
    await page.press(' ', 'Space', 32, ['keyUp'])
    await lua('SetVehicleForwardSpeed(sultan, 0.0) Wait(300)')
    return speed
  }
  const [free, braked] = [await drove(false), await drove(true)]
  if (free < 1 || braked > 0.5) throw new Error(`andou a ${free} m/s solto e a ${braked} com o freio de mão`)
  await lua('TaskLeaveVehicle(PlayerPedId(), sultan, 16) Wait(1000) SetEntityCoords(PlayerPedId(), 190.0, 150.0, 30.0) Wait(200)')
  const up = await hold(' ', 'Space', 32, 'return { IsPedJumping(PlayerPedId()) and true, GetEntityCoords(PlayerPedId()).z > 30.3 }')
  equal(up, [true, true])
  await pause(1200)
  equal(await lua('return { IsPedJumping(PlayerPedId()) and true, GetEntityCoords(PlayerPedId()).z }'), [false, 30])
  // Na tela é ele que sobe: o chão fica onde estava, e a câmera não o acompanha por inteiro.
  const watching = page.evaluate(`(async () => {
    const seen = []
    for (const end = performance.now() + 1700; performance.now() < end; await new Promise((done) => setTimeout(done, 30))) {
      const { floor, camera, actors } = (await fetch('world.json').then((r) => r.json())).scene
      const { air, landing } = actors.find(({ self }) => self)
      seen.push({ floor, camera: camera.z, air, landing })
    }
    return seen
  })()`)
  await pause(150)
  await page.press(' ', 'Space', 32)
  const seen = await watching
  const top = seen.reduce((best, each) => (each.air > best.air ? each : best))
  equal([seen.every(({ floor }) => floor === 29), top.air > 0.6, top.camera - seen[0].camera < top.air / 2, seen.some(({ landing }) => landing > 0), seen.at(-1).air], [true, true, true, true, 0])
  const low = async () => (await page.world()).scene.actors.find(({ self }) => self).low
  await page.press('Control', 'ControlLeft', 17)
  await pause(200)
  equal([await low(), await lua('return GetPedStealthMovement(PlayerPedId()) and true')], [true, true])
  await page.press('Control', 'ControlLeft', 17)
  await pause(200)
  equal(await low(), false)
  await lua('DeleteEntity(sultan) SetEntityCoords(PlayerPedId(), antes.x, antes.y, antes.z) Wait(300)')
})
await test('o minimapa: aparece no canto, e os scripts o escondem, movem, afastam, giram e recortam', async () => {
  const radar = async () => (await pause(120), (await page.world()).radar)
  const first = await radar()
  const [hidden, rendering] = await lua('return { IsRadarHidden(), IsMinimapRendering() }')
  equal([hidden, rendering, first.tilted, first.centered, first.north], [false, 1, false, false, 1])
  // O lugar medido numa captura do FiveM, com a margem da zona segura.
  const places = ({ x, y, w, h }) => [x, x + w, y, y + h].map((value) => Math.round(value * 100) / 100)
  equal([places(first.at), Math.round((await lua('return GetSafeZoneSize()')) * 100)], [[0.02, 0.16, 0.81, 0.97], 97])
  equal(await lua('local w, h = GetActiveScreenResolution() return { w, h }'), [1920, 1080])
  /** A cor média de uma faixa do canto, de 0 a 1 na altura do minimapa, com ele e sem ele. */
  const color = async (top) =>
    page.evaluate(`(async () => {
      const image = await createImageBitmap(await (await fetch('data:image/jpeg;base64,${(await call('game_screenshot')).data}')).blob())
      const [width, height] = [Math.round(image.width * 0.13), 4]
      const g = new OffscreenCanvas(width, height).getContext('2d')
      g.drawImage(image, -Math.round(image.width * 0.02), -Math.round(image.height * (0.81 + 0.15 * ${top})))
      const { data } = g.getImageData(0, 0, width, height)
      return [0, 1, 2].map((channel) => data.filter((_, i) => i % 4 === channel).reduce((sum, value) => sum + value / width / height, 0))
    })()`)
  const far = (a, b) => Math.hypot(...a.map((value, i) => value - b[i])) > 20
  const shown = [await color(0.2), await color(0.8)]
  await lua('DisplayRadar(false)')
  equal([await radar(), await lua('return { IsRadarHidden(), IsMinimapRendering() }')], [undefined, [1, false]])
  const bare = [await color(0.2), await color(0.8)]
  equal(shown.map((value, i) => far(value, bare[i])), [true, true])
  // O recorte do servidor, que só deixa ver a metade de cima.
  await lua("DisplayRadar(true) AddReplaceTexture('platform:/textures/graphics', 'radarmasksm', 'recorte', 'radarmasksm')")
  equal((await radar()).mask, 'radarmasksm-64x32')
  await color(0.2)
  await pause(300)
  equal([far(await color(0.2), bare[0]), far(await color(0.8), bare[1])], [true, false])
  await lua("RemoveReplaceTexture('platform:/textures/graphics', 'radarmasksm')")

  await lua('Block = true CreateThread(function() while Block do HideHudAndRadarThisFrame() Wait(0) end end)')
  equal(await radar(), undefined)
  await lua("Block = false SetMinimapComponentPosition('minimap', 'R', 'T', -0.01, 0.02, 0.15, 0.2) SetRadarZoom(1000) SetBlipAlpha(GetNorthRadarBlip(), 0) LockMinimapAngle(90)")
  const moved = await radar()
  equal([moved.at.x > 0.8, moved.at.y < 0.06, moved.width > first.width, moved.north, moved.heading], [true, true, true, 0, 90])
  await lua("SetBigmapActive(true, false)")
  const big = await radar()
  equal([big.at.w > 0.3, big.width > moved.width, await lua('return IsBigmapActive()')], [true, true, 1])
  await lua("SetBigmapActive(false, false) UnlockMinimapAngle() SetRadarZoom(0) SetBlipAlpha(GetNorthRadarBlip(), 255) SetMinimapComponentPosition('minimap', 'L', 'B', -0.0045, 0.002, 0.15, 0.188888)")

  // Os blips: o de curto alcance some de longe, e o que o script só quer no mapa não entra.
  const marks = async () => (await radar()).blips.filter(({ sprite }) => sprite === 361).map(({ short }) => short)
  await lua(`local at = GetEntityCoords(PlayerPedId())
    Marks = {}
    for i, far in ipairs({ 20.0, 3000.0, 3000.0, 20.0 }) do
      Marks[i] = AddBlipForCoord(at.x + far, at.y, at.z) SetBlipSprite(Marks[i], 361) SetBlipAsShortRange(Marks[i], i ~= 3)
    end
    SetBlipDisplay(Marks[4], 3)`)
  equal([await marks(), await lua('return { IsBlipOnMinimap(Marks[1]), IsBlipOnMinimap(Marks[2]) }')], [[true, false], [1, false]])
  await lua('for _, blip in ipairs(Marks) do RemoveBlip(blip) end')
  // Dirigindo, ele deita. E cada player tem o seu.
  const second = await open(2)
  await lua('DisplayRadar(false)', { player: 2 })
  await pause(120)
  equal([(await second.world()).radar, (await radar()) !== undefined], [undefined, true])
  second.close()
  await lua('DisplayRadar(true)', { player: 2 })
})
await test('o servidor lê o que o client fez no veículo, e o blip dele aparece no client', async () => {
  const net = await lua("SetVehicleBodyHealth(kuruma, 640.0) SetVehicleDoorOpen(kuruma, 0, false, false) SetVehicleColours(kuruma, 12, 27) Wait(300) return VehToNet(kuruma)")
  const seen = await lua(
    `
      local car = NetworkGetEntityFromNetworkId(${net})
      local p = GetEntityCoords(car)
      blip = AddBlipForCoord(100.0, 200.0, 30.0) SetBlipSprite(blip, 357)
      return { GetVehicleBodyHealth(car), GetVehicleDoorStatus(car, 0), GetVehicleDoorStatus(car, 1), { GetVehicleColours(car) }, GetEntitiesInRadius(p.x, p.y, p.z, 1.0, 2, true, { GetHashKey('kuruma') })[1] == car, IsPedAPlayer(GetPlayerPed(GetPlayers()[1])) }`,
    { side: 'server' },
  )
  equal(seen, [640, 7, 0, [12, 27], true, 1])
  equal(await lua('return DoesBlipExist(GetFirstBlipInfoId(357))'), 1)
  await lua('RemoveBlip(blip) DeleteEntity(NetworkGetEntityFromNetworkId(' + net + '))', { side: 'server' })
  equal(await lua('return DoesBlipExist(GetFirstBlipInfoId(357))'), false)
})
await test('queda, munição, partículas e cenas começam e acabam', async () => {
  equal(
    await lua(`
      local ped = PlayerPedId()
      SetPedToRagdoll(ped, 500, 500, 0, false, false, false)
      GiveWeaponToPed(ped, 'WEAPON_PISTOL', 50, false, true)
      local _, clip = GetAmmoInClip(ped, 'WEAPON_PISTOL')
      local fx = StartParticleFxLoopedAtCoord('x', 1.0, 2.0, 3.0, 0.0, 0.0, 0.0, 1.0, false, false, false, false)
      local scene = NetworkCreateSynchronisedScene(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 2, false, false, 1.0, 0.0, 1.0)
      NetworkAddPedToSynchronisedScene(ped, scene, 'dict', 'clip', 1.0, 1.0, 1, 0, 1.0, 0)
      NetworkStartSynchronisedScene(scene)
      local during = { IsPedRagdoll(ped), DoesParticleFxLoopedExist(fx), IsEntityPlayingAnim(ped, 'dict', 'clip', 3), clip }
      StopParticleFxLooped(fx, false) RemoveAllPedWeapons(ped, true) Wait(1100)
      return { during, { IsPedRagdoll(ped), DoesParticleFxLoopedExist(fx), IsSynchronizedSceneRunning(NetworkGetLocalSceneFromNetworkId(scene)) } }`),
    [[1, 1, 1, 12], [false, false, false]],
  )
})
/** O ped num canto sem mapa, onde `body` roda; no fim, ele volta para onde e como estava. */
const aside = (body) =>
  lua(`
    local ped = PlayerPedId()
    local antes, virado = GetEntityCoords(ped), GetEntityHeading(ped)
    SetEntityCoords(ped, 600.0, 600.0, 30.0) SetEntityHeading(ped, 0.0) Wait(200)
    local p = GetEntityCoords(ped)
    local function model(name) RequestModel(name) while not HasModelLoaded(name) do Wait(0) end return name end
    local function far(entity, at) return #(GetEntityCoords(entity) - at) end
    local result = (function() ${body} end)()
    SetEntityCoords(ped, antes.x, antes.y, antes.z) SetEntityHeading(ped, virado) Wait(300)
    return result`)
await test('um script empurra o ped e o carro dele: velocidade e forças', async () => {
  equal(
    await aside(`
      SetEntityVelocity(ped, 4.0, 0.0, 6.0) Wait(200)
      local v = GetEntityVelocity(ped)
      local up = { IsEntityInAir(ped) and true, IsPedJumping(ped) and true, v.x, v.z > 0, GetEntityCoords(ped).z > p.z + 0.5 }
      Wait(2000)
      local down = GetEntityCoords(ped) Wait(300)
      local landed = { IsEntityInAir(ped) and true, math.abs(down.z - p.z) < 0.01, down.x - p.x > 3.0, far(ped, down) < 0.01 }
      SetEntityVelocity(ped, 10.0, 0.0, 0.0) Wait(300)
      local slid = far(ped, down)
      ApplyForceToEntity(ped, 1, 0.0, 0.0, 5.0, 0.0, 0.0, 0.0, 0, false, false, true, false, true) Wait(200)
      local forced = { IsEntityInAir(ped) and true, IsPedJumping(ped) and true }
      Wait(1500)
      local at = GetEntityCoords(ped)
      ApplyForceToEntityCenterOfMass(ped, 1, 0.0, 3.0, 4.0, false, true, true, false) Wait(1500)
      local ahead = GetEntityCoords(ped).y - at.y > 1.0
      local car = CreateVehicle(model('sultan'), 606.0, 600.0, p.z, 0.0, false, false)
      ApplyForceToEntity(car, 1, 0.0, 5.0, 0.0, 0.0, 0.0, 0.0, 0, false, false, true, false, true) Wait(100)
      local empty = GetEntitySpeed(car)
      SetPedIntoVehicle(ped, car, -1) Wait(100)
      ApplyForceToEntityCenterOfMass(car, 1, 0.0, 5.0, 0.0, false, true, true, false) Wait(100)
      local driven = GetEntitySpeed(car)
      local moved = far(car, vector3(606.0, 600.0, p.z)) > 0.5
      DeleteEntity(car)
      return { up, landed, slid > 0.0 and slid <= 1.01, forced, ahead, empty > 4.0 and empty <= 5.0, driven > empty + 3.0 and moved }`),
    [[true, false, 4, true, true], [false, true, true, true], true, [true, false], true, true, true],
  )
})
await test('cada veículo anda com a própria física: arranca, freia, vira, bate e empurra', async () => {
  const drive = `
    local function drive(name, x, controls, ms, setup)
      local car = CreateVehicle(model(name), x, 640.0, p.z, 0.0, false, false)
      SetPedIntoVehicle(ped, car, -1) Wait(300)
      if setup then setup(car) end
      local till = GetGameTimer() + ms
      while GetGameTimer() < till do for control, value in pairs(controls) do SetControlNormal(0, control, value) end Wait(0) end
      return car
    end
    local function gone(car) DeleteEntity(car) Wait(50) end`
  const result = await aside(`${drive}
      local adder = drive('adder', 600.0, { [71] = 1.0 }, 4000)
      local quick, gear, rpm = GetEntitySpeed(adder), GetVehicleCurrentGear(adder), GetVehicleCurrentRpm(adder)
      gone(adder)
      local truck = drive('rubble', 600.0, { [71] = 1.0 }, 4000)
      local slow = GetEntitySpeed(truck) gone(truck)
      local tuned = drive('rubble', 600.0, { [71] = 1.0 }, 4000, function(car) SetVehicleHandlingFloat(car, 'CHandlingData', 'fInitialDriveForce', 0.5) end)
      local read = GetVehicleHandlingFloat(tuned, 'CHandlingData', 'fInitialDriveForce')
      local strong = GetEntitySpeed(tuned) gone(tuned)
      local turning = drive('sultan', 600.0, { [71] = 0.8, [59] = 1.0 }, 1500)
      local spin, heading = GetEntityRotationVelocity(turning).z, GetEntityHeading(turning) gone(turning)
      local parked = CreateVehicle(model('blista'), 600.0, 665.0, p.z, 0.0, false, false) Wait(300)
      local was = GetEntityCoords(parked)
      local rammer = drive('sultan', 600.0, { [71] = 1.0 }, 3500)
      local pushed, body = far(parked, was), GetVehicleBodyHealth(rammer)
      gone(rammer) gone(parked)
      return { quick, gear, rpm, slow, strong, read, spin, heading, pushed, body }`)
  const [quick, gear, rpm, slow, strong, read, spin, heading, pushed, body] = result
  const fine = [quick > 24, gear >= 2, rpm > 0.2, slow < 14, strong > slow * 1.5, Math.abs(read - 0.5) < 1e-6, spin < -0.3, heading > 180 && heading < 350, pushed > 2, body < 1000]
  if (process.env.SIM_SHOTS) {
    await lua('_G.antes2 = GetEntityCoords(PlayerPedId()) SetEntityCoords(PlayerPedId(), 600.0, 600.0, 30.0) Wait(200)')
    for (const [name, car, pedals, side] of [['curva', 'baller', '{ [71] = 1.0, [59] = 1.0 }', 0], ['freada', 'baller', '{ [72] = 1.0 }', 90], ['moto', 'bati', '{ [71] = 1.0, [59] = 1.0 }', 0]]) {
      await lua(`local ped, p = PlayerPedId(), GetEntityCoords(PlayerPedId()) local function model(n) RequestModel(n) while not HasModelLoaded(n) do Wait(0) end return n end
        _G.shot = CreateVehicle(model('${car}'), 600.0, 640.0, 30.5, 0.0, false, false) SetPedIntoVehicle(ped, _G.shot, -1) Wait(300)
        for i = 1, 180 do SetControlNormal(0, 71, 1.0) Wait(0) end
        for i = 1, 25 do for c, v in pairs(${pedals}) do SetControlNormal(0, c, v) end Wait(0) end
        SetGameplayCamRelativeHeading(${side}.0) SetGameplayCamRelativePitch(0.0, 1.0) FreezeEntityPosition(_G.shot, true)`)
      await pause(400)
      writeFileSync(join(process.env.SIM_SHOTS, `fisica-${name}.jpg`), Buffer.from((await call('game_screenshot')).data, 'base64'))
      await lua('DeleteEntity(_G.shot) Wait(100)')
    }
    await lua('SetEntityCoords(PlayerPedId(), antes2.x, antes2.y, antes2.z) Wait(300)')
  }
  if (fine.includes(false)) throw new Error(`${JSON.stringify(fine)} em ${JSON.stringify(result)}`)
})
await test('o handling.meta de uma resource vale para o veículo dela, só com ela iniciada', async () => {
  const read = () => aside(`
      local car = CreateVehicle(model('carrinho'), 600.0, 640.0, p.z, 0.0, false, false) Wait(100)
      local get = function(field) return GetVehicleHandlingFloat(car, 'CHandlingData', field) end
      local inertia = GetVehicleHandlingVector(car, 'CHandlingData', 'vecInertiaMultiplier')
      local out = { get('fMass'), get('fInitialDriveForce') < 0.13, GetVehicleHandlingInt(car, 'CHandlingData', 'nInitialDriveGears'), inertia.z < 1.21, GetVehicleModelAcceleration('carrinho') < 0.13, GetVehicleModelEstimatedMaxSpeed('carrinho') }
      DeleteEntity(car)
      return out`)
  await call('server_command', { command: 'ensure pacote' })
  await lua('Wait(500)')
  const [mass, weak, gears, inertia, model, top] = await read()
  await call('server_command', { command: 'stop pacote' })
  // 90 na última marcha, com o motor 2% além do limite dele: é o que o carro alcança andando.
  equal([mass, weak, gears, inertia, model, Math.abs(top - 34) < 0.1], [700, true, 3, true, true, true])
})
await test('o multiplicador de corrida e o ritmo forçado mudam a velocidade, sem uma corrida virar disparo', async () => {
  equal(
    await aside(`
      local function go(rate)
        local t, at
        for i = 1, 40 do
          SetControlNormal(0, 31, -1.0) if rate then SetPedMoveRateOverride(ped, rate) end Wait(0)
          if i == 10 then t, at = GetGameTimer(), GetEntityCoords(ped) end
        end
        return far(ped, at) / (GetGameTimer() - t) * 1000, GetEntitySpeed(ped), IsPedRunning(ped) and true
      end
      local plain = go()
      SetRunSprintMultiplierForPlayer(PlayerId(), 9.0)
      local fast, speed, running = go()
      SetRunSprintMultiplierForPlayer(PlayerId(), 0.5)
      local slow, normal = go()
      local half = go(0.5)
      Wait(100)
      local npc = CreatePed(4, model('a_m_y_business_01'), 603.0, 600.0, p.z, 0.0, false, false)
      TaskGoStraightToCoord(npc, 603.0, 650.0, p.z, 1.0, -1, 0.0, 0.0)
      for i = 1, 5 do SetPedMoveRateOverride(npc, 2.0) Wait(0) end
      local hurried = GetEntitySpeed(npc)
      Wait(200)
      local after = GetEntitySpeed(npc)
      local walks = IsPedWalking(npc) and not IsPedRunning(npc) and not IsPedStill(npc)
      DeleteEntity(npc)
      return { fast > plain * 1.3 and fast < plain * 1.7, speed > 6.9 and speed < 7.0, running, math.abs(slow - plain) < plain * 0.2, normal, half < plain * 0.7, math.abs(hurried - 2.8) < 0.01, math.abs(after - 1.4) < 0.01, walks }`),
    [true, true, true, true, 5, true, true, true, true],
  )
})
await test('NPCs passeiam, fogem e dirigem até um lugar, e param quando a task é limpa', async () => {
  equal(
    await aside(`
      local function doing(entity, task) return GetScriptTaskStatus(entity, GetHashKey(task)) end
      local npc = CreatePed(4, model('a_m_y_business_01'), 603.0, 600.0, p.z, 0.0, false, false)
      local home = GetEntityCoords(npc)
      TaskWanderInArea(npc, home.x, home.y, home.z, 5.0, 1.0, 0.0)
      local most = 0.0
      for i = 1, 10 do Wait(500) most = math.max(most, far(npc, home)) end
      local area = { most > 0.5, most < 5.2, doing(npc, 'SCRIPT_TASK_WANDER_STANDARD') }
      ClearPedTasks(npc)
      local at = GetEntityCoords(npc) Wait(500)
      local cleared = { far(npc, at), doing(npc, 'SCRIPT_TASK_WANDER_STANDARD') }
      TaskWanderStandard(npc, 10.0, 10) Wait(2000)
      local wandered = far(npc, at) > 1.0
      TaskGoStraightToCoord(npc, 603.0, 600.0, p.z, 1.0, -1, 0.0, 0.0)
      local replaced = { doing(npc, 'SCRIPT_TASK_WANDER_STANDARD'), doing(npc, 'SCRIPT_TASK_GO_STRAIGHT_TO_COORD') }
      SetEntityCoords(npc, 603.0, 600.0, p.z)
      TaskSmartFleeCoord(npc, p.x, p.y, p.z, 20.0, -1, false, false) Wait(200)
      local running = { IsPedSprinting(npc) and true, doing(npc, 'SCRIPT_TASK_SMART_FLEE_PED'), doing(npc, 'SCRIPT_TASK_GO_STRAIGHT_TO_COORD') }
      Wait(5000)
      local fled = { far(npc, p) >= 20.0, far(npc, p) < 22.0, doing(npc, 'SCRIPT_TASK_SMART_FLEE_PED') }
      TaskSmartFleePed(npc, ped, 60.0, 1000, false, false) Wait(2000)
      local timed = { far(npc, p) > 23.0, far(npc, p) < 40.0, doing(npc, 'SCRIPT_TASK_SMART_FLEE_PED') }

      local car = CreateVehicle(model('sultan'), 610.0, 600.0, p.z, 0.0, false, false)
      SetPedIntoVehicle(npc, car, -1)
      local goal = vector3(610.0, 630.0, p.z + 0.8)
      TaskVehicleDriveToCoord(npc, car, goal.x, goal.y, goal.z, 10.0, 0, GetEntityModel(car), 786603, 2.0, 1.0) Wait(1000)
      local driving = { math.abs(GetEntitySpeed(car) - 10.0) < 0.01, doing(npc, 'SCRIPT_TASK_VEHICLE_DRIVE_TO_COORD') }
      Wait(3000)
      local arrived = { far(car, goal) < 2.0, GetEntitySpeed(car), doing(npc, 'SCRIPT_TASK_VEHICLE_DRIVE_TO_COORD') }
      TaskVehicleDriveToCoordLongrange(npc, car, 610.0, 900.0, p.z, 10.0, 786603, 5.0) Wait(500)
      local long = doing(npc, 'SCRIPT_TASK_VEHICLE_DRIVE_TO_COORD_LONGRANGE')
      ClearPedTasks(npc) Wait(100)
      local stopped = { long, GetEntitySpeed(car), doing(npc, 'SCRIPT_TASK_VEHICLE_DRIVE_TO_COORD_LONGRANGE') }
      DeleteEntity(npc) DeleteEntity(car)
      return { area, cleared, wandered, replaced, running, fled, timed, driving, arrived, stopped }`),
    [[true, true, 1], [0, 7], true, [7, 1], [true, 1, 7], [true, true, 7], [true, true, 7], [true, 1], [true, 0, 7], [1, 0, 7]],
  )
})
await test('um script desliga a colisão de vez e limpa uma área, menos o que é de missão', async () => {
  equal(
    await aside(`
      local function make(x)
        return {
          CreatePed(4, model('a_m_y_business_01'), x, 600.0, p.z, 0.0, false, false),
          CreateVehicle(model('sultan'), x, 604.0, p.z, 0.0, false, false),
          CreateObject(model('prop_chair_01a'), x, 596.0, p.z, false, false, false),
        }
      end
      local function there(list) return { DoesEntityExist(list[1]) and true, DoesEntityExist(list[2]) and true, DoesEntityExist(list[3]) and true } end
      local mission, loose = make(604.0), make(608.0)
      SetEntityCompletelyDisableCollision(mission[1], false, false)
      local off = GetEntityCollisionDisabled(mission[1]) and true
      for _, entity in ipairs(loose) do SetEntityAsNoLongerNeeded(entity) end
      ClearAreaOfPeds(p.x, p.y, p.z, 50.0, false)
      local peds = there(loose)
      ClearAreaOfVehicles(p.x, p.y, p.z, 50.0, false, false, false, false, false)
      local vehicles = there(loose)
      ClearArea(p.x, p.y, p.z, 50.0, true, false, false, false)
      local all, kept = there(loose), there(mission)
      for _, entity in ipairs(mission) do DeleteEntity(entity) end
      return { off, peds, vehicles, all, kept, DoesEntityExist(ped) and true }`),
    [true, [false, true, true], [false, false, true], [false, false, false], [true, true, true], true],
  )
})
await test('coords_check sem mapa ali responde desconhecido', async () => {
  const { points } = await call('coords_check', { points: [{ x: 0, y: 0, z: 70 }] })
  equal([points[0].status, points[0].nearest], ['unknown', null])
})
await test('o daemon só responde a quem tem o token', async () => {
  const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
  const joined = await fetch('http://127.0.0.1:30925/sim/connect?player=1', { method: 'POST', headers: { 'x-fxpilot-token': token } })
  equal((await joined.json()).already, true)
  equal((await fetch('http://127.0.0.1:30925/sim/screen')).status, 403)
  equal((await fetch('http://127.0.0.1:30940/sim/status', { method: 'POST' })).status, 403)
})
await test('o console da janela lê o log do emulador e manda o comando para ele', async () => {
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
await test('o player 1 vê o player 2 andar, com o passo e a velocidade dele', async () => {
  await lua('SetEntityCoords(PlayerPedId(), 500.0, 500.0, 30.0) SetEntityHeading(PlayerPedId(), 0.0) Wait(100) SetGameplayCamRelativeHeading(0.0)')
  await lua('SetEntityCoords(PlayerPedId(), 501.5, 502.0, 30.0) Wait(500) TaskGoStraightToCoord(PlayerPedId(), 501.5, 535.0, 30.0, 1.0, -1, 0.0, 0.0)', { player: 2 })
  const two = async () => (await page.world()).scene.actors.find(({ type, self }) => type === 'ped' && !self)
  // A cor da roupa diz quem é quem.
  equal([(await page.world()).scene.actors.find(({ self }) => self)?.player, (await two())?.player], [1, 2])
  const steps = []
  for (let i = 0; i < 12; i++) steps.push((await two()) ?? {}), await pause(50)
  const other = 'local me, ped = PlayerId() for _, id in ipairs(GetActivePlayers()) do if id ~= me then ped = GetPlayerPed(id) end end return '
  const speed = await lua(`${other} { GetEntitySpeed(ped), not not IsPedStill(ped) }`)
  const ahead = (key) => steps.every((step, i) => i === 0 || step[key] >= steps[i - 1][key])
  equal([ahead('y'), ahead('walked'), steps.at(-1).walked - steps[2].walked > 0.4, steps.at(-1).sway], [true, true, true, 1])
  if (speed[0] < 0.7 || speed[0] > 2.5 || speed[1]) throw new Error(JSON.stringify(speed))
  await lua('ClearPedTasksImmediately(PlayerPedId()) Wait(600)', { player: 2 })
  equal([(await two()).sway, await lua(`${other} GetEntitySpeed(ped)`)], [0, 0])
  // O pulo e o andar agachado dele também se veem daqui.
  const second = await open(2)
  await second.press(' ', 'Space', 32)
  const leap = []
  for (const end = performance.now() + 1500; performance.now() < end; await pause(40)) leap.push(await two())
  equal([leap.some(({ air }) => air > 0.5), leap.some(({ landing }) => landing > 0), leap.at(-1).air], [true, true, 0])
  await second.press('Control', 'ControlLeft', 17)
  await pause(300)
  equal((await two()).low, true)
  await second.press('Control', 'ControlLeft', 17)
  second.close()
})
const CENTER = [640, 360]
/** Aperta e solta os botões do mouse no meio da tela: 1 é o esquerdo, 2 o direito. */
const button = (from, which, down, held) => from.mouse(down ? 'mousePressed' : 'mouseReleased', CENTER, held, { button: which })
await test('com a arma na mão, o botão direito mira, o esquerdo atira e o R recarrega', async () => {
  await lua('SetEntityCoords(PlayerPedId(), 700.0, 700.0, 30.0) SetEntityHeading(PlayerPedId(), 0.0) RemoveAllPedWeapons(PlayerPedId(), true) GiveWeaponToPed(PlayerPedId(), `WEAPON_PISTOL`, 30, false, true) Wait(100) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch(0.0, 1.0)')
  await lua('tiros = 0 CreateThread(function() while tiros do if IsPedShooting(PlayerPedId()) then tiros = tiros + 1 end Wait(0) end end)')
  const gun = async () => lua('local ped = PlayerPedId() local _, clip = GetAmmoInClip(ped, `WEAPON_PISTOL`) return { clip, GetAmmoInPedWeapon(ped, `WEAPON_PISTOL`), IsPlayerFreeAiming(PlayerId()) and 1 or 0, IsPedReloading(ped) and 1 or 0 }')
  // Só com alguém olhando a tela sabe que há uma arma na mão.
  const looking = setInterval(() => api('/sim/screen?player=1'), 1000)
  await api('/sim/screen?player=1')
  await pause(300)
  // O clique que prende o mouse não atira.
  await release(page)
  await pause(100)
  await capture(page)
  equal([await gun(), (await page.world()).sights.reticle], [[12, 30, 0, 0], false])
  await button(page, 'right', true, 2)
  await pause(500)
  const aiming = await page.world()
  equal([await gun(), aiming.sights, Math.round(aiming.scene.camera.fov)], [[12, 30, 1, 0], { reticle: true, hit: false, reloading: false, ammo: [12, 18] }, 45])
  // Muitos servidores tiram o HUD do jogo da tela uma vez só, pondo cada parte dele longe, em vez de escondê-lo a cada frame.
  const counted = async () => (await page.world()).sights.ammo
  await lua('SetHudComponentPosition(2, 1000.0001, 1000.0001) Wait(100)')
  const away = await counted()
  await lua('ResetHudComponentValues(2) DisplayHud(false) Wait(100)')
  const off = await counted()
  await lua('DisplayHud(true) Wait(100)')
  equal([away, off, await counted()], [undefined, undefined, [12, 18]])
  // Meio segundo de gatilho são uns três tiros de pistola: o relógio do jogo corre um pouco depois de cada comando do agente.
  await button(page, 'left', true, 3)
  await pause(500)
  await button(page, 'left', false, 2)
  const [clip, total] = await gun()
  equal([clip < 12, 30 - total, await lua('return tiros')], [true, 12 - clip, 12 - clip])
  // Um script que não deixa atirar, e o jogador ainda mira.
  await lua('calado = true CreateThread(function() while calado do DisablePlayerFiring(PlayerId(), true) Wait(0) end end) Wait(50)')
  await button(page, 'left', true, 3)
  await pause(500)
  await button(page, 'left', false, 2)
  await lua('calado = false')
  equal(await gun(), [clip, total, 1, 0])
  await button(page, 'right', false, 0)
  await page.press('r', 'KeyR', 82)
  await pause(200)
  equal((await gun())[3], 1)
  await pause(1600)
  equal([await gun(), await lua('local n = tiros tiros = false return n')], [[12, total, 0, 0], 12 - clip])
  await release(page)
  clearInterval(looking)
})
await test('o tiro de um player tira a vida do outro conforme onde pega, e os scripts dos dois e do servidor ficam sabendo', async () => {
  const watch = 'golpes = {} if not ouvindo then ouvindo = true AddEventHandler("gameEventTriggered", function(name, args) if name == "CEventNetworkEntityDamage" then golpes[#golpes + 1] = args end end) end'
  await lua(`SetEntityCoords(PlayerPedId(), 700.0, 706.0, 30.0) SetEntityHeading(PlayerPedId(), 180.0) SetEntityHealth(PlayerPedId(), 200) SetPedArmour(PlayerPedId(), 0) ${watch}`, { player: 2 })
  await lua(`${watch} SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch(0.0, 1.0)`)
  await lua('barra = false danos = {} AddEventHandler("weaponDamageEvent", function(sender, data) danos[#danos + 1] = { sender, data.weaponType, data.weaponDamage, data.willKill } if barra then CancelEvent() end end)', { side: 'server' })
  const other = 'local ped for _, id in ipairs(GetActivePlayers()) do if id ~= PlayerId() then ped = GetPlayerPed(id) end end '
  const shoot = (up) => lua(`${other} local at = GetEntityCoords(ped) SetPedShootsAtCoord(PlayerPedId(), at.x, at.y, at.z + ${up}, true) Wait(700)`)
  const health = () => lua('return { GetEntityHealth(PlayerPedId()), GetPedArmour(PlayerPedId()) }', { player: 2 })
  // Como no jogo, um player só fere outro depois que um script deixa.
  await shoot(0.3)
  equal([await health(), await lua('#danos', { side: 'server' })], [[200, 0], 0])
  await lua('NetworkSetFriendlyFireOption(true) SetCanAttackFriendly(PlayerPedId(), true, false)')
  await shoot(0.3)
  equal(await health(), [174, 0])
  await lua('SetPedArmour(PlayerPedId(), 20)', { player: 2 })
  await shoot(0.3)
  equal(await health(), [168, 0])
  // Na perna dói menos.
  await shoot(-0.5)
  equal((await health())[0], 168)
  await lua('barra = true', { side: 'server' })
  await shoot(0.3)
  await lua('barra = false', { side: 'server' })
  equal(await health(), [168, 0])
  await shoot(0.67)
  equal(await health(), [116, 0])
  await shoot(0.67)
  const dead = await lua(`local killer = GetPedSourceOfDeath(PlayerPedId()) ${other} return { GetEntityHealth(PlayerPedId()), IsEntityDead(PlayerPedId()) and 1 or 0, killer == ped and 1 or 0, GetPedCauseOfDeath(PlayerPedId()) == GetHashKey("WEAPON_PISTOL") and 1 or 0 }`, { player: 2 })
  equal(dead, [0, 1, 1, 1])
  const seen = 'local last, ped = golpes[#golpes], PlayerPedId() return { #golpes, last[6], last[7] == GetHashKey("WEAPON_PISTOL") and 1 or 0, last[11] }'
  equal([await lua(seen), await lua(seen, { player: 2 })], [[4, 1, 1, 1], [4, 1, 1, 1]])
  const [sender, weapon, damage, kills] = await lua('danos[#danos]', { side: 'server' })
  equal([sender === (await lua('return tostring(GetPlayerServerId(PlayerId()))')), weapon, damage, kills], [true, 453432689, 52, true])
  await lua('NetworkResurrectLocalPlayer(GetEntityCoords(PlayerPedId()), 0.0, true, false) ClearPedTasksImmediately(PlayerPedId())', { player: 2 })
  equal((await health())[0], 200)
})
await test('as armas de um pacote só valem com ele iniciado: atiram e ferem com os números dele, e saem no stop', async () => {
  const sizes = () => lua('return { GetWeaponClipSize(`WEAPON_FUZILROSA`), GetWeaponClipSize(`WEAPON_FUZILAZUL`), GetWeaponComponentClipSize(`COMPONENT_FUZILROSA_CLIP_02`), GetWeaponClipSize(`WEAPON_PISTOL`), IsWeaponValid(`WEAPON_FUZILVELHO`) and 1 or 0 }')
  const shoot = async (weapon) => {
    await lua('SetEntityHealth(PlayerPedId(), 200) SetPedArmour(PlayerPedId(), 0)', { player: 2 })
    const left = await lua(`GiveWeaponToPed(PlayerPedId(), \`${weapon}\`, 100, false, true) SetPedAmmo(PlayerPedId(), \`${weapon}\`, 100) Wait(100)
      local ped for _, id in ipairs(GetActivePlayers()) do if id ~= PlayerId() then ped = GetPlayerPed(id) end end
      local at = GetEntityCoords(ped) SetPedShootsAtCoord(PlayerPedId(), at.x, at.y, at.z + 0.3, true) Wait(700)
      local _, clip = GetAmmoInClip(PlayerPedId(), \`${weapon}\`) return { clip, GetAmmoInPedWeapon(PlayerPedId(), \`${weapon}\`) }`)
    return [...left, await lua('return GetEntityHealth(PlayerPedId())', { player: 2 })]
  }
  equal(await sizes(), [0, 0, 0, 12, 0])
  const pistol = await shoot('WEAPON_PISTOL')
  await call('server_command', { command: 'ensure arsenal' })
  equal(await sizes(), [40, 40, 90, 40, 0])
  equal(await shoot('WEAPON_FUZILROSA'), [39, 99, 179])
  equal((await shoot('WEAPON_PISTOL'))[2], 199)
  await call('server_command', { command: 'stop arsenal' })
  equal(await sizes(), [0, 0, 0, 12, 0])
  equal((await shoot('WEAPON_PISTOL'))[2], pistol[2])
  await lua('RemoveWeaponFromPed(PlayerPedId(), `WEAPON_FUZILROSA`) SetCurrentPedWeapon(PlayerPedId(), `WEAPON_PISTOL`, true)')
  await lua('SetEntityHealth(PlayerPedId(), 200)', { player: 2 })
})
await test('o vidro blindado de um carro para uma bala enquanto está inteiro, e o comum não', async () => {
  const shoot = (model, before = '') => lua(`for _, model in ipairs({ '${model}', 'a_m_y_business_01' }) do RequestModel(model) while not HasModelLoaded(model) do Wait(0) end end
    local at = GetEntityCoords(PlayerPedId()) + vector3(0.0, 0.0, 200.0)
    local car = CreateVehicle(\`${model}\`, at.x, at.y, at.z, 0.0, false, false)
    local ped = CreatePedInsideVehicle(car, 4, \`a_m_y_business_01\`, -1, false, false)
    FreezeEntityPosition(car, true) SetEntityHealth(ped, 200) ${before} Wait(200)
    local head = GetPedBoneCoords(ped, 31086, 0.0, 0.0, 0.0)
    local there = GetOffsetFromEntityGivenWorldCoords(car, head.x, head.y, head.z)
    local from = GetOffsetFromEntityInWorldCoords(car, there.x - 3.0, there.y, there.z)
    ShootSingleBulletBetweenCoords(from.x, from.y, from.z, head.x, head.y, head.z, 50, true, \`WEAPON_PISTOL\`, 0, false, true, -1.0)
    Wait(200)
    local ray = StartShapeTestLosProbe(from.x, from.y, from.z, head.x, head.y, head.z, 2, ped, 0)
    local _, hit, _, _, material, found = GetShapeTestResultIncludingMaterial(ray)
    local seen = { GetEntityHealth(ped) < 200 and 1 or 0, (hit == true or hit == 1) and found == car and 1 or 0, material == \`CAR_GLASS_BULLETPROOF\` and 1 or 0 }
    DeleteEntity(ped) DeleteEntity(car) return seen`)
  equal([await shoot('sultan'), await shoot('kuruma2'), await shoot('kuruma2', 'SmashVehicleWindow(car, 0)')], [[1, 1, 0], [0, 1, 1], [1, 1, 0]])
})
await test('uma explosão fere os dois players, o servidor pode barrá-la para os outros, e a tela a mostra', async () => {
  await lua('SetEntityCoords(PlayerPedId(), 700.0, 706.0, 30.0) SetEntityHealth(PlayerPedId(), 200) SetPedArmour(PlayerPedId(), 0)', { player: 2 })
  await lua('SetEntityCoords(PlayerPedId(), 700.0, 700.0, 30.0) SetEntityHealth(PlayerPedId(), 200) SetPedArmour(PlayerPedId(), 0)')
  await lua('barra = false explosoes = {} AddEventHandler("explosionEvent", function(sender, data) explosoes[#explosoes + 1] = { data.explosionType, math.floor(data.posY) } if barra then CancelEvent() end end)', { side: 'server' })
  const health = async () => [await lua('return GetEntityHealth(PlayerPedId())'), await lua('return GetEntityHealth(PlayerPedId())', { player: 2 })]
  // Por um comando digitado no jogo: com um do agente o relógio corre, e a explosão já teria sumido da tela.
  await lua('RegisterCommand("bum", function() AddExplosion(700.0, 703.0, 30.0, 4, 0.2, true, false, 1.0) end)')
  await page.evaluate(`__fxpilot(JSON.stringify({ type: 'command', line: 'bum' }))`)
  let seen
  for (let i = 0; i < 50 && seen === undefined; i++) {
    seen = (await page.world()).marks[0]
    await pause(20)
  }
  await pause(200)
  equal([seen?.kind, seen?.radius, await health(), await lua('return explosoes', { side: 'server' })], ['blast', 8, [162, 162], [[4, 703]]])
  await lua('barra = true', { side: 'server' })
  await lua('AddExplosion(700.0, 703.0, 30.0, 4, 0.2, true, false, 1.0) Wait(200)')
  equal(await health(), [124, 162])
  await lua('barra = false', { side: 'server' })
  for (const player of [1, 2]) await lua('SetEntityHealth(PlayerPedId(), 200) ClearPedTasksImmediately(PlayerPedId())', { player })
})
await test('um .ycd de uma resource move o boneco nas duas telas, com a duração dele, e leva o que está na mão', async () => {
  const pages = { 1: page, 2: await open(2) }
  for (const player of [1, 2]) await lua(`ClearPedTasksImmediately(PlayerPedId()) SetEntityCoordsNoOffset(PlayerPedId(), ${player === 1 ? '920.0, 900.0' : '921.5, 903.0'}, 31.0, false, false, false) SetEntityHeading(PlayerPedId(), ${player === 1 ? 0 : 180}.0)`, { player })
  const hand = 'local hand = GetPedBoneCoords(PlayerPedId(), 57005, 0.0, 0.0, 0.0) - GetEntityCoords(PlayerPedId()) '
  const rounded = 'return { math.floor(hand.x * 10 + 0.5), math.floor(hand.z * 10 + 0.5) }'
  equal(await lua(hand + rounded), [3, -1])
  const load = "RequestAnimDict('braco@aberto') while not HasAnimDictLoaded('braco@aberto') do Wait(0) end "
  equal(await lua(`${load} return { math.floor(GetAnimDuration('braco@aberto', 'abre') * 100 + 0.5), math.floor(GetAnimDuration('mini@repair', 'fixing_a_ped') * 100 + 0.5) }`), [250, 100])
  // Só da cintura para cima, e repetindo.
  await lua(`${load} RequestModel('prop_tool_box_04') while not HasModelLoaded('prop_tool_box_04') do Wait(0) end
    caixa = CreateObject(\`prop_tool_box_04\`, 0.0, 0.0, 0.0, true, true, false)
    AttachEntityToEntity(caixa, PlayerPedId(), GetPedBoneIndex(PlayerPedId(), 57005), 0.2, 0.0, 0.0, 0.0, 0.0, 0.0, true, true, false, true, 1, true)
    TaskPlayAnim(PlayerPedId(), 'braco@aberto', 'abre', 8.0, -8.0, -1, 49, 0.0, false, false, false)`)
  const poses = async () => Promise.all([1, 2].map(async (player) => (await pages[player].world()).scene.actors.find((actor) => actor.player === 1)?.pose))
  let seen
  for (const end = performance.now() + 4000; performance.now() < end && !(seen?.every((pose) => pose?.weight === 1)); await pause(60)) seen = await poses()
  equal(seen.map((pose) => [pose?.weight, pose?.whole, pose?.parts.length]), [[1, false, 23 * 7], [1, false, 23 * 7]])
  equal(seen[0], seen[1])
  const [x, z] = await lua(hand + rounded)
  if (x < 5 || z < 0) throw new Error(`a mão ficou em ${x}, ${z}`)
  // A caixa está 20 cm à frente, no caminho do antebraço: mais para fora e para baixo.
  const box = await lua('local box = GetEntityCoords(caixa) - GetEntityCoords(PlayerPedId()) return { box.x, box.z }')
  if (box[0] < x / 10 + 0.03 || box[1] > z / 10 - 0.08) throw new Error(`a caixa ficou em ${box}, e a mão, em ${x}, ${z}`)
  await lua('StopAnimTask(PlayerPedId(), "braco@aberto", "abre", 1.0) ClearPedTasks(PlayerPedId()) DeleteEntity(caixa)')
  for (const end = performance.now() + 2500; performance.now() < end && seen.some((pose) => pose !== undefined); await pause(60)) seen = await poses()
  equal(seen, [undefined, undefined])
  equal(await lua(hand + rounded), [3, -1])
  pages[2].close()
})
await test('cada tela mostra o outro player como a dele: caído, desacordado, de pé, armado, no carro, escondido', async () => {
  const pages = { 1: page, 2: await open(2) }
  const see = 'function ver(ped) local car = GetVehiclePedIsIn(ped, false) local r, g, b = 0, 0, 0 if car ~= 0 then r, g, b = GetVehicleCustomPrimaryColour(car) end local sim = function(value) return (value == true or value == 1) and 1 or 0 end ' +
    'return { GetEntityHealth(ped), GetPedArmour(ped), sim(IsPedRagdoll(ped)), sim(IsEntityPlayingAnim(ped, "mini@repair", "fixing_a_ped", 3)), sim(IsEntityVisible(ped)), sim(IsEntityPositionFrozen(ped)), sim(GetEntityCollisionDisabled(ped)), ' +
    'sim(GetPedStealthMovement(ped)), GetSelectedPedWeapon(ped), GetPedDrawableVariation(ped, 11), sim(IsPedUsingAnyScenario(ped)), car ~= 0 and sim(GetPedInVehicleSeat(car, 0) == ped) or 0, r, g, b, car ~= 0 and math.ceil(GetVehicleDoorAngleRatio(car, 1)) or 0 } end '
  const other = 'local ped for _, id in ipairs(GetActivePlayers()) do if id ~= PlayerId() then ped = GetPlayerPed(id) end end return ver(ped)'
  for (const player of [1, 2]) await lua(`${see} RequestAnimDict('mini@repair') NetworkSetFriendlyFireOption(false) RemoveAllPedWeapons(PlayerPedId(), true) SetEntityHealth(PlayerPedId(), 200) SetPedArmour(PlayerPedId(), 0)`, { player })
  // Um de frente para o outro, cada um na câmera dos dois.
  const place = (who) => `SetEntityCoordsNoOffset(PlayerPedId(), ${who === 1 ? '900.0, 900.0' : '901.5, 903.0'}, 31.0, false, false, false) SetEntityHeading(PlayerPedId(), ${who === 1 ? 0 : 180}.0) SetGameplayCamRelativeHeading(0.0) `
  for (const player of [1, 2]) await lua(place(player), { player })
  const drawn = (actor) => actor && Object.fromEntries(['dead', 'low', 'hidden', 'alpha', 'weapon', 'reloading', 'female', 'outfit', 'player', 'model'].map((key) => [key, actor[key]]).concat([['toca', actor.anim && [actor.anim.dict, actor.anim.name, actor.anim.flags, actor.anim.rate]], ['mira', actor.aim !== undefined], ['noAr', actor.air > 0.2], ['anda', actor.sway > 0.5]]))
  const carOf = (scene) => scene.actors.filter(({ type }) => type === 'vehicle').map(({ paint, doors, model }) => ({ paint, doors, model }))
  /** O que a tela de quem faz e a de quem vê mostram de quem faz, e o que os scripts dos dois leem dele. */
  const views = async (who) => {
    const [mine, theirs] = await Promise.all([who, 3 - who].map(async (player) => (await pages[player].world()).scene))
    return {
      drawn: [drawn(mine.actors.find(({ self }) => self)), drawn(theirs.actors.find(({ player }) => player === who))],
      cars: [carOf(mine), carOf(theirs)],
      read: [await lua('return ver(PlayerPedId())', { player: who }), await lua(other, { player: 3 - who })],
    }
  }
  const loop = (body) => `laco = (laco or 0) + 1 CreateThread(function() local meu = laco while meu == laco do ${body} Wait(0) end end)`
  const stop = 'laco = (laco or 0) + 1 '
  const states = {
    'de pé': ['', { dead: false, low: false, hidden: false }],
    'armado': ['GiveWeaponToPed(PlayerPedId(), `WEAPON_PISTOL`, 30, false, true)', { dead: false, weapon: { group: 'GROUP_PISTOL', model: 'w_pi_pistol' } }],
    'caído com a vida cheia': ['SetPedToRagdoll(PlayerPedId(), 60000, 60000, 0, false, false, false)', { dead: true }],
    'levantado': ['ClearPedTasksImmediately(PlayerPedId())', { dead: false }],
    // Como o ecco mantém quem morreu: ressuscitado com 100 de vida, com a arma na mão, caindo a cada frame.
    'desacordado': [`NetworkResurrectLocalPlayer(GetEntityCoords(PlayerPedId()), 0.0, true, false) SetEntityHealth(PlayerPedId(), 100) ${loop('SetEntityHealth(PlayerPedId(), 100) SetPedCanRagdoll(PlayerPedId(), true) SetPedToRagdoll(PlayerPedId(), 1000, 1000, 0, false, false, false)')}`, { dead: true }],
    'revivido': [`${stop} SetEntityHealth(PlayerPedId(), 200) ClearPedTasks(PlayerPedId()) Wait(1200)`, { dead: false }],
    'morto': ['SetEntityHealth(PlayerPedId(), 0)', { dead: true }],
    'de volta': ['NetworkResurrectLocalPlayer(GetEntityCoords(PlayerPedId()), 0.0, true, false) ClearPedTasksImmediately(PlayerPedId()) RemoveAllPedWeapons(PlayerPedId(), true)', { dead: false, weapon: undefined }],
    'ferido, com colete e outra roupa': ['SetEntityHealth(PlayerPedId(), 150) SetPedArmour(PlayerPedId(), 40) SetPedComponentVariation(PlayerPedId(), 11, 7, 0, 0)', {}],
    'numa animação': ['TaskPlayAnim(PlayerPedId(), "mini@repair", "fixing_a_ped", 8.0, -8.0, -1, 1, 1.0, false, false, false)', { toca: ['mini@repair', 'fixing_a_ped', 1, 1] }, 3],
    'num cenário': ['ClearPedTasks(PlayerPedId()) TaskStartScenarioInPlace(PlayerPedId(), "WORLD_HUMAN_SMOKING", 0, true)', {}, 10],
    'agachado': ['ClearPedTasksImmediately(PlayerPedId()) SetPedStealthMovement(PlayerPedId(), true, "DEFAULT_ACTION")', { low: true }, 7],
    'congelado e sem colisão': ['SetPedStealthMovement(PlayerPedId(), false, "DEFAULT_ACTION") FreezeEntityPosition(PlayerPedId(), true) SetEntityCollision(PlayerPedId(), false, false)', { low: false }, 5],
    'solto': ['FreezeEntityPosition(PlayerPedId(), false) SetEntityCollision(PlayerPedId(), true, true)', {}],
  }
  /** Espera as duas telas concordarem: a rede leva alguns frames. */
  const agree = async (who, name, wanted, read) => {
    let seen
    for (const end = performance.now() + 2500; performance.now() < end; await pause(60)) {
      seen = await views(who)
      const ready = Object.entries(wanted).every(([key, value]) => JSON.stringify(seen.drawn[0]?.[key]) === JSON.stringify(value)) && (read === undefined || seen.read[0][read] === 1)
      if (ready && [seen.drawn, seen.cars, seen.read].every(([a, b]) => JSON.stringify(a) === JSON.stringify(b))) return
    }
    throw new Error(`player ${who} ${name}: ${JSON.stringify(seen)}, e era ${JSON.stringify(wanted)}`)
  }
  for (const who of [1, 2]) {
    for (const [name, [code, wanted, read]] of Object.entries(states)) {
      await lua(code, { player: who })
      await agree(who, name, wanted, read)
    }
    // Com as teclas e o mouse dele: mirar, atirar, recarregar e pular.
    await lua('GiveWeaponToPed(PlayerPedId(), `WEAPON_PISTOL`, 30, false, true)', { player: who })
    const looking = setInterval(() => api(`/sim/screen?player=${who}`), 1000)
    await api(`/sim/screen?player=${who}`)
    await pause(300)
    await capture(pages[who])
    await button(pages[who], 'right', true, 2)
    await agree(who, 'mirando', { mira: true, reloading: undefined })
    const during = async (keys, act) => {
      const found = keys.map(() => [false, false])
      await act()
      for (const end = performance.now() + 1500; performance.now() < end && found.flat().includes(false); await pause(20)) {
        const scenes = await Promise.all([who, 3 - who].map(async (player) => (await pages[player].world()).scene.actors.find((actor) => actor.player === who)))
        keys.forEach((key, i) => scenes.forEach((actor, screen) => (found[i][screen] ||= actor?.[key] > (key === 'air' ? 0.4 : -1))))
      }
      return found
    }
    equal(await during(['shot'], () => button(pages[who], 'left', true, 3)), [[true, true]])
    await button(pages[who], 'left', false, 2)
    await button(pages[who], 'right', false, 0)
    await pages[who].press('r', 'KeyR', 82)
    await agree(who, 'recarregando', { mira: false, reloading: true })
    await pause(1600)
    await agree(who, 'recarregada', { reloading: undefined })
    equal(await during(['air'], () => pages[who].press(' ', 'Space', 32)), [[true, true]])
    await pause(900)
    await agree(who, 'no chão', { noAr: false })
    await release(pages[who])
    clearInterval(looking)
    // Escondido, ninguém o vê: nem ele, nem o outro.
    await lua('SetEntityVisible(PlayerPedId(), false, false)', { player: who })
    await agree(who, 'invisível', {})
    equal((await views(who)).drawn, [undefined, undefined])
    await lua('SetEntityVisible(PlayerPedId(), true, false)', { player: who })
    await agree(who, 'visível', { hidden: false })
    // De carona num carro pintado, com uma porta aberta: o carro é igual nas duas telas.
    await lua(`RequestModel('sultan') while not HasModelLoaded('sultan') do Wait(0) end
      carro = CreateVehicle(\`sultan\`, GetOffsetFromEntityInWorldCoords(PlayerPedId(), -2.5, 2.0, 0.0), 0.0, true, false)
      SetVehicleCustomPrimaryColour(carro, 200, 40, 10) SetVehicleDoorOpen(carro, 1, false, true) SetPedIntoVehicle(PlayerPedId(), carro, 0)`, { player: who })
    let car
    for (const end = performance.now() + 2500; performance.now() < end && JSON.stringify(car?.cars?.[1]?.[0]?.paint) !== '[200,40,10]'; await pause(60)) car = await views(who)
    equal([car.drawn, car.cars[0], car.read[0].slice(11)], [[undefined, undefined], car.cars[1], [1, 200, 40, 10, 1]])
    equal([car.cars[0][0].doors, car.read[1]], [[1], car.read[0]])
    await lua('TaskLeaveVehicle(PlayerPedId(), carro, 16) Wait(100) DeleteEntity(carro) Wait(100) ' + place(who), { player: who })
    await agree(who, 'fora do carro', {})
  }
  pages[2].close()
})
await test('dois players perto pisam no mesmo chão em todas as telas, e quem está noutro andar fica nele', async () => {
  const put = async (one, two) => {
    await lua(`SetEntityCoordsNoOffset(PlayerPedId(), 700.0, 500.0, ${one}, false, false, false)`)
    await lua(`SetEntityCoordsNoOffset(PlayerPedId(), 701.5, 500.0, ${two}, false, false, false)`, { player: 2 })
    await pause(1200)
    return [await lua('return GetEntityCoords(PlayerPedId()).z'), await lua('return GetEntityCoords(PlayerPedId()).z', { player: 2 })].map((z) => Math.round(z * 100) / 100)
  }
  // As alturas que os scripts do ecco deram aos dois no mesmo lugar.
  equal(await put('11.5', '11.88'), [11.5, 11.5])
  const second = await open(2)
  for (const view of [page, second]) await onFloor(view)
  second.close()
  equal(await put('11.9', '11.5'), [11.5, 11.5])
  equal(await put('11.5', '15.0'), [11.5, 15])
})
// Um de cada vez: o daemon atende uma chamada de jogo por vez.
const heights = async () => {
  const all = []
  for (const player of [1, 2]) all.push(Math.round((await lua('return GetEntityCoords(PlayerPedId()).z', { player })) * 100) / 100)
  return all
}
/** Espera os dois ficarem nas alturas `want` e, em cada tela de `views`, no chão dela. */
async function settled(want, views = [], peds = 2) {
  for (const end = performance.now() + 5000; ; await pause(100)) {
    try {
      equal(await heights(), want)
      for (const view of views) await onFloor(view, peds)
      return
    } catch (error) {
      if (performance.now() > end) throw error
    }
  }
}
// Com casa decimal: um inteiro do Lua não vale como float numa native.
const at = (x, y, z, player = 1, native = 'SetEntityCoordsNoOffset') =>
  lua(`${native}(PlayerPedId(), ${[x, y, z].map((n) => n.toFixed(2)).join(', ')}${native === 'SetEntityCoords' ? '' : ', false, false, false'})`, { player })
/** Espera o ped do player 1 sair do escopo do 2. */
const away = async () =>
  equal(await lua(`local function near() for _, id in ipairs(GetActivePlayers()) do if id ~= PlayerId() and DoesEntityExist(GetPlayerPed(id)) then return true end end return false end
    local t = GetGameTimer() while near() and GetGameTimer() - t < 4000 do Wait(50) end return near()`, { player: 2 }), false)
/** O player 2 sai de perto e um script o manda, com SetEntityCoords, a 3 m do 1. */
async function arrive(x, y, z) {
  await at(x + 700, y, 29.41, 2)
  await away()
  await at(x + 3, y, z, 2, 'SetEntityCoords')
}
/** Roda o teste com as duas telas e devolve os players aonde estavam. */
async function together(body) {
  const where = (player) => lua('local c = GetEntityCoords(PlayerPedId()) return { c.x, c.y, c.z }', { player })
  const home = [await where(1), await where(2)]
  const second = await open(2)
  try {
    await body([page, second])
  } finally {
    second.close()
    for (const [i, [x, y, z]] of home.entries()) await at(x, y, z, i + 1)
    await pause(300)
  }
}
await test('quem um script manda para os pés de outro player, sem mapa, sobe para o chão dele', () =>
  together(async (views) => {
    await at(1500.0, 1500.0, 29.41)
    await arrive(1500.0, 1500.0, 28.41)
    await settled([29.41, 29.41], views)
    await at(1503.0, 1500.0, 28.41, 2, 'SetEntityCoords')
    await pause(500)
    await settled([29.41, 29.41], views)
    await arrive(1500.0, 1500.0, 29.41)
    await settled([29.41, 29.41], views)
    // Vai embora para um chão 1 m mais baixo: a cópia da rede ainda o mostra ali, e quem ficou não desce até ele.
    const mine = () => lua('return GetEntityCoords(PlayerPedId()).z')
    const stayed = await mine()
    await at(2200.0, 1500.0, 28.41, 2)
    await away()
    await pause(500)
    equal([await mine(), await heights()], [stayed, [29.41, 28.41]])
  }))
await test('1 m de diferença ainda é o mesmo chão, e 3,5 m é outro andar', () =>
  together(async (views) => {
    await at(1500.0, 1600.0, 29.5)
    await at(1503.0, 1600.0, 28.5, 2)
    await settled([28.5, 28.5], views)
    // O 2 sobe antes: posto primeiro, o 1 desceria até ele.
    await at(1503.0, 1600.0, 33.0, 2)
    await at(1500.0, 1600.0, 29.5)
    await pause(800)
    await settled([29.5, 33])
  }))
await test('desligar o noclip no ar cai no chão que se vê, e longe dele fica na altura', () =>
  together(async (views) => {
    // Sobe 6 m em 30 frames, andando `dx` metros em cada um, e religa.
    const fly = (dx) =>
      lua(`local ped = PlayerPedId() local c = GetEntityCoords(ped)
        SetEntityCollision(ped, false, false) SetEntityVisible(ped, false, false) Wait(50)
        for i = 1, 30 do SetEntityCoordsNoOffset(ped, c.x + ${dx.toFixed(2)} * i, c.y, c.z + 0.2 * i, false, false, false) Wait(0) end
        SetEntityCollision(ped, true, true) SetEntityVisible(ped, true, false)`)
    await at(1500.0, 1700.0, 29.41)
    await at(1503.0, 1700.0, 29.41, 2)
    await settled([29.41, 29.41], views)
    await fly(0)
    await settled([29.41, 29.41], views)
    await at(2200.0, 1700.0, 29.41, 2)
    await away()
    await fly(0.1)
    await settled([29.41, 29.41], views, 1)
    await fly(5.0)
    await pause(800)
    await settled([35.41, 29.41], views, 1)
  }))
await test('quem acaba de entrar e é mandado para os pés de outro player pisa no chão dele', () =>
  together(async () => {
    await at(1500.0, 1800.0, 29.41)
    await api('/sim/disconnect?player=2', {})
    await api('/sim/connect?player=2', {})
    await at(1503.0, 1800.0, 28.41, 2, 'SetEntityCoords')
    const second = await open(2)
    try {
      await settled([29.41, 29.41], [page, second])
    } finally {
      second.close()
    }
  }))
await test('quem sai de um mapa continua no chão de quem está nele, mais baixo ou mais alto', () =>
  together(async (views) => {
    // A laje do mapa de teste acaba em x = 3020, com o chão em z = 10.
    await at(3018.0, 2990.0, 11.0)
    for (const z of [10.2, 11.8]) {
      await at(3021.0, 2990.0, z, 2)
      await pause(500)
      await settled([11, 11], views)
    }
  }))
await test('o que um script cria na altura do player cai no chão dele, e a tela do outro player concorda', async () => {
  await lua('SetEntityCoordsNoOffset(PlayerPedId(), 701.5, 500.0, 11.88, false, false, false)', { player: 2 })
  const bases = await lua(`
    SetEntityCoordsNoOffset(PlayerPedId(), 700.0, 500.0, 11.5, false, false, false)
    for _, model in ipairs({ 'zentorno', 'polmav', 'a_m_y_business_01' }) do RequestModel(model) while not HasModelLoaded(model) do Wait(0) end end
    local at = GetEntityCoords(PlayerPedId())
    local function base(entity) local low = GetModelDimensions(GetEntityModel(entity)) return GetEntityCoords(entity).z + (IsEntityAPed(entity) and -1.0 or low.z) end
    carros = {
      CreateVehicle('zentorno', at.x + 3.0, at.y, at.z, 0.0, true, false),
      CreateVehicle('zentorno', at.x + 6.0, at.y, at.z - 1.0, 0.0, true, false),
      CreatePed(4, 'a_m_y_business_01', at.x, at.y + 3.0, at.z + 0.3, 0.0, true, false),
      CreateVehicle('zentorno', at.x, at.y + 9.0, at.z, 0.0, true, false),
      CreateVehicle('polmav', at.x + 12.0, at.y, at.z + 1.0, 0.0, true, false),
    }
    FreezeEntityPosition(carros[4], true)
    local before = { base(carros[4]), base(carros[5]) }
    Wait(1500)
    local all = {} for i, entity in ipairs(carros) do all[i] = base(entity) end
    return { all[1], all[2], all[3], all[4] - before[1], all[5] - before[2] }`)
  equal(bases.map((z) => Math.round(z * 100) / 100), [10.5, 10.5, 10.5, 0, 0])
  const second = await open(2)
  const { floor, actors } = (await second.world()).scene
  second.close()
  const near = actors.filter(({ type, x, y }) => type === 'vehicle' && y < 505 && x < 708).map(({ z, box }) => Math.abs(z + box[2] - floor) < 0.03)
  equal(near, [true, true])
  // Quem entra no carro e sai volta ao mesmo chão.
  const out = await lua(`SetPedIntoVehicle(PlayerPedId(), carros[1], -1) Wait(300) TaskLeaveVehicle(PlayerPedId(), carros[1], 16) Wait(1200)
    local z = GetEntityCoords(PlayerPedId()).z for _, entity in ipairs(carros) do DeleteEntity(entity) end return z`)
  equal(Math.round(out * 100) / 100, 11.5)
})
await test('PlaceObjectOnGroundProperly assenta a base do modelo, e sem ele o objeto fica onde o script o pôs', async () => {
  const bases = await lua(`
    SetEntityCoordsNoOffset(PlayerPedId(), 700.0, 500.0, 11.5, false, false, false)
    local all = {}
    for i, model in ipairs({ 'maquina', 'luz', 'luz' }) do
      RequestModel(model) while not HasModelLoaded(model) do Wait(0) end
      local at = GetOffsetFromEntityInWorldCoords(PlayerPedId(), 0.0, 2.2, 0.0)
      local object = CreateObjectNoOffset(model, at.x, at.y, at.z, false, false, false)
      if i < 3 then PlaceObjectOnGroundProperly(object) end
      Wait(300)
      all[i] = GetEntityCoords(object).z + GetModelDimensions(model).z
      DeleteEntity(object)
    end
    return all`)
  equal(bases.map((z) => Math.round(z * 100) / 100), [10.5, 10.5, 11.93])
})
await test('trocar de roupa muda só a cor do boneco, e os scripts leem as peças que puseram', async () => {
  const wear = (pieces) => lua(`for slot, piece in pairs({ ${pieces} }) do SetPedComponentVariation(PlayerPedId(), slot, piece, 1, 0) end Wait(150)`)
  const seen = async () => (await page.world()).scene.actors.map(({ self, player, outfit }) => ({ self, player, outfit })).find(({ self }) => self)
  // A roupa que o servidor põe inteira na entrada é a do player; o cabelo não é roupa.
  await wear('[3] = 1, [4] = 10, [6] = 5, [8] = 15, [11] = 7')
  await wear('[2] = 12')
  equal(await seen(), { self: true, player: 1, outfit: 0 })
  await pause(2100)
  await wear('[11] = 8')
  equal((await seen()).outfit, 1)
  await wear('[1] = 51')
  equal((await seen()).outfit, 2)
  equal(await lua('local ped = PlayerPedId() return { GetPedDrawableVariation(ped, 11), GetPedTextureVariation(ped, 11), GetPedDrawableVariation(ped, 1), GetPedDrawableVariation(ped, 2) }'), [8, 1, 51, 12])
  // De volta à de entrada, a cor também volta.
  await wear('[11] = 7')
  await lua('SetPedComponentVariation(PlayerPedId(), 1, 0, 0, 0) Wait(150)')
  equal((await seen()).outfit, 0)
})
await test('a planta mostra quem está longe, fora do escopo do client', async () => {
  await lua('SetEntityCoords(PlayerPedId(), 3000.0, 4000.0, 30.0) Wait(2000)', { player: 2 })
  const far = (await page.world()).entities.filter((entity) => entity.x > 2900)
  equal([far.length, far[0]?.type, !!far[0]?.name, Math.round(far[0]?.y / 10)], [1, 'ped', true, 400])
})
await test('quem olha vê a loading screen do servidor, com o progresso dela, até as resources subirem', async () => {
  const entrada = () => lua('return exports.entrada:entrada()', { player: 2 })
  // Sem ninguém olhando ela não segura a entrada, e some assim que um script a fecha.
  equal(await entrada(), { antes: 1, depois: false, enviou: 1 })
  await api('/sim/disconnect?player=2', {})
  let joined = false
  const look = async () => (await api('/sim/screen?player=2')).json()
  await look()
  const joining = api('/sim/connect?player=2', {}).then(() => (joined = true))
  const seen = []
  let two
  for (const end = performance.now() + 25_000; performance.now() < end; await pause(100)) {
    const screen = await look()
    if (screen === null) continue
    two ??= await open(2).catch(() => undefined)
    const shown = await two?.evaluate(`(() => { const f = document.querySelector('iframe[name="loadingScreen"]'); return f?.contentDocument?.body && { text: f.contentDocument.body.innerText, over: document.elementFromPoint(960, 540) === f } })()`)
    if (shown) seen.push({ ...shown, joined, loading: screen.loading, at: performance.now() })
    else if (joined) break
  }
  await joining
  const full = seen.filter(({ text }) => text.includes('Teste Agente 2'))
  if (full.length < 10) throw new Error(JSON.stringify(seen.slice(0, 5)))
  equal([full[0].joined, full.some(({ loading, over }) => loading && over), full.at(-1).joined], [false, true, true])
  // Fechada pelos scripts, ela ainda fica até completar os 5 s, sem tomar os cliques.
  equal([full.at(-1).loading, full.at(-1).over, full.at(-1).text.includes('quase')], [false, false, true])
  const lasted = full.at(-1).at - full[0].at
  if (lasted < 3500 || lasted > 9000) throw new Error(`durou ${Math.round(lasted)} ms`)
  equal(await entrada(), { antes: 1, depois: false, enviou: 1 })
  two.close()
})
await test('F8 abre o console do player: Enter roda o comando e ESC fecha só ele', async () => {
  const shown = () => page.evaluate("!document.querySelector('#console').hidden")
  const said = () => page.evaluate("document.querySelector('#console output').textContent")
  await lua("Ditos = {} RegisterCommand('ditado', function(_, args) Ditos[#Ditos + 1] = table.concat(args, ' ') print('^2anotado') end)")
  await page.press('F8', 'F8', 119)
  equal(await shown(), true)
  // As letras são do campo: o E e o P do texto não chegam aos scripts nem abrem o mapa.
  await page.press('p', 'KeyP', 80)
  await page.evaluate("document.querySelector('#console input').value = ''")
  await page.call('Input.insertText', { text: '/ditado olá mundo' })
  await page.press('Enter', 'Enter', 13)
  await pause(700)
  equal(await lua('return Ditos'), ['olá mundo'])
  if (!/> \/ditado olá mundo\n.*anotado/.test(await said())) throw new Error(await said())
  await page.press('ArrowUp', 'ArrowUp', 38)
  equal(await page.evaluate("document.querySelector('#console input').value"), '/ditado olá mundo')
  await page.press('Escape', 'Escape', 27)
  await pause(200)
  equal([await shown(), (await page.world()).paused], [false, false])
  // Por cima de uma interface com o foco, o ESC não chega a ela.
  await page.press('F5', 'F5', 116)
  await run({ do: 'nui_wait', resource: 'painel', text: 'Sacar' })
  await page.press('F8', 'F8', 119)
  equal(await shown(), true)
  await page.press('Escape', 'Escape', 27)
  await pause(200)
  equal([await shown(), await focus()], [false, true])
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal([await focus(), (await page.world()).paused], [false, false])
})
await test('o mouse fica preso na tela, e se solta sozinho com interface, console e mapa', async () => {
  const looking = setInterval(() => api('/sim/screen?player=1'), 1000)
  await api('/sim/screen?player=1')
  await pause(300)
  await lua('cliques = 0 cursor = 0 CreateThread(function() while cliques do if IsControlJustPressed(0, 24) then cliques = cliques + 1 end Wait(0) end end)')
  const way = async () => (await page.world()).scene.camera.m
  await release(page)
  await pause(100)
  // Só o Control o prende, um botão na janela do fxpilot: o pedido vem pelo daemon, sem um clique na página.
  const mouse = async () => (await (await api('/sim/screen?player=1')).json()).mouse
  equal(await mouse(), 'free')
  await page.mouse('mouseMoved', [960, 540])
  await api('/sim/view?player=1', { control: true })
  await pause(300)
  equal([await locked(page), await mouse()], [true, 'held'])
  const from = await way()
  await page.mouse('mouseMoved', [700, 500])
  await page.mouse('mouseMoved', [900, 500])
  await pause(100)
  equal([await lua('return cliques'), JSON.stringify(await way()) === JSON.stringify(from)], [0, false])
  // Clicar parado ou girando a câmera é um clique só.
  await page.mouse('mousePressed', [900, 500], 1)
  for (let i = 1; i <= 8; i++) await page.mouse('mouseMoved', [900 + i * 10, 500], 1)
  await page.mouse('mouseReleased', [980, 500])
  await pause(100)
  equal(await lua('return cliques'), 1)
  // Uma interface com o cursor o solta, e ao fechar ele volta para o jogo.
  await page.press('F5', 'F5', 116)
  await run({ do: 'nui_wait', resource: 'painel', text: 'Sacar' })
  equal([await locked(page), await mouse()], [false, 'waiting'])
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal([await locked(page), (await page.world()).paused], [true, false])
  await page.press('F8', 'F8', 119)
  await pause(100)
  equal(await locked(page), false)
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal(await locked(page), true)
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal([await locked(page), (await page.world()).paused], [false, true])
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal([await locked(page), (await page.world()).paused], [true, false])
  // Ctrl+Alt solta sem abrir nada, e fica solto: um clique na tela é só do jogo, e fechar uma interface não o prende.
  await release(page)
  await pause(200)
  await page.click([960, 540])
  await pause(300)
  equal([await locked(page), await mouse()], [false, 'free'])
  await page.press('F5', 'F5', 116)
  await run({ do: 'nui_wait', resource: 'painel', text: 'Sacar' })
  await page.press('Escape', 'Escape', 27)
  await pause(300)
  equal([await locked(page), (await page.world()).paused, await lua('local n = cliques cliques = false return n')], [false, false, 2])
  // Nem agacha o player, o que o Ctrl sozinho faz.
  const low = async () => (await page.world()).scene.actors.find(({ self }) => self).low
  equal(await low(), false)
  await capture(page)
  for (const crouched of [true, false]) {
    await page.press('Control', 'ControlLeft', 17)
    await pause(300)
    equal(await low(), crouched)
  }
  await release(page)
  clearInterval(looking)
})
await test('em primeira pessoa a câmera não treme: parada, andando, na escada e a 60, 100 e 200 FPS', async () => {
  const looking = setInterval(() => api('/sim/screen?player=1'), 1000)
  await api('/sim/screen?player=1')
  const put = (x, y, z, heading) => lua(`SetEntityCoordsNoOffset(PlayerPedId(), ${x}, ${y}, ${z}, false, false, false) SetEntityHeading(PlayerPedId(), ${heading}.0) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch(0.0, 1.0) Wait(300)`)
  const mode = () => lua('return GetFollowPedCamViewMode()')
  await put('2986.0', '3000.0', '11.0', 0)
  await page.press('v', 'KeyV', 86)
  await pause(100)
  await page.press('v', 'KeyV', 86)
  await pause(100)
  equal(await mode(), 4)
  // A roda sai dela para trás do player e volta.
  await page.mouse('mouseWheel', [960, 540], 0, { deltaX: 0, deltaY: 100 })
  await pause(100)
  equal([await mode(), (await page.world()).scene.actors.find(({ self }) => self).inside], [0, undefined])
  await page.mouse('mouseWheel', [960, 540], 0, { deltaX: 0, deltaY: -100 })
  await pause(100)
  const { camera, actors } = (await page.world()).scene
  equal([await mode(), actors.find(({ self }) => self).inside, [camera.x, camera.y, camera.z].map((n) => Math.round(n * 100) / 100)], [4, true, [2986, 3000, 11.68]])
  /** A câmera em cada frame do client: o tempo dele e x, y, z e o giro. */
  const watch = async (ms) => {
    await lua(`camera = {} CreateThread(function() local stop = GetGameTimer() + ${ms} while GetGameTimer() < stop do local c, r = GetGameplayCamCoord(), GetGameplayCamRot(2) camera[#camera + 1] = { GetFrameTime(), c.x, c.y, c.z, r.x, r.z } Wait(0) end camera.done = true end)`)
    await pause(ms + 200)
    return lua('camera.done = nil return camera')
  }
  for (const fps of [60, 100, 200]) {
    await page.evaluate(`__sim([{ type: 'view', fps: ${fps} }])`)
    await put('2986.0', '3000.0', '11.0', 0)
    const still = await watch(300)
    equal(new Set(still.map((row) => row.slice(1).join())).size, 1)
    await page.press('w', 'KeyW', 87, ['keyDown'])
    // Sete metros de laje, os quatro degraus e o patamar.
    await pause(400)
    // Com folga: a câmera ainda assenta no patamar por uns 2 m depois do último degrau. Ele acaba em 3018, e dali ela desce.
    const rows = (await watch(2300)).filter((row) => row[2] < 3017)
    await page.press('w', 'KeyW', 87, ['keyUp'])
    const [first, last] = [rows[0], rows.at(-1)]
    if (last[2] - first[2] < 6 || Math.abs(last[3] - first[3] - 0.8) > 0.05) throw new Error(`${fps}: foi de ${first} a ${last}`)
    for (const [i, row] of rows.entries()) {
      const before = rows[Math.max(0, i - 1)]
      const [seconds, x, y, z, pitch, turn] = row.map((n, k) => (k === 0 ? Math.max(n, before[0]) : n - before[k]))
      // De lado e no giro, nada; para a frente, só o que o passo dá; para cima, um degrau aos poucos, nunca de uma vez.
      if (Math.abs(x) > 0.002 || Math.abs(pitch) + Math.abs(turn) > 0.001 || y < -0.001 || y > 7.2 * seconds + 0.01 || z < -0.001 || z > 0.002 + 4 * seconds) throw new Error(`${fps} FPS, frame ${i}: ${[seconds, x, y, z, pitch, turn]}`)
    }
  }
  await page.evaluate("__sim([{ type: 'view', fps: 60 }])")
  // De costas para um muro, a câmera de trás cabe dentro do boneco: o corpo some em vez de passar por ela.
  await page.press('v', 'KeyV', 86)
  const squeezed = async () => (await page.world()).scene.actors.find(({ self }) => self).inside === true
  await put('2990.0', '2978.0', '11.0', 180)
  equal(await squeezed(), false)
  await put('2990.0', '2984.6', '11.0', 180)
  equal(await squeezed(), true)
  await put('2990.0', '2981.0', '11.0', 180)
  equal(await squeezed(), false)
  clearInterval(looking)
})
await test('até 4 players no emulador, cada um com a sua conta, cor, tela e log; o Game fica com 2', async () => {
  const daemon = async (path, body) => {
    const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
    const r = await fetch(`http://127.0.0.1:30925${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-fxpilot-token': token, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    return { status: r.status, ...(await r.json().catch(() => ({}))) }
  }
  const inside = async () => (await daemon('/status')).sim
  equal((await inside()).max_players, 4)
  // Ao mesmo tempo, como dois cliques seguidos no botão de criar.
  equal((await Promise.all([3, 4].map((n) => daemon(`/sim/connect?player=${n}`, {})))).map(({ ok }) => ok), [true, true])
  equal((await inside()).players.toSorted(), [1, 2, 3, 4])
  equal((await daemon('/sim/connect?player=5', {})).status, 400)
  const licenses = () => lua('(function() local all = {} for _, id in ipairs(GetPlayers()) do all[GetPlayerName(id)] = GetPlayerIdentifierByType(id, "license") end return all end)()', { side: 'server' })
  const before = await licenses()
  equal([Object.keys(before).toSorted(), new Set(Object.values(before)).size], [['Agente', 'Agente 2', 'Agente 3', 'Agente 4'], 4])

  // As telas dividem um navegador, e o que uma guarda as outras não veem.
  const pages = await Promise.all([1, 2, 3, 4].map(open))
  // A NUI que já se mostrou calada nem carrega para quem entra depois; a que chama os scripts, sim.
  const framed = (name) => Promise.all([2, 3].map((i) => pages[i].evaluate(`document.querySelector('iframe[name=${name}]') !== null`)))
  equal([await framed('guardada'), await framed('avisa')], [[false, false], [true, true]])
  const note = "new URLSearchParams(location.search).get('player')"
  for (const it of pages) await it.evaluate(`localStorage.setItem('quem', ${note}), document.cookie = 'quem=' + ${note}`)
  equal(await Promise.all(pages.map((it) => it.evaluate("localStorage.getItem('quem') + document.cookie"))), ['1quem=1', '2quem=2', '3quem=3', '4quem=4'])
  for (const it of pages) it.close()

  // Lado a lado na câmera do 1.
  await run(
    ...[2, 3, 4].map((player) => ({ do: 'lua', player, code: `SetEntityCoords(PlayerPedId(), ${497 + player}.0, 503.0, 30.0)` })),
    { do: 'lua', code: 'SetEntityCoords(PlayerPedId(), 500.0, 500.0, 30.0) SetEntityHeading(PlayerPedId(), 0.0) Wait(600) SetGameplayCamRelativeHeading(0.0) Wait(100)' },
  )
  equal((await page.world()).scene.actors.map(({ player }) => player).toSorted(), [1, 2, 3, 4])

  const { state, state3, state4, state2 } = await call('game_run', { steps: [{ do: 'lua', code: 'print("daqui o 3")', player: 3 }, { do: 'sleep', ms: 100, player: 4 }] })
  equal([state, state3, state4].map((it) => typeof it?.serverId), ['number', 'number', 'number'])
  equal([new Set([state.serverId, state3.serverId, state4.serverId]).size, state2], [3, undefined])
  await pause(300)
  const said = async (name) => (await daemon(`/logs/${name}?env=sim&raw=1`)).lines.some((line) => line.includes('daqui o 3'))
  equal([await said('client3'), await said('client4'), (await daemon('/logs/nui4?env=sim')).status], [true, false, 200])
  equal((await daemon('/client-command?env=sim&player=4', { command: 'nada' })).status, 200)
  const real = await daemon('/logs/client3')
  equal([real.status, real.error?.includes('só tem os players 1 e 2')], [500, true])
  const error = await call('game_state', { env: 'game', player: 3 }).then(() => '', (error) => error.message)
  if (!error.includes('só tem os players 1 e 2')) throw new Error(error)

  // Quem sai deixa a vaga, e quem volta a ela é a mesma conta.
  await daemon('/sim/disconnect?player=2', {})
  equal((await inside()).players.toSorted(), [1, 3, 4])
  await daemon('/sim/connect?player=2', {})
  equal(await licenses(), before)
  for (const n of [3, 4]) await daemon(`/sim/disconnect?player=${n}`, {})
  equal((await inside()).players.toSorted(), [1, 2])
})
await test('perf_check aponta a resource pesada, com o arquivo, a linha e o motivo, e poupa o que está certo', async () => {
  await call('server_command', { command: 'ensure pesada' })
  // O relógio do emulador corre enquanto um script espera.
  const wait = (ms) => run({ do: 'lua', code: `Wait(${ms})`, timeoutMs: 60_000 })
  await wait(11_000)
  await wait(12_000)
  await call('server_command', { command: 'pesada_nomes' })
  const report = await call('perf_check', { resource: 'pesada' })
  const client = readFileSync(join(here, 'server/resources/[demo]/pesada/client.lua'), 'utf8').split('\n')
  const server = readFileSync(join(here, 'server/resources/[demo]/pesada/server.lua'), 'utf8').split('\n')
  const at = ({ kind, side, file, line, certainty }) => [kind, side, file, line ? (side === 'client' ? client : server)[line - 1].trim().slice(0, 22) : 'sem linha', certainty]
  const counted = report.problems.filter(({ certainty }) => certainty === 'measured').map(at).sort((a, b) => (a.join() < b.join() ? -1 : 1))
  equal(counted, [
    ['event', 'client', 'pesada/client.lua', "TriggerServerEvent('pe", 'measured'],
    ['loop', 'client', 'pesada/client.lua', 'CreateThread(function(', 'measured'],
    ['loop', 'server', 'pesada/ofuscada.lua', 'sem linha', 'measured'],
    ['native', 'client', 'pesada/client.lua', 'GetGameTimer()', 'measured'],
    ['nui', 'client', 'pesada/client.lua', 'SendNUIMessage({ hora ', 'measured'],
    ['query', 'server', 'pesada/server.lua', "MySQL.scalar('SELECT n", 'measured'],
    ['query', 'server', 'pesada/server.lua', 'nome(1)', 'measured'],
  ])
  const loop = report.problems.find(({ kind, side }) => kind === 'loop' && side === 'client')
  equal([loop.line, loop.players, loop.text.includes('Wait na linha 9')], [6, [1, 2], true])
  // Num arquivo de uma linha só, dois loops não são duas cópias de um.
  const packed = report.problems.find(({ file }) => file === 'pesada/ofuscada.lua')
  equal([packed.code, packed.text.startsWith('2 loops rodam a cada tick')], [undefined, true])
  // As medidas do resmon, por resource e somadas por lado e player.
  const row = report.resources.find(({ side }) => side === 'server')
  if (!(row.memory_mb > 2)) throw new Error(`sem a memória do JavaScript: ${JSON.stringify(row)}`)
  if (!(row.share > 0 && row.share <= 100 && row.inclusive_ms >= row.ms)) throw new Error(JSON.stringify(row))
  equal(report.totals.map(({ side, player }) => [side, player]), [['server', undefined], ['client', 1], ['client', 2]])
  const one = await call('perf_check', { side: 'server', all: true })
  equal([...new Set([...one.resources, ...one.problems, ...one.totals].map(({ side }) => side))], ['server'])
  const query = report.problems.find(({ kind, text }) => kind === 'query' && text.includes('20 vezes no mesmo tick'))
  if (!query) throw new Error(JSON.stringify(report.problems.filter(({ kind }) => kind === 'query')))

  // O histórico do servidor só cresce: aparece depois de algumas limpezas seguidas.
  for (let i = 0; i < 4; i++) await wait(40_000)
  const leak = (await call('perf_check', { resource: 'pesada', reset: true })).problems.find(({ kind }) => kind === 'memory')
  equal([leak?.side, leak?.file], ['server', 'pesada/server.lua'])

  // Reiniciada, ou com as medidas zeradas, começa do zero.
  equal((await call('perf_check', { resource: 'pesada' })).problems, [])
  const all = await call('perf_check')
  equal(all.problems.some(({ resource }) => resource === 'agent_bridge' || resource === 'oxmysql'), false)
  await fails('perf_check', { resource: 'nada' }, 'nada')
  await call('server_command', { command: 'stop pesada' })
})
await test('a janela acompanha o modo de quem foi iniciado', async () => {
  const mode = async () => (await call('env_status')).mode
  equal(await mode(), 'emulator')
  const token = readFileSync(join(dir, '.bridge-token'), 'utf8').trim()
  await fetch('http://127.0.0.1:30925/mode/game', { method: 'POST', headers: { 'x-fxpilot-token': token } })
  equal(await mode(), 'game')
  await call('game_connect')
  equal(await mode(), 'emulator')
})
await test('nenhuma linha dos logs cita o motor nem se diz simulador ou emulador', async () => {
  const headers = { 'x-fxpilot-token': readFileSync(join(dir, '.bridge-token'), 'utf8').trim() }
  const logs = {}
  for (const name of ['server', 'client', 'client2', 'nui', 'nui2']) {
    logs[name] = (await (await fetch(`http://127.0.0.1:30925/logs/${name}?env=sim&raw=1&limit=100000`, { headers })).json()).lines
  }
  logs.notes = (await call('logs', { source: 'simulator', limit: 100_000 })).lines
  equal([logs.server.length > 0, logs.client.length > 0, logs.notes.length > 0], [true, true, true])
  equal(Object.entries(logs).flatMap(([name, lines]) => lines.filter((line) => BANNED.test(line)).map((line) => `${name}: ${line}`)), [])
})
// O pedido de ajuda do preview: uma conversa de mentira pede as mensagens ao daemon como o plugin faz.
const inbox = []
let listening = true
const conversation = (async () => {
  while (listening) {
    const answer = await (await api('/agent/poll', { session: 'falsa', title: 'Falsa', active_at: 1, logs: true })).json()
    if (answer.message) inbox.push(answer.message)
    await pause(200)
  }
})()
const until = async (what, find, ms = 8000) => {
  for (const end = performance.now() + ms; performance.now() < end; await pause(100)) {
    const found = await find()
    if (found) return found
  }
  throw new Error(`não veio: ${what}`)
}
/** Os avisos no feed do GTA na tela de um player. */
const notices = async (screen) => (await screen.world()).drawn.notices
const noticed = async (screen, part) => {
  const seen = new Set()
  const find = async () => {
    const now = await notices(screen)
    for (const text of now) seen.add(text)
    return now.find((text) => text.includes(part))
  }
  return until(part, find).catch((error) => { throw new Error(`${error.message}; vieram: ${JSON.stringify([...seen])}`) })
}
/** O que o botão Ask Claude do preview faz. */
const ask = async (text, to = 'falsa', player = 1) => (await api('/ask', { env: 'sim', player, text, to })).json()
let second
await test('o pedido do preview chega à conversa escolhida, com quem pediu e onde, e a resposta volta ao jogo', async () => {
  second = await open(2)
  await until('a escuta do daemon', async () => (await (await api('/agents')).json()).conversations.length > 0)
  await lua('SetEntityCoords(PlayerPedId(), 100.0, 200.0, 30.0) SetEntityHeading(PlayerPedId(), 90.0)')
  const answer = await ask('me dá um fuzil "]] \\ já')
  const first = await until('o pedido do player 1', () => inbox.shift())
  equal([answer.sent_to, answer.busy, answer.id], ['Falsa', false, first.id])
  equal([first.kind, first.id.startsWith('ask-'), first.player], ['log', true, 1])
  const head = 'me dá um fuzil "]] \\ já\n\n[Sent from the fxpilot preview, about player 1 in the emulator, at 100.0, 200.0, 30.0 (heading 90), on foot.'
  if (!first.text.startsWith(head)) throw new Error(first.text)
  await ask('e eu?', 'falsa', 2)
  const other = await until('o pedido do player 2', () => inbox.shift())
  equal([other.player, other.text.includes('about player 2 in the emulator')], [2, true])
  // Sem conversa, volta só o texto para colar.
  const loose = await ask('me cura', null)
  equal([loose.prompt.startsWith('me cura\n'), loose.sent_to, inbox.length], [true, undefined, 0])
  // Mais de 99 bytes com acentos: o feed recebe em pedaços, sem cortar um caractere.
  const reply = `Pronto: ${'é'.repeat(150)}.`
  const skipped = async () => (await call('env_status')).sim.skipped_ms
  const before = await skipped()
  equal(await call('game_reply', { player: 2, text: reply }), { ok: true })
  // Mostrar um texto não adianta o relógio: o aviso fica na tela o tempo dele.
  const ran = (await skipped()) - before
  if (ran > 1000) throw new Error(`o relógio pulou ${ran} ms ao mostrar um texto`)
  await noticed(second, reply)
  await api('/agent/result', { id: other.id, delivered: false })
  await noticed(second, 'It did not get into the conversation')
})
await test('o jogo não tem comando para pedir ajuda', async () => {
  equal(await lua("local n = 0 for _, c in ipairs(GetRegisteredCommands()) do if c.name == 'ai' then n = n + 1 end end return n", { side: 'server' }), 0)
})
await test('game_action faz as ações embutidas', async () => {
  const listed = await call('game_action')
  equal(listed.map(({ name, origin }) => `${name}:${origin}`), ['clear', 'clothes', 'heal', 'item', 'model', 'money', 'object', 'teleport', 'vehicle', 'weapon'].map((name) => `${name}:built-in`))
  const act = async (action, args, player = 1) => (await call('game_action', { action, args, player })).result
  equal(await act('teleport', { x: 300, y: 400, z: 31, heading: 180 }), { x: 300, y: 400, z: 31 })
  await lua('SetEntityHealth(PlayerPedId(), 0) Wait(100)')
  const healed = await act('heal', { armour: 50 })
  equal([healed.health > 100, healed.armour, await lua('return IsEntityDead(PlayerPedId()) and 1 or 0')], [true, 50, 0])
  equal(await act('weapon', { weapon: 'assaultrifle' }), { weapon: 'WEAPON_ASSAULTRIFLE' })
  equal(await lua('return GetSelectedPedWeapon(PlayerPedId()) ~= 0'), true)
  const car = await act('vehicle', { model: 'adder' })
  equal([car.model, typeof car.plate, await lua('return GetVehiclePedIsIn(PlayerPedId(), false) ~= 0')], ['adder', 'string', true])
  await fails('game_action', { action: 'vehicle' }, 'vehicle: missing model')
  await fails('game_action', { action: 'teleport' }, 'no waypoint on the map')
  await fails('game_action', { action: 'item', args: { item: 'pao' } }, 'game_action_save')
  await fails('game_action', { action: 'voar' }, 'não há a ação voar')
})
await test('game_action usa o vRP pelos eventos do Proxy', async () => {
  await call('server_command', { command: 'ensure vrp' })
  const act = async (action, args) => (await call('game_action', { action, args })).result
  equal(await act('item', { item: 'pao', amount: 2 }), { amount: 2, framework: 'vrp', item: 'pao' })
  equal((await act('money', { amount: 30, account: 'bank' })).framework, 'vrp')
  equal(await lua('return exports.vrp:bag()', { side: 'server' }), { bag: [[7, 'pao', 2]], bank: 30 })
  await fails('game_action', { action: 'item', args: { item: 'nada' } }, 'vrp refused the item nada')
  // Uma função que o vRP não tem responde nada.
  equal(await lua('return vRP.naoExiste() == nil', { side: 'server' }), true)
  await call('server_command', { command: 'stop vrp' })
  equal((await lua('return select(2, pcall(function() return vRP.Passport(1) end))', { side: 'server' })).includes('vRP is not running'), true)
})
await test('uma ação say salva responde no lugar da embutida', async () => {
  await call('game_action_save', { name: 'say', description: '{text} O chat do servidor', side: 'server', code: 'GlobalState.fala = src .. ": " .. a.text' })
  await call('game_reply', { text: 'pelo chat "do" servidor é' })
  equal((await lua('return GlobalState.fala', { side: 'server' })).split(': ')[1], 'pelo chat "do" servidor é')
  await call('game_action_save', { name: 'say', description: '', side: 'server', code: '' })
})
await test('o pedido para uma conversa fechada não vai para outra', async () => {
  listening = false
  await conversation
  await pause(5500)
  const { error } = await ask('alguém aí?')
  if (!error.includes('closed or not listening')) throw new Error(error)
})
await test('um agente com nome que está ocupado recebe o pedido quando volta a perguntar', async () => {
  const poll = async () => (await (await api('/agent/poll', { session: 'agent-nuvem', title: 'Nuvem', active_at: 1, logs: true, hold: true })).json()).message
  equal(await poll(), null)
  await pause(5500)
  const { sent_to, busy } = await ask('me cura', 'agent-nuvem')
  equal([sent_to, busy], ['Nuvem', true])
  const got = await poll()
  equal([got?.id.startsWith('ask-'), got?.text.startsWith('me cura')], [true, true])
})
await test('o pedido para uma conversa com o plugin antigo diz para atualizá-lo', async () => {
  // O plugin 0.1.1 não manda `logs`.
  const poll = async () => (await (await api('/agent/poll', { session: 'antiga', title: 'Antiga', active_at: 1 })).json()).message
  equal(await poll(), null)
  equal((await (await api('/agents')).json()).outdated, ['antiga'])
  const { error } = await ask('me cura', 'antiga')
  if (!error.includes('old fxpilot plugin')) throw new Error(error)
  equal(await poll(), null)
})
/** Todos os blocos de uma resposta, e não só o primeiro. */
const blocks = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result
const near = [500, 500, 30]
await test('olhar: world_look diz o que há em volta, com quem criou, e cabe no limite', async () => {
  await call('game_connect')
  await call('server_command', { command: 'ensure pacote' })
  await call('server_command', { command: 'ensure olhar' })
  await lua(`local p = PlayerPedId() SetNuiFocus(false, false) SetEntityCoordsNoOffset(p, ${near[0] - 8}.0, ${near[1]}.0, ${near[2] + 1}.0, false, false, false) SetEntityHeading(p, 270.0) Wait(500)`)
  const target = await lua(`return exports.olhar:montar(${near.map((n) => `${n}.0`).join(', ')})`)
  const car = await lua(`return exports.olhar:carro(${near[0]}.0, ${near[1] + 10}.0, ${near[2] + 0.5})`, { side: 'server' })
  await lua('Wait(1500) ExecuteCommand("olhar_foco") Wait(200)')
  const seen = await call('world_look', { radius: 40 })
  console.log(JSON.stringify(seen))
  equal([seen.me.nui_focus, seen.me.camera.by, Math.round(seen.me.x)], ['olhar', 'game', near[0] - 8])
  const mine = seen.entities.find((e) => e.handle === target)
  equal([mine.type, mine.model, mine.resource, mine.side, mine.frozen, mine.drawn, mine.heading, mine.on_screen], ['object', 'olhar_alvo', 'olhar', 'client', true, 'model', 90, true])
  const vehicle = seen.entities.find((e) => e.net_id === car)
  equal([vehicle.type, vehicle.model, vehicle.resource, vehicle.side, vehicle.drawn], ['vehicle', 'carrinho', 'olhar', 'server', 'model'])
  equal(seen.entities.map((e) => e.distance), seen.entities.map((e) => e.distance).sort((a, b) => a - b))
  equal(seen.markers[0].type, 1)
  equal(seen.blips.some((b) => b.name === 'Ponto do olhar' && b.resource === 'olhar'), true)
  equal(seen.texts.find((t) => t.kind === 'world').text, 'Alvo do olhar')
  const few = await call('world_look', { types: ['object'], limit: 2, resource: 'olhar' })
  equal([few.entities.length, few.omitted, few.markers, few.blips, few.texts], [2, { object: 3 }, undefined, undefined, undefined])
  for (const [args, part] of [[{ types: ['carro'] }, 'types não conhece carro'], [{ resource: 'olha' }, 'olhar'], [{ radius: -1 }, 'radius']]) {
    const error = await call('world_look', args).then(() => '', (error) => error.message)
    if (!error.includes(part)) throw new Error(error)
  }
  await lua('ExecuteCommand("olhar_solta") Wait(100)')
  equal((await call('world_look', { types: [] })).me.nui_focus, undefined)
  equal((await call('world_look', { types: ['vehicle'], radius: 1 })).entities, [])
})
await test('olhar: resource_info resume o servidor e detalha uma resource', async () => {
  const all = await call('resource_info')
  console.log(JSON.stringify(all))
  equal([all.started.includes('olhar'), all.started.includes('agent_bridge'), all.stopped.includes('olhar_quebrada')], [true, false, true])
  const why = Object.fromEntries(all.problems.map((p) => [p.resource, p.why]))
  equal([why.olhar.includes('nao_existe.lua'), why.olhar.includes('falha de teste do olhar'), why.olhar_quebrada], [true, true, 'dependência naoexiste não existe'])
  equal((await call('resource_info', { contains: 'quebr' })).stopped, ['olhar_quebrada'])
  const one = await call('resource_info', { name: 'olhar' })
  console.log(JSON.stringify(one))
  equal([one.state, one.manifest.version, one.stream.files, one.ui_page], ['started', '1.2.0', { ydr: 5 }, 'web/index.html'])
  equal([one.exports.server.sort(), one.exports.client, one.commands.server, one.commands.client.sort()], [['carro', 'dobro'], ['montar'], ['olhar_server'], ['olhar_foco', 'olhar_solta']])
  equal([one.keys, one.events.server, one.nui_callbacks], [[{ command: 'olhar_foco', description: 'Foca o olhar', key: 'F9' }], ['olhar:oi'], ['olhar_ok']])
  equal([one.builtin_events.includes('playerDropped'), one.entities.object, one.entities.vehicle], [true, 5, 1])
  equal([one.missing_files.sort(), one.errors.some((line) => line.includes('falha de teste do olhar'))], [['file web/sumiu.js', 'server_script nao_existe.lua'], true])
  const error = await call('resource_info', { name: 'olha' }).then(() => '', (error) => error.message)
  if (!error.includes('parecidas: olhar')) throw new Error(error)
})
await test('olhar: fotos por câmera livre mostram o lado certo sem mexer na câmera do jogo', async () => {
  const target = (await call('world_look', { types: ['object'], resource: 'olhar' })).entities.find((e) => e.model === 'olhar_alvo').handle
  const view = await open()
  /** Onde fica o meio dos pontos de cada cor, em frações da imagem, e quantos são. */
  const spots = (data) => view.evaluate(`fetch('data:image/jpeg;base64,${data}').then(async (r) => {
    const image = await createImageBitmap(await r.blob())
    const g = new OffscreenCanvas(image.width, image.height).getContext('2d')
    g.drawImage(image, 0, 0)
    const { data } = g.getImageData(0, 0, image.width, image.height)
    const found = {}
    for (let i = 0; i < data.length; i += 4) {
      const [r, green, b] = [data[i], data[i + 1], data[i + 2]]
      const color = r > 90 && green < r * 0.4 && b < r * 0.4 ? 'red' : green > 90 && r < green * 0.4 && b < green * 0.5 ? 'green' : b > 90 && r < b * 0.4 && green < b * 0.5 ? 'blue' : r > 110 && green > r * 0.75 && b < r * 0.35 ? 'yellow' : undefined
      if (color === undefined) continue
      const spot = (found[color] ??= [0, 0, 0])
      spot[0] += (i / 4) % image.width / image.width
      spot[1] += Math.floor(i / 4 / image.width) / image.height
      spot[2]++
    }
    return { size: [image.width, image.height], ...Object.fromEntries(Object.entries(found).filter(([, [, , n]]) => n > 150).map(([color, [x, y, n]]) => [color, [x / n, y / n, n]])) }
  })`)
  const shoot = async (name, camera) => {
    const result = await blocks('game_screenshot', { camera })
    if (result.isError) throw new Error(result.content[0].text)
    const shots = []
    for (let i = 0; i < result.content.length; i += 2) shots.push({ label: result.content[i].text, data: result.content[i + 1].data })
    if (process.env.SIM_SHOTS) shots.forEach(({ data }, i) => writeFileSync(join(process.env.SIM_SHOTS, `${name}-${i + 1}.jpg`), Buffer.from(data, 'base64')))
    return shots
  }
  const cameras = () => lua('return { GetGameplayCamCoord(), GetFinalRenderedCamCoord(), GetEntityCoords(PlayerPedId()) }')
  const before = await cameras()
  const shots = await shoot('alvo', { target, angle: ['front', 'back', 'right', 'top'], distance: 6 })
  console.log(shots.map(({ label }) => label).join(' | '))
  const [front, back, right, top] = await Promise.all(shots.map(({ data }) => spots(data)))
  const x = (seen, color) => (seen[color] === undefined ? undefined : seen[color][0] < 0.42 ? 'left' : seen[color][0] > 0.58 ? 'right' : 'middle')
  equal([front.size, x(front, 'red'), x(front, 'blue'), x(front, 'yellow')], [[1280, 720], 'middle', 'left', 'right'])
  equal([x(back, 'green'), x(back, 'blue'), x(back, 'yellow')], ['middle', 'right', 'left'])
  equal([x(right, 'blue'), x(right, 'red'), x(right, 'green')], ['middle', 'right', 'left'])
  equal([x(top, 'blue'), x(top, 'yellow'), top.red[1] < 0.42, top.green[1] > 0.58], ['right', 'left', true, true])
  await shoot('carro', { target: (await call('world_look', { types: ['vehicle'] })).entities[0].handle, angle: ['three_quarter', 'right'] })
  await shoot('player', { target: 'player', angle: 'front' })
  await shoot('exata', { at: [near[0] + 9, near[1] - 9, near[2] + 6], look: near })
  // Um lugar longe do player: a foto é de lá.
  await shoot('longe', { target: [3000, 3000, 12], angle: 'three_quarter', distance: 25 })
  equal(await cameras(), before)
  view.close()
  for (const [args, part] of [[{ env: 'game', camera: {} }, 'só existe no Emulator'], [{ camera: { angle: 'lado' } }, 'camera.angle'], [{ camera: { target: 999999 } }, 'não há 999999'], [{ camera: { target: 'vehicle' } }, 'não está num veículo'], [{ camera: { at: [0, 0, 0] } }, 'precisa de look']]) {
    const result = await blocks('game_screenshot', args)
    if (!result.isError || !result.content[0].text.includes(part)) throw new Error(JSON.stringify(result).slice(0, 300))
  }
  equal((await call('game_screenshot')).mimeType, 'image/jpeg')
  await call('server_command', { command: 'stop olhar' })
  await call('server_command', { command: 'stop pacote' })
})

listening = false
second?.close()
page?.close()
// O rastro, os passos novos e as ações: num emulador novo, com uma resource que o server.cfg não sobe.
const route = async (name, body = {}) =>
  (await fetch(`http://127.0.0.1:30940/sim/${name}`, { method: 'POST', headers: { 'x-agent-token': readFileSync(join(dir, '.bridge-token'), 'utf8').trim() }, body: JSON.stringify(body) })).json()
const hooked = () => route('trace', { action: 'status' })
const trace = (action, more = {}) => call('game_trace', { action, ...more })
const refused = (tool, args) => call(tool, args).then(() => '', (error) => error.message)
const must = (condition, value) => {
  if (!condition) throw new Error(JSON.stringify(value))
}
/** Um exemplo real de saída, para quem lê o teste. */
const show = (name, value) => process.env.SIM_SHOW && console.log(`--- ${name}\n${JSON.stringify(value)}`)
/** Espera o que a última chamada causou chegar. */
const arrived = () => pause(600)

await test('rastro: desligado, nenhum hook está ligado', async () => {
  await call('env_control', { target: 'sim', action: 'restart' })
  await call('game_connect')
  await call('server_command', { command: 'ensure rastro' })
  equal(await hooked(), { recording: false, hooks: [] })
  must((await refused('game_trace', { action: 'read' })).includes('start'), 'read sem start')
})
await test('rastro: grava em ordem o que passa entre os scripts, com quem, para quem e a resposta', async () => {
  await trace('start')
  equal(await hooked(), { recording: true, hooks: ['events', 'statebags', 'commands', 'queries', 'database'] })
  await run({ do: 'command', command: 'rastro' })
  await arrived()
  const got = await trace('read')
  show('read', got)
  const brief = got.lines.map(({ kind, way, name }) => [kind, way, name].filter(Boolean).join(' '))
  const order = ['command client rastro', 'event client>server rastro:pedir', 'query SELECT saldo FROM contas WHERE nome = ?', 'statebag server player:1 rastro', 'event local server rastro:local', 'event server>client rastro:resposta', 'nui_message resposta', 'nui_callback visto']
  let at = 0
  for (const line of brief) if (line.startsWith(order[at] ?? '\0')) at++
  must(at === order.length, brief)
  const line = (name) => got.lines.find((each) => each.name.startsWith(name))
  const sent = line('rastro:pedir')
  equal([sent.args, sent.from, sent.to, sent.handled], [[7, { nome: 'caixa' }], 'rastro@1', 'rastro', undefined])
  // Um evento de rede é uma linha só.
  equal(got.lines.filter(({ name }) => name === 'rastro:pedir' || name === 'rastro:resposta').length, 2)
  const query = line('SELECT saldo')
  equal([query.args, query.from, query.rows, typeof query.ms], [['Agente'], 'rastro', 1, 'number'])
  must(line('SELECT coluna_que_falta').error.includes('coluna_que_falta'), got.lines)
  equal([line('rastro:resposta').from, line('rastro:resposta').to], ['rastro', 'rastro@1'])
  const callback = line('visto')
  equal([callback.to, callback.args, callback.reply.ok, typeof callback.ms], ['rastro@1', { saldo: 500 }, true, 'number'])
  must(!brief.some((each) => /__|agent_bridge|ResourceStart/.test(each)), brief)
})
await test('rastro: nome errado vem com handled false, repetidas juntam, o grande é cortado e os filtros filtram', async () => {
  const { cursor } = await trace('read')
  await run({ do: 'command', command: 'rastro_errado' })
  await arrived()
  const got = await trace('read', { since: cursor })
  show('errado', got)
  const line = (name) => got.lines.find((each) => each.name === name)
  equal([line('rastro:pdeir').handled, line('rastro:loca').handled, line('rastro:repetido').times], [false, false, 5])
  must(line('rastro:grande').args.includes('…(+') && line('rastro:grande').args.length < 320, line('rastro:grande'))
  equal((await trace('read', { contains: 'PDEIR' })).lines.map(({ name }) => name), ['rastro:pdeir'])
  equal((await trace('read', { kinds: ['query'], resource: 'rastro' })).lines.length, 2)
  const page = await trace('read', { limit: 2 })
  equal([page.lines.length, page.omitted > 0], [2, true])
  equal((await trace('read', { since: page.cursor, limit: 1000 })).lines.length, page.omitted)
})
await test('rastro: player que entra e resource que reinicia contam, e stop desliga tudo', async () => {
  await trace('start', { resource: 'rastro' })
  await call('server_command', { command: 'restart rastro' })
  await call('game_connect', { player: 2 })
  await call('game_run', { player: 2, steps: [{ do: 'command', command: 'rastro' }] })
  await arrived()
  const got = await trace('read', { limit: 500 })
  must(got.lines.some(({ name }) => name === 'onServerResourceStop') && got.lines.some(({ name, from }) => name === 'rastro:pedir' && from === 'rastro@2'), got.lines.map(({ name, from }) => `${name} ${from}`))
  must(!got.lines.some(({ name, args }) => /ResourceStart$/.test(name) && args[0] !== 'rastro'), got.lines)
  must((await trace('read', { player: 1, limit: 500 })).lines.every(({ from }) => !from?.endsWith('@2')), 'filtro de player')
  const stopped = await trace('stop')
  equal([stopped.running, await hooked()], [false, { recording: false, hooks: [] }])
  await call('game_disconnect', { player: 2 }).catch(() => {})
  await route('disconnect', { player: 2 })
})
await test('rastro: trace no game_run devolve só o que os passos causaram, também quando um falha', async () => {
  const ran = await call('game_run', { trace: true, steps: [{ do: 'command', command: 'rastro' }] })
  show('game_run trace', ran.trace)
  must(ran.ok && ran.trace.lines.some(({ name }) => name === 'rastro:pedir') && ran.trace.lines.length <= 60, ran.trace)
  equal(await hooked(), { recording: false, hooks: [] })
  const failed = await call('game_run', { trace: true, steps: [{ do: 'lua', code: "TriggerEvent('rastro:antes') error('quebrou')" }] })
  must(!failed.ok && failed.trace.lines.some(({ name, handled }) => name === 'rastro:antes' && handled === false), failed)
  // Com uma gravação já ligada, ela continua com tudo.
  await trace('start')
  await call('game_run', { trace: true, steps: [{ do: 'command', command: 'rastro' }] })
  must((await trace('stop')).lines.some(({ name }) => name === 'rastro:pedir'), 'a gravação ligada perdeu linhas')
  must((await refused('game_run', { env: 'game', trace: true, steps: [{ do: 'sleep', ms: 1 }] })).includes('emulador'), 'env game')
})
await test('rastro: key aperta controles e RegisterKeyMapping, e com a NUI focada o jogo não recebe', async () => {
  await run({ do: 'command', command: 'rastro_controle' }, { do: 'key', key: 'E' })
  const pressed = await run({ do: 'key', key: 'F6' })
  show('key', pressed)
  const counted = async () => (await run({ do: 'command', command: 'rastro_conta' }, { do: 'lua', code: 'return LocalPlayer.state.rastro_teclas' })).result
  equal(await counted(), [1, 1])
  await run({ do: 'command', command: 'rastro_abrir' })
  equal((await run({ do: 'key', key: 'Escape' })).ok, true)
  const blocked = await call('game_run', { steps: [{ do: 'key', key: 'F6' }] })
  must(!blocked.ok && blocked.steps[0].result.error.includes('nui_key Escape'), blocked)
  must(!(await call('game_run', { steps: [{ do: 'key', key: 'BANANA' }] })).ok, 'tecla inexistente')
  // A tecla não passou para o jogo.
  await call('server_command', { command: 'restart rastro' })
  equal((await counted())[1], 0)
})
await test('rastro: look_at põe a mira no ponto', async () => {
  await lua('SetEntityCoords(PlayerPedId(), 10.0, 10.0, 30.0) SetEntityHeading(PlayerPedId(), 0.0) Wait(100)')
  const aimed = async (x, y, z) =>
    lua(`local c, r, t = GetGameplayCamCoord(), GetGameplayCamRot(2), vector3(${x}, ${y}, ${z})
      local f = vector3(-math.sin(math.rad(r.z)) * math.cos(math.rad(r.x)), math.cos(math.rad(r.z)) * math.cos(math.rad(r.x)), math.sin(math.rad(r.x)))
      local d = t - c return math.deg(math.acos((f.x * d.x + f.y * d.y + f.z * d.z) / #d))`)
  for (const [x, y, z] of [[20.0, 10.0, 30.0], [8.0, 2.0, 29.0]]) {
    const result = await run({ do: 'look_at', x, y, z })
    show('look_at', result)
    const off = await aimed(x, y, z)
    must(result.ok && result.errorDeg <= 3 && off <= 3, { result, off })
  }
  const up = await call('game_run', { steps: [{ do: 'look_at', x: 10.0, y: 11.0, z: 200.0, timeout_ms: 800 }] })
  must(!up.ok && up.steps[0].result.errorDeg > 3, up.steps[0])
  must(!(await call('game_run', { steps: [{ do: 'look_at', x: 1.0 }] })).ok, 'faltou y e z')
})
await test('rastro: skip anda o relógio do jogo e o de parede dos scripts, com os timers rodando', async () => {
  await lua("salarios = 0 CreateThread(function() while salarios < 60 do Wait(60000) salarios = salarios + 1 end end)", { side: 'server' })
  const clock = async () => ({
    server: await lua('return os.time()', { side: 'server' }),
    client: await lua('return GetCloudTimeAsInt()'),
    sql: (await call('db_query', { sql: 'SELECT UNIX_TIMESTAMP() AS t' })).rows[0].t,
  })
  const before = await clock()
  const result = await run({ do: 'skip', seconds: 3600 })
  show('skip', result)
  const after = await clock()
  must(result.skipped_s === 3600 && result.real_ms < 60000 && result.stopped === undefined, result)
  for (const side of ['server', 'client']) must(after[side] - before[side] >= 3600 && after[side] - before[side] < 3600 + result.real_ms / 1000 + 10, { before, after })
  must((await lua('return salarios', { side: 'server' })) >= 59, 'o Wait não rodou')
  must(!(await call('game_run', { steps: [{ do: 'skip', seconds: 9000 }] })).ok, 'acima do máximo')
})
await test('rastro: as ações vestem, trocam o modelo, criam um prop e limpam em volta', async () => {
  const act = async (action, args = {}) => (await call('game_action', { action, args })).result
  const worn = await act('clothes', { component: 11, drawable: 4, texture: 1 })
  show('clothes', worn)
  equal(await lua('return { GetPedDrawableVariation(PlayerPedId(), 11), GetPedTextureVariation(PlayerPedId(), 11) }'), [4, 1])
  await act('clothes', { component: 0, drawable: 2, prop: true })
  equal(await lua('return GetPedPropIndex(PlayerPedId(), 0)'), 2)
  must((await refused('game_action', { action: 'clothes', args: { component: 40, drawable: 1 } })).includes('0 to 11'), 'faixa')
  const model = await act('model', { model: 'a_m_y_business_01' })
  show('model', model)
  equal(await lua("return GetEntityModel(PlayerPedId()) == GetHashKey('a_m_y_business_01')"), true)
  await act('model', { model: 'mp_m_freemode_01' })
  must((await refused('game_action', { action: 'model', args: { model: 'kuruma' } })).includes('vehicle'), 'modelo de veículo')
  await act('clear', { radius: 100 })
  const object = await act('object', { model: 'prop_bench_01a', distance: 3, frozen: true })
  show('object', object)
  equal(await lua(`return { DoesEntityExist(${object.handle}), IsEntityPositionFrozen(${object.handle}) }`), [1, 1])
  must((await run({ do: 'look_at', entity: object.handle })).errorDeg <= 3, object)
  equal(object.note, undefined)
  // Num servidor que apaga o que o client cria em rede, o prop fica só na tela do player, e o resultado diz isso.
  await lua("Barra = true AddEventHandler('entityCreated', function(entity) if Barra and DoesEntityExist(entity) then DeleteEntity(entity) end end)", { side: 'server' })
  const local = await act('object', { model: 'prop_bench_01a', distance: 5 })
  await lua('Barra = false', { side: 'server' })
  must(local.note?.includes('local') && (await lua(`Wait(500) return DoesEntityExist(${local.handle})`)) === 1, local)
  await lua(`DeleteEntity(${local.handle})`)
  await lua("RequestModel('kuruma') while not HasModelLoaded('kuruma') do Wait(0) end local p = GetEntityCoords(PlayerPedId()) CreateVehicle('kuruma', p.x + 4.0, p.y, p.z, 0.0, true, false) RequestModel('a_m_y_business_01') while not HasModelLoaded('a_m_y_business_01') do Wait(0) end CreatePed(4, 'a_m_y_business_01', p.x - 3.0, p.y, p.z, 0.0, true, false)")
  const swept = await act('clear')
  show('clear', swept)
  equal([swept.vehicles, swept.peds, swept.objects, swept.left], [1, 1, 1, undefined])
  equal(await lua('return { DoesEntityExist(PlayerPedId()) }'), [1])
})
await test('para limpo', async () => equal((await call('env_control', { target: 'sim', action: 'stop' })).status.sim.running, false))
await test('o player 2 tem um personagem pronto, que volta com o que mudou nele, e some numa conta nova', async () => {
  const people = async () => (await call('db_query', { sql: 'SELECT id, name, name2, bank FROM characters ORDER BY id' })).rows.map(({ id, name, name2, bank }) => [id, name, name2, bank])
  const ana = [1, 'Ana', 'Lima', 50]
  await call('env_control', { target: 'sim', action: 'start' })
  // Ele ganhou o dele na primeira vez que entrou, no outro início; os outros players também entraram, cada um com o seu.
  equal((await people()).slice(0, 2), [ana, [2, 'Player', '2', 50]])
  await call('db_query', { sql: "UPDATE characters SET bank = 777, name = 'Bia' WHERE id IN (1, 2)" })
  await call('env_control', { target: 'sim', action: 'restart' })
  equal((await people()).slice(0, 2), [ana, [2, 'Bia', '2', 777]])
  const refused = await call('game_connect', { player: 1, new_account: true }).then(() => '', (error) => error.message)
  equal(refused.includes('conta nova é para os players de 2 a 4'), true)
  equal((await call('game_connect', { player: 2, new_account: true })).ok, true)
  equal((await people()).some(([id]) => id === 2), false)
  await call('env_control', { target: 'sim', action: 'stop' })
})
await test('fechada a janela, o emulador para sozinho', async () => {
  const headers = { 'x-fxpilot-token': readFileSync(join(dir, '.bridge-token'), 'utf8').trim() }
  const running = () => fetch('http://127.0.0.1:30940/').then(() => true, () => false)
  await call('env_control', { target: 'sim', action: 'start' })
  const closing = new AbortController()
  equal((await fetch('http://127.0.0.1:30925/window', { headers, signal: closing.signal })).status, 200)
  // Quem usava por último era a janela: o agente acabou faz tempo.
  const long = new Date(Date.now() - 3600_000)
  utimesSync(join(dir, '.sim/used'), long, long)
  await pause(7000)
  equal(await running(), true)
  closing.abort()
  for (let i = 0; i < 40 && (await running()); i++) await pause(500)
  equal(await running(), false)
})

await test('asset_check: diz o que um pacote parado traz, o que há de errado e o detalhe de um arquivo', async () => {
  await call('env_control', { target: 'sim', action: 'start' })
  try {
    await call('server_command', { command: 'stop pacote' })
    const report = await call('asset_check', { resource: 'pacote' })
    if (process.env.SIM_SHOW) console.log(JSON.stringify(report))
    const [mapa] = report.summary.maps
    equal([report.state, report.summary.vehicles, mapa.file, mapa.center, mapa.entities], ['stopped', [['carrinho', 'CARRINHO', 'SUPER']], 'stream/tapume.ymap', [4000, 4005, 10], 1])
    equal([report.summary.clothes[0].drawable, report.summary.clothes[0].component, report.summary.props, report.summary.weapons], [15, 11, ['caixote', 'tapume'], ['WEAPON_PACOTE']])
    if (!report.problems.some((p) => p.severity === 'error' && p.file === 'vehicles.meta')) throw new Error(JSON.stringify(report.problems))
    const detail = await call('asset_check', { resource: 'pacote', file: 'carrinho.yft' })
    if (process.env.SIM_SHOW) console.log(JSON.stringify(detail))
    equal([detail.size_m, detail.wheels.length, detail.textures[0].from], [[2, 4, 1.5], 4, 'model'])
    equal((await call('asset_check', { resource: 'painel' })).state, 'started')
    // Declarado no manifest, o meta sai dos problemas depois do refresh.
    const manifest = join(pack, 'fxmanifest.lua')
    const before = readFileSync(manifest, 'utf8')
    writeFileSync(manifest, `${before}files { 'vehicles.meta' }\ndata_file 'VEHICLE_METADATA_FILE' 'vehicles.meta'\n`)
    await call('server_command', { command: 'refresh' })
    const declared = await call('asset_check', { resource: 'pacote' })
    writeFileSync(manifest, before)
    equal(declared.problems.filter((p) => p.file === 'vehicles.meta' || p.file === 'fxmanifest.lua'), [])
    const error = await call('asset_check', { resource: 'nao_existe' }).then(() => '', (error) => error.message)
    if (!error.includes('refresh')) throw new Error(error)
  } finally {
    await call('env_control', { target: 'sim', action: 'stop' })
  }
})

/** O emulador sozinho, sem o daemon, que leu a config com outras opções. */
async function alone(options, body) {
  const bridge = Object.fromEntries(['fxmanifest.lua', 'shared.lua', 'server.lua', 'client.lua', 'ui.html'].map((name) => [name, readFileSync(join(here, '../../bridge/agent_bridge', name), 'utf8')]))
  const settings = { dir: join(dir, 'server'), cfg: 'server.cfg', args: ['+exec', 'server.cfg'], only: [], http: false, seed: join(dir, 'snapshots/base.sql'), createTables: false, identifiers: [], map: false, bridge, token: 'teste', listen: '127.0.0.1:30940', devtools: 13982, players: 4, daemon: '127.0.0.1:30925', work: join(dir, '.sim'), browser, ...options }
  const sim = spawn(process.execPath, [join(here, '../dist/fxpilot-sim.js')], { stdio: ['pipe', 'pipe', 'inherit'] })
  try {
    sim.stdin.write(`${JSON.stringify(settings)}\n`)
    const [ready] = await once(sim.stdout, 'data')
    await body(JSON.parse(String(ready)), async (route, body = {}) =>
      (await fetch(`http://127.0.0.1:30940/sim/${route}`, { method: 'POST', headers: { 'x-agent-token': 'teste' }, body: JSON.stringify(body) })).json())
  } finally {
    sim.stdin.end()
    await once(sim, 'exit')
  }
}
/** Um comando no console do emulador sozinho. */
async function console_(command) {
  const rcon = createSocket('udp4')
  try {
    const reply = once(rcon, 'message')
    rcon.send(Buffer.concat([Buffer.alloc(4, 0xff), Buffer.from(`rcon teste ${command}`)]), 30940, '127.0.0.1')
    return String((await reply)[0])
  } finally {
    rcon.close()
  }
}

await test('sem NUI e sem ninguém olhando, o player joga sem navegador, e a tela abre no primeiro uso', () =>
  alone({ only: ['pesada'] }, async (_ready, ask) => {
    const pages = () => fetch('http://127.0.0.1:13982/json').then((r) => r.json(), () => []).then((all) => all.filter(({ url }) => url.includes('player=')).map(({ url }) => url.slice(-1)).sort())
    const lua = async (player, code) => (await ask('act', { player, action: 'eval', args: { code } })).result
    for (const player of [1, 2]) equal((await ask('connect', { player })).ok, true)
    equal([await lua(1, 'return GetPlayerServerId(PlayerId()) > 0'), await ask('page', { player: 1 }), await pages()], [true, { open: false }, []])
    equal((await ask('act', { player: 3, action: 'state' })).error.includes('chame game_connect'), true)
    // Quem pede a captura abre só a dele.
    equal([(await ask('shoot', { player: 1 })).data.length > 1000, await pages()], [true, ['1']])
    // Uma NUI que sobe depois abre a tela dos dois, e a mensagem mandada antes de a página existir chega a ela.
    await console_('ensure guardada')
    for (const player of [1, 2]) await ask('act', { player, action: 'command', args: { command: 'guardada' } })
    for (let i = 0; i < 50 && (await pages()).length < 2; i++) await pause(100)
    equal(await pages(), ['1', '2'])
    const socket = new WebSocket((await (await fetch('http://127.0.0.1:13982/json')).json()).find(({ url }) => url.endsWith('player=2')).webSocketDebuggerUrl)
    await once(socket, 'open')
    const shown = async () => {
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "document.querySelector('iframe[name=guardada]')?.contentDocument.querySelector('p')?.textContent" } }))
      return JSON.parse((await once(socket, 'message'))[0].data).result.result.value
    }
    for (let i = 0; i < 50 && (await shown()) !== 'Aberta 7'; i++) await pause(100)
    equal(await shown(), 'Aberta 7')
    socket.close()
  }))

await test('com create_tables = false nada é criado nem listado como pendente', () =>
  alone({}, async (ready, ask) => {
    equal(ready.created, [])
    const { missing, next } = await ask('db_tables')
    equal([missing, next.includes('desligado')], [[], true])
    if (!(await ask('db_query', { sql: 'SELECT * FROM loja' })).error?.includes("doesn't exist")) throw new Error('loja foi criada')
    const answer = await console_('montada')
    if (!answer.includes("doesn't exist")) throw new Error(answer)
  }))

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
