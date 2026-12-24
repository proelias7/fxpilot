// Abre o fxpilot do código-fonte, para testar enquanto se muda:
//
//   node scripts/dev.mjs --config <fxpilot.toml>
//
// Uma mudança em ui/src aparece na janela na hora. Uma em sim/ remonta o emulador em um segundo e vale quando ele
// reiniciar. Uma em Rust recompila só o que mudou, com a janela aberta, e a reabre no fim. Fechar a janela (ou Ctrl+C)
// encerra tudo: o daemon, o emulador e o servidor do Vite.
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, watch } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const at = (...parts) => join(root, ...parts)
const flag = process.argv.indexOf('--config')
const config = resolve(flag > 0 ? process.argv[flag + 1] : (process.env.FXPILOT_CONFIG ?? at('fxpilot.toml')))
if (!existsSync(config)) {
  console.error(`não achei ${config}: passe --config <fxpilot.toml>`)
  process.exit(1)
}
const exe = process.platform === 'win32' ? '.exe' : ''
/** Os executáveis que rodam são cópias: compilar de novo não esbarra nos que estão abertos. */
const open = at('target', 'dev')
const say = (text) => console.log(`\x1b[36mdev\x1b[0m ${text}`)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const run = (command, args, cwd) =>
  new Promise((done) => {
    // O npm do Windows é um .cmd, que só o shell abre.
    const child = spawn(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' && command === 'npm' })
    child.once('error', (error) => (console.error(error.message), done(false)))
    child.once('exit', (code) => done(code === 0))
  })
const emulator = () => run(process.execPath, [at('sim', 'build.mjs')], root)
/** Em debug o fxpilot lê o emulador de sim/dist, e a janela lê a interface do Vite. */
const compile = async () => (await run('cargo', ['build', '--locked'], root)) && (await run('cargo', ['build', '--locked'], at('ui', 'src-tauri')))

/** O daemon da config, seja ele quem for: o de antes atenderia a janela no lugar do novo. */
async function stopDaemon() {
  const listen = /^\s*listen\s*=\s*["']([^"']+)["']/m.exec(readFileSync(config, 'utf8').split(/^\s*\[daemon\]/m)[1] ?? '')?.[1]
  const token = join(dirname(config), '.bridge-token')
  if (listen === undefined || !existsSync(token)) return
  const ask = (path, method) =>
    fetch(`http://${listen}/${path}`, { method, headers: { 'x-fxpilot-token': readFileSync(token, 'utf8').trim() }, signal: AbortSignal.timeout(3000) }).then(({ ok }) => ok, () => false)
  if (!(await ask('shutdown', 'POST'))) return
  for (let i = 0; i < 50 && (await ask('version', 'GET')); i++) await sleep(100)
}

let window
let closing = false
/** A janela fecha para reabrir com o que foi compilado. */
let reopening = false

/** Os executáveis: a pasta em que o cargo os põe e o nome. */
const BUILT = [[at('target', 'debug'), 'fxpilot'], [at('ui', 'src-tauri', 'target', 'debug'), 'fxpilot-ui']]
/** O que está aberto é mais antigo que o compilado? Um salvamento que chega em partes compila duas vezes, a segunda à toa. */
const stale = () => BUILT.some(([from, name]) => !readFileSync(join(from, name + exe)).equals(readFileSync(join(open, name + exe))))

async function openWindow() {
  mkdirSync(open, { recursive: true })
  for (const [from, name] of BUILT) {
    // Quem acabou de fechar ainda segura o arquivo por um instante.
    for (let i = 0; ; i++) {
      try {
        copyFileSync(join(from, name + exe), join(open, name + exe))
        break
      } catch (error) {
        if (i === 50) throw error
        // Uma janela fechada mal abriu deixa um daemon que ainda não atendia quando se pediu para ele sair.
        await stopDaemon()
        await sleep(100)
      }
    }
  }
  window = spawn(join(open, `fxpilot-ui${exe}`), ['--config', config], { stdio: 'inherit' })
  window.once('error', (error) => console.error(error.message))
  window.once('exit', () => {
    window = undefined
    if (!reopening) void close()
  })
}

async function closeWindow() {
  if (window !== undefined) {
    const closed = new Promise((done) => window.once('exit', done))
    window.kill()
    await closed
  }
  await stopDaemon()
}

async function close() {
  if (closing) return
  closing = true
  reopening = true
  await closeWindow()
  await vite.close().catch(() => {})
  say('tudo fechado')
  process.exit(0)
}

/** Junta as mudanças de um salvamento só, e a que chegar no meio do trabalho roda de novo no fim. */
function onChange(paths, filter, work) {
  let timer
  let running = false
  let again = false
  const go = async () => {
    if (running) return void (again = true)
    running = true
    do {
      again = false
      await work()
    } while (again && !closing)
    running = false
  }
  for (const path of paths) {
    watch(path, { recursive: true }, (_event, file) => {
      if (closing || !filter.test(file ?? '')) return
      clearTimeout(timer)
      timer = setTimeout(go, 400)
    })
  }
}

if (!existsSync(at('ui', 'node_modules', 'vite')) && !(await run('npm', ['ci', '--no-audit', '--no-fund'], at('ui')))) process.exit(1)
say('montando o emulador e compilando o que mudou')
if (!(await emulator()) || !(await compile())) process.exit(1)

// Dentro deste processo, para não sobrar sozinho.
const { createServer } = await import(pathToFileURL(at('ui', 'node_modules', 'vite', 'dist', 'node', 'index.js')).href)
process.chdir(at('ui'))
const vite = await createServer({ root: at('ui'), logLevel: 'warn' })
await vite.listen()
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => void close())

await stopDaemon()
await openWindow()
say('aberto. Feche a janela ou aperte Ctrl+C para encerrar tudo.')

onChange([at('sim', 'src')], /\.(ts|js|html|json|lua)$/, async () => {
  if (await emulator()) say('emulador remontado: vale quando ele reiniciar')
})
onChange([at('src'), at('bridge'), at('ui', 'src-tauri', 'src')], /\.(rs|lua|js|html)$/, async () => {
  say('compilando o Rust que mudou; a janela segue aberta')
  if (!(await compile()) || closing || !stale()) return
  reopening = true
  await closeWindow()
  await openWindow()
  reopening = false
  say('janela reaberta com a versão nova')
})
