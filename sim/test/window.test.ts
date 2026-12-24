import { deepEqual, rejects, throws } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { Browser, findBrowser } from '../src/window.ts'

const dir = mkdtempSync(join(tmpdir(), 'fxpilot-window-'))
const edge = join(dir, 'Microsoft/Edge/Application/msedge.exe')
mkdirSync(join(edge, '..'), { recursive: true })
writeFileSync(edge, '')

test('no Windows o Edge instalado não é aberto, só o que a config aponta', (t) => {
  const { platform } = process
  t.after(() => Object.defineProperty(process, 'platform', { value: platform }))
  Object.defineProperty(process, 'platform', { value: 'win32' })
  process.env.ProgramFiles = process.env['ProgramFiles(x86)'] = process.env.LOCALAPPDATA = dir
  delete process.env.FXPILOT_BROWSER
  throws(() => findBrowser(undefined), /fxpilot-ui\.exe.*antivírus/)
  deepEqual(findBrowser(edge), edge)
})

test('a janela que não abre dá erro, e não outro navegador', async () => {
  const browser = new Browser({ app: join(dir, 'fxpilot-ui.exe'), port: 13999, profile: join(dir, 'browser'), warn: () => {} })
  await rejects(browser.open(1), /não abriu dentro do fxpilot .*ENOENT/)
})

/** Faz de fxpilot-ui --screens: responde ao `open`, mostra o DevTools e anota o que chega na entrada. */
const fake = (port: number, log: string) => `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const targets = []
require('node:http')
  .createServer((request, response) => response.end(JSON.stringify(request.url === '/json/list' ? targets : {})))
  .listen(${port}, '127.0.0.1')
require('node:readline')
  .createInterface(process.stdin)
  .on('line', (line) => {
    appendFileSync(${JSON.stringify(log)}, line + '\\n')
    const [order, page, url] = line.split(' ')
    if (order !== 'open') return
    targets.push({ type: 'page', url, webSocketDebuggerUrl: 'ws://127.0.0.1:${port}/devtools/page/1' })
    console.log(JSON.stringify({ page, window: 1 }))
  })
`

test('calar e soltar o som de uma tela vai para a entrada da janela', { skip: process.platform === 'win32' }, async (t) => {
  const [app, log, port] = [join(dir, 'fake-ui'), join(dir, 'orders.txt'), 14000]
  writeFileSync(app, fake(port, log), { mode: 0o755 })
  const browser = new Browser({ app, port, profile: join(dir, 'fake-browser'), warn: () => {} })
  const page = await browser.open(1)
  // A última página leva o processo junto, mesmo se o teste falhar.
  t.after(() => page.close())
  page.mute(true)
  page.mute(false)
  const sent = () => readFileSync(log, 'utf8').trim().split('\n').slice(1)
  for (let i = 0; i < 100 && sent().length < 2; i++) await sleep(20)
  deepEqual(sent(), ['mute 1-1 on', 'mute 1-1 off'])
})
