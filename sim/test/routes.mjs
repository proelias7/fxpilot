// CPU que o daemon gasta por pedido em cada rota: node sim/test/routes.mjs <fxpilot> <pasta do servidor>
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const [exe, base] = process.argv.slice(2).map((p) => resolve(p)), win = process.platform === 'win32'
const dir = mkdtempSync(join(tmpdir(), 'fxpilot-cost-')), q = (p) => JSON.stringify(p.replaceAll('\\', '/')), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const config = join(dir, 'fxpilot.toml')
writeFileSync(config, `[server]\ndir = ${q(base)}\nexe = "FXServer.exe"\nargs = []\ncfg = "server.cfg"\nendpoint = "127.0.0.1:30920"\nbridge_dir = "resources"\n[db]\nbin_dir = ${q(dir)}\nargs = []\n[client]\nexe = ${q(join(dir, 'FiveM.exe'))}\ndevtools = "127.0.0.1:13972"\n[daemon]\nlisten = "127.0.0.1:30261"\n[update]\nauto = false\n[sim]\nlisten = "127.0.0.1:30271"\ndevtools = "127.0.0.1:13761"\n`)
const env = { ...process.env, FXPILOT_NO_UPDATE: '1' }
const daemon = spawn(exe, ['--config', config, 'daemon'], { env, cwd: dir, windowsHide: true, stdio: 'ignore' })
const cpu = () => win
  ? execFileSync('powershell', ['-NoProfile', '-Command', `$p=Get-Process -Id ${daemon.pid}; [Console]::Write(('{0}|{1}' -f [long]$p.UserProcessorTime.TotalMilliseconds, [long]$p.PrivilegedProcessorTime.TotalMilliseconds))`]).toString().split('|').map(Number)
  : readFileSync(`/proc/${daemon.pid}/stat`, 'utf8').split(') ')[1].split(' ').slice(11, 13).map((n) => n * 10)
async function cost(label, run) {
  const a = cpu(), t = performance.now(); const n = await run(); const ms = performance.now() - t, b = cpu()
  console.log(`${label.padEnd(38)} ${String(n).padStart(4)}x  ${(ms / n).toFixed(1)} ms cada | CPU usuario ${((b[0] - a[0]) / n).toFixed(2)} ms, nucleo ${((b[1] - a[1]) / n).toFixed(2)} ms cada`)
}
try {
  await sleep(1500)
  const headers = { 'x-fxpilot-token': readFileSync(join(dir, '.bridge-token'), 'utf8').trim() }
  const get = (path) => async () => { let n = 0; for (const end = performance.now() + 5000; performance.now() < end; n++) await (await fetch('http://127.0.0.1:30261' + path, { headers })).text(); return n }
  const idle = async () => (await sleep(6000), 1)
  await cost('parado 6 s', idle)
  for (const path of ['/version', '/status', '/logs/server?env=sim&raw=1&limit=400', '/sim/screen?player=1']) await cost('sem emulador ' + path, get(path))
  writeFileSync(join(dir, 'a.json'), '{}'); execFileSync(exe, ['--config', config, 'call', 'game_connect', `@${join(dir, 'a.json')}`], { env, cwd: dir, windowsHide: true }); await sleep(3000)
  await cost('com emulador, parado 6 s', idle)
  for (const path of ['/version', '/status', '/logs/server?env=sim&raw=1&limit=400', '/sim/perf', '/sim/screen?player=1']) await cost('com emulador ' + path, get(path))
} catch (e) { console.log(e) } finally {
  try { writeFileSync(join(dir, 'a.json'), '{"target":"sim","action":"stop"}'); execFileSync(exe, ['--config', config, 'call', 'env_control', `@${join(dir, 'a.json')}`], { env, cwd: dir, windowsHide: true }) } catch {}
  daemon.kill(); await sleep(2500); try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }) } catch (e) { console.log('sobrou', dir) }
}
