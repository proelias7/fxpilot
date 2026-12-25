import { deepEqual, rejects, throws } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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

// Como o WebView2: quem atende a porta é outro processo, que sai um pouco depois da janela.
const APP = `#!${process.execPath}
const { spawn } = require('node:child_process')
const { createServer } = require('node:http')
const { createInterface } = require('node:readline')
const port = Number(process.argv.find((flag) => flag.startsWith('--remote-debugging-port=')).split('=')[1])
if (process.argv[2] === '--screens') {
  const browser = spawn(process.execPath, [__filename, 'browser', process.argv.find((flag) => flag.startsWith('--remote'))], { stdio: ['pipe', 'ignore', 'inherit'] })
  createInterface(process.stdin).on('line', (line) => {
    const [what, page, url] = line.split(' ')
    browser.stdin.write(what + ' ' + (url ?? '') + '\\n')
    if (what === 'open') process.stdout.write(JSON.stringify({ page, window: 1 }) + '\\n')
  })
} else {
  let pages = []
  const server = createServer((request, response) => response.end(JSON.stringify(request.url === '/json/list' ? pages : {}))).listen(port, '127.0.0.1')
  createInterface(process.stdin).on('line', (line) => {
    const [what, url] = line.split(' ')
    pages = what === 'open' ? [{ type: 'page', url, webSocketDebuggerUrl: 'ws://127.0.0.1/' }] : []
  }).on('close', () => setTimeout(() => process.exit(), 600))
}
`
test('quem sai e volta na hora não acha a porta ocupada pelo navegador que ainda fecha', { skip: process.platform === 'win32' }, async () => {
  const app = join(dir, 'tela.cjs')
  writeFileSync(app, APP, { mode: 0o755 })
  const browser = new Browser({ app, port: 13998, profile: join(dir, 'telas'), warn: () => {} })
  const first = await browser.open(1)
  void first.close()
  await sleep(100)
  const second = await browser.open(1)
  await second.close()
})
