// Quanto a janela do fxpilot gasta no Windows, sozinha e com o emulador, e se o desenho abre:
//   node ui/test/cost.mjs <pasta dos exe> <pasta do servidor, como sim/test/cost>
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [bin, base] = process.argv.slice(2)
const dir = join(process.cwd(), 'janela-tmp')
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); mkdirSync(dir)
const q = (p) => JSON.stringify(p.replaceAll('\\', '/')), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const config = join(dir, 'fxpilot.toml')
writeFileSync(config, `[server]\ndir = ${q(base)}\nexe = "FXServer.exe"\nargs = ["+set", "onesync", "on", "+exec", "server.cfg"]\ncfg = "server.cfg"\nendpoint = "127.0.0.1:30920"\nbridge_dir = "resources"\n[db]\nbin_dir = ${q(dir)}\nargs = []\n[client]\nexe = ${q(join(dir, 'FiveM.exe'))}\ndevtools = "127.0.0.1:13972"\n[daemon]\nlisten = "127.0.0.1:30261"\n[update]\nauto = false\n[sim]\nlisten = "127.0.0.1:30271"\ndevtools = "127.0.0.1:13761"\n`)
const env = { ...process.env, FXPILOT_NO_UPDATE: '1' }
const daemon = spawn(join(bin, 'fxpilot.exe'), ['--config', config, 'daemon'], { env, cwd: dir, windowsHide: true, stdio: 'ignore' })
const call = (tool, args = {}) => { writeFileSync(join(dir, 'a.json'), JSON.stringify(args)); return execFileSync(join(bin, 'fxpilot.exe'), ['--config', config, 'call', tool, `@${join(dir, 'a.json')}`], { env, cwd: dir, windowsHide: true }).toString() }
await sleep(1500)
// Pelo Start-Process: aberta por um processo sem janela, ela herdaria o "escondida" dele e não mostraria o palco.
const opened = `(Start-Process -FilePath '${join(bin, 'fxpilot-ui.exe')}' -ArgumentList '--config','"${config}"' -WindowStyle Normal -PassThru).Id`
const window = { ...env, WEBVIEW2_USER_DATA_FOLDER: join(dir, 'wv'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=13991 --remote-allow-origins=*' }
const ui = { pid: Number(execFileSync('powershell', ['-NoProfile', '-Command', opened], { env: window, cwd: dir, windowsHide: true })) }
function processes() {
  const script = `$use=@{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | % { $use[[int]$_.IDProcess]=$_ }
Get-CimInstance Win32_Process | ? { $_.Name -match 'fxpilot|msedge|node' } | % { $u=$use[[int]$_.ProcessId]; $type=''
if ($_.CommandLine -match '--type=([\\w-]+)') { $type=$matches[1] }
if ($_.CommandLine -match 'utility-sub-type=([\\w.]+)') { $type=$matches[1].Split('.')[-1] }
"$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name) $type|$($u.WorkingSetPrivate)|$($u.PercentProcessorTime)" }`
  return execFileSync('powershell', ['-NoProfile', '-Command', script], { windowsHide: true, maxBuffer: 1e7 }).toString().trim().split(/\r?\n/).map((l) => { const [pid, parent, name, m, c] = l.split('|'); return { pid: +pid, parent: +parent, name, mb: m / 1048576, cpu: c / 1e7 } })
}
const family = (root, all) => { const f = all.filter((p) => p.pid === root); for (const { pid } of f) f.push(...all.filter((p) => p.parent === pid && !f.includes(p))); return f }
async function measure(label) {
  const a = processes(), t = performance.now(); await sleep(8000); const b = processes(), s = (performance.now() - t) / 1000
  const old = new Map(a.map((p) => [p.pid, p.cpu]))
  for (const [who, root] of [['janela', ui.pid], ['daemon+emulador', daemon.pid]]) {
    const rows = family(root, b).map((p) => [p.name.trim(), p.mb, ((p.cpu - (old.get(p.pid) ?? p.cpu)) / s) * 100])
    console.log(`${label} | ${who}: ${rows.reduce((n, r) => n + r[1], 0).toFixed(0)} MB, ${rows.reduce((n, r) => n + r[2], 0).toFixed(1)}% de um nucleo`)
    if (who === 'janela') console.log('   ' + rows.map(([n, m, c]) => `${n.replace('msedgewebview2.exe', 'wv')} ${m.toFixed(0)}MB ${c.toFixed(1)}%`).join(' | '))
  }
}
const targets = () => fetch('http://127.0.0.1:13991/json').then((r) => r.json()).then((l) => l.filter((t) => t.type === 'page'))
async function evaluate(t, expression) {
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  const done = new Promise((r) => (ws.onmessage = (m) => r(JSON.parse(m.data)))); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }))
  const { result } = await done; ws.close(); return result?.result?.value ?? result?.exceptionDetails?.text
}
try {
  await sleep(9000)
  console.log('paginas', (await targets()).length); await measure('sem emulador')
  call('game_connect'); await sleep(9000); await measure('1 player no palco')
  let main
  for (const page of await targets()) if ((await evaluate(page, "document.querySelectorAll('button').length")) > 3) main = page
  console.log('escondida:', await evaluate(main, 'document.hidden'), '| aviso:', await evaluate(main, "document.querySelector('.notice')?.textContent ?? ''"))
  console.log('botoes', await evaluate(main, "[...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')||b.title||b.textContent.trim()).join(' ; ')"))
  for (const turn of [1, 2]) {
    const t = performance.now()
    await evaluate(main, "[...document.querySelectorAll('button')].find(b=>/^draw/i.test(b.title||b.getAttribute('aria-label')||b.textContent.trim())).click()")
    let shown; for (let i = 0; i < 50 && !shown; i++) { await sleep(100); for (const p of await targets()) if (p.id !== main.id && (await evaluate(p, "(() => { const c = document.querySelector('canvas'); return c && !document.hidden ? c.width + 'x' + c.height + ' cor ' + [...c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data] : null })()"))) shown = p }
    console.log(`desenho ${turn}:`, shown ? `${Math.round(performance.now() - t)} ms, ` + (await evaluate(shown, "(() => { const c = document.querySelector('canvas'); return c.width + 'x' + c.height + ' cor ' + [...c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data] })()")) : 'NAO ABRIU')
    await sleep(500)
    await evaluate(main, "window.__TAURI_INTERNALS__.invoke('end_drawing', { sent: false, copied: false, sentTo: null, problem: null })"); await sleep(700)
    if (shown) console.log('   fechou:', await evaluate(shown, "document.querySelector('canvas') === null"))
  }
} catch (e) { console.log('ERRO', e) } finally {
  try { call('env_control', { target: 'sim', action: 'stop' }) } catch (e) { console.log(e.message.slice(0, 200)) }
  process.kill(ui.pid); daemon.kill(); await sleep(2500)
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }) } catch (e) { console.log('sobrou a pasta', e.code) }
}
console.log('FIM')
