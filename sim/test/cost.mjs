// Quanto o emulador gasta de RAM e CPU com um player, com e sem a janela do fxpilot olhando:
//   node sim/test/cost.mjs <fxpilot> <headless|window> [segundos] [pasta do servidor] [cfg] [dump do banco]
// Sem a pasta, usa a base mínima de sim/test/cost: uma resource só, com um veículo. A pasta do servidor só é lida.
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [program, mode = 'headless', seconds = '20', base = fileURLToPath(new URL('cost', import.meta.url)), cfg = 'server.cfg', seed] = process.argv.slice(2)
const exe = resolve(program)
const windows = process.platform === 'win32'
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const q = (path) => JSON.stringify(path.replaceAll('\\', '/'))
const dir = mkdtempSync(join(tmpdir(), 'fxpilot-cost-'))
const config = join(dir, 'fxpilot.toml')
const [daemonAt, simAt] = ['127.0.0.1:30261', '127.0.0.1:30271']
writeFileSync(
  config,
  `[server]
dir = ${q(base)}
exe = "FXServer.exe"
args = ["+set", "onesync", "on", "+exec", ${q(cfg)}]
cfg = ${q(cfg)}
endpoint = "127.0.0.1:30920"
bridge_dir = "resources"
[db]
bin_dir = ${q(dir)}
args = []
[client]
exe = ${q(join(dir, 'FiveM.exe'))}
devtools = "127.0.0.1:13972"
[daemon]
listen = "${daemonAt}"
[update]
auto = false
[sim]
listen = "${simAt}"
devtools = "127.0.0.1:13761"
${seed ? 'seed = "base"' : ''}
`,
)
if (seed) {
  mkdirSync(join(dir, 'snapshots'))
  cpSync(seed, join(dir, 'snapshots/base.sql'))
}

const options = { env: { ...process.env, FXPILOT_NO_UPDATE: '1' }, cwd: dir, windowsHide: true }
const daemon = spawn(exe, ['--config', config, 'daemon'], { ...options, stdio: 'ignore' })
const call = (tool, args = {}) => {
  writeFileSync(join(dir, 'args.json'), JSON.stringify(args))
  return execFileSync(exe, ['--config', config, 'call', tool, `@${join(dir, 'args.json')}`], options).toString()
}

/** Todos os processos: a memória que é só deles, em MB, e os segundos de CPU que já gastaram. */
function processes() {
  if (windows) {
    const script = `$use=@{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | % { $use[[int]$_.IDProcess]=$_ }
Get-CimInstance Win32_Process | ? { $_.Name -match 'fxpilot|msedge|node' } | % { $u=$use[[int]$_.ProcessId]; $type=''
if ($_.CommandLine -match '--type=([\\w-]+)') { $type=$matches[1] }
if ($_.CommandLine -match 'utility-sub-type=([\\w.]+)') { $type=$matches[1].Split('.')[-1] }
"$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name) $type|$($u.WorkingSetPrivate)|$($u.PercentProcessorTime)" }`
    return execFileSync('powershell', ['-NoProfile', '-Command', script], { windowsHide: true, maxBuffer: 1e7 }).toString().trim().split(/\r?\n/).map((line) => {
      const [pid, parent, name, memory, cpu] = line.split('|')
      return { pid: Number(pid), parent: Number(parent), name, mb: Number(memory) / 1048576, cpu: Number(cpu) / 1e7 }
    })
  }
  return readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).flatMap((pid) => {
    try {
      const read = (file) => readFileSync(`/proc/${pid}/${file}`, 'utf8')
      const stat = read('stat')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const type = /--type=([\w-]+)/.exec(read('cmdline').replaceAll('\0', ' '))?.[1] ?? ''
      const mb = [...read('smaps_rollup').matchAll(/^Private_\w+:\s+(\d+)/gm)].reduce((sum, [, kb]) => sum + Number(kb) / 1024, 0)
      return [{ pid: Number(pid), parent: Number(fields[1]), name: `${stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))} ${type}`, mb, cpu: (Number(fields[11]) + Number(fields[12])) / 100 }]
    } catch {
      // O processo saiu, ou não é nosso.
      return []
    }
  })
}

/** O daemon e tudo o que ele abriu. */
function family() {
  const all = processes()
  const found = all.filter(({ pid }) => pid === daemon.pid)
  for (const { pid } of found) found.push(...all.filter((each) => each.parent === pid && !found.includes(each)))
  return found
}

async function measure(label) {
  const before = new Map(family().map(({ pid, cpu }) => [pid, cpu]))
  const from = performance.now()
  await sleep(Number(seconds) * 1000)
  const now = family()
  const elapsed = (performance.now() - from) / 1000
  const rows = now.map(({ pid, name, mb, cpu }) => [name, mb, ((cpu - (before.get(pid) ?? cpu)) / elapsed) * 100])
  rows.push(['TOTAL', ...[1, 2].map((column) => rows.reduce((sum, row) => sum + row[column], 0))])
  console.log(`\n${label}`)
  for (const [name, mb, cpu] of rows) console.log(`  ${name.trim().padEnd(40)} ${mb.toFixed(0).padStart(6)} MB  ${cpu.toFixed(1).padStart(6)}% de um núcleo`)
}

let looking = mode === 'window'
try {
  for (let i = 0; i < 50 && !(await fetch(`http://${daemonAt}/`).then(() => true, () => false)); i++) await sleep(100)
  call('game_connect')
  const headers = { 'x-fxpilot-token': readFileSync(join(dir, '.bridge-token'), 'utf8').trim() }
  const look = (async () => {
    // Como a janela do fxpilot com o player à vista.
    for (; looking; await sleep(150)) await fetch(`http://${daemonAt}/sim/screen?player=1`, { headers }).catch(() => {})
  })()
  // As NUIs que ninguém usa saem da memória em 15 s, e a limpeza vem depois.
  await sleep(30_000)
  await measure(`${mode}, 1 player parado`)
  looking = false
  await look
} finally {
  looking = false
  try {
    call('env_control', { target: 'sim', action: 'stop' })
  } catch (error) {
    console.log(error.message)
  }
  daemon.kill()
}
// No Windows a pasta só sai depois que o último processo do navegador fecha.
for (let i = 0; ; i++) {
  await sleep(1000)
  try {
    rmSync(dir, { recursive: true, force: true })
    break
  } catch (error) {
    if (i < 30) continue
    console.log(`sobrou ${dir}: ${error.message}`)
    break
  }
}
