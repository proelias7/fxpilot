import { deepEqual, rejects, throws } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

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
