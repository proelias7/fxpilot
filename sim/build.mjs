// Monta dist/: o motor (fiverunner, no commit de engine.json) mais o simulador do fxpilot num arquivo só.
// O motor não é copiado para o repositório: é baixado para engine/, que o git ignora.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

const require = createRequire(here('engine/package.json'))
const { build } = await import(pathToFileURL(require.resolve('vite')).href)
const out = here('dist')
rmSync(out, { recursive: true, force: true })
await build({
  configFile: false,
  root: here('.'),
  logLevel: 'warn',
  ssr: { noExternal: true },
  build: {
    ssr: here('src/main.ts'),
    outDir: out,
    target: 'node22',
    minify: true,
    rolldownOptions: { output: { entryFileNames: 'fxpilot-sim.js', codeSplitting: false } },
  },
})
copyFileSync(here('engine/src/core/lua/cfxlua.wasm'), here('dist/cfxlua.wasm'))
copyFileSync(here('engine/node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm'), here('dist/quickjs.wasm'))
copyFileSync(here('engine/node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm'), here('dist/sqlite3.wasm'))
copyFileSync(here('engine/LICENSE'), here('dist/FIVERUNNER-LICENSE.txt'))
copyFileSync(here('engine/THIRD_PARTY_NOTICES.md'), here('dist/THIRD_PARTY_NOTICES.md'))
