// A página raiz da NUI simulada: um iframe por resource, como no FiveM, sobre o mundo em volta do player. É a tela
// que a janela do fxpilot mostra e em que o agente clica: o mouse e o teclado chegam direto a ela.

import { duiEvent, duisSettled, duiSolid, settleDuis } from './duis.js'
import { paintGround } from './ground.js'
import { moves } from './markers.js'
import { picturesSettled } from './pictures.js'
import { CITY, drawHud, drawWorld, statusOf, wholeCity } from './plan.js'
import { dropUnseen, load, shapesSettled } from './props.js'
import { drawRadar } from './radar.js'
import { captionOf, drawScene } from './scene.js'
import { builtSettled, plainPieces } from './built.js'
import { cityTile, forgetWanted, tilesSettled } from './tiles.js'
import { drawing, watching } from './unseen.js'
import { drawSights } from './weapon.js'

/** O tamanho da tela para as NUIs, o mesmo de SCREEN em sim/src/window.ts. */
const WIDTH = 1920
const HEIGHT = 1080
/** Pixels por metro do mapa numa tela de 1920, ao abrir e no mais perto que ele chega: uns 720 m de largura, os quarteirões em volta. */
const CLOSEST = WIDTH / 720
/** A do mapa do menu de pausa: uns 3 km de largura. */
const PAUSED = 0.6
/** Graus que a câmera gira por pixel arrastado e, com o mouse preso, por ponto que ele anda. */
const [TURN, AIM] = [0.2, 0.08]
/** Até onde o meio da vista vai ao arrastar: a ilha e Cayo Perico. */
const EDGE = { left: -4500, right: 6000, bottom: -6500, top: 8000 }
/**
 * Quadros por segundo com alguém olhando, enquanto a janela não escolhe 30 ou 60. O jogo de cada player vai no mesmo limite.
 * Sem ninguém o mundo não é desenhado, e as NUIs vão a 30, que é o que as animações delas precisam para durar o mesmo tempo.
 */
const [SEEN, UNSEEN] = [60, 30]
/** Quantos quadros o mundo fica parado até ser lido menos vezes. */
const STILL = 60

/**
 * Uma NUI com que nenhum script falou, que não pediu nada e não mostra nada, este tempo em ms depois de carregar, sai da
 * memória e volta no primeiro uso. Todas carregam na entrada, como no jogo: a que avisa os scripts de que está pronta fica.
 */
const SILENT = 15_000

/** O nome da página da loading screen (sim/src/game/loading.ts). */
const LOADING = 'loadingScreen'
/** A resource do fxpilot: a página dela é por onde ele fala com o client. */
const BRIDGE = 'agent_bridge'
/** Para quem olha, ela dura ao menos o primeiro, em ms, e fechada espera até o segundo pelas interfaces que ainda carregam. */
const [SHORTEST, LINGER] = [5000, 4000]
/** Depois de carregar, ela ainda busca o próprio vídeo, a música e as imagens: o emulador só as serve antes de as resources subirem. */
const SETTLE = 1200

const canvas = document.querySelector('canvas')
const g = canvas.getContext('2d')
const frames = new Map()
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const nextFrame = () => new Promise((done) => requestAnimationFrame(done))
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

/** O que a janela do fxpilot escolheu ver: `follow` é a câmera do player, e `free`, a solta dele. As capturas do agente mostram sempre a do player e as NUIs. */
const view = { interfaces: true, follow: true, free: false }
/** O ponto no meio do mapa; sem um, ele acompanha o player. */
let center
let zoom = CLOSEST
/** Pixels da tela por pixel de CSS na janela do fxpilot, para os textos do mundo. */
let ratio = 1
let world
/** As paredes e o chão dos mapas em volta do player: do que a câmera não mostra com o modelo ou, no mapa, de tudo. */
let plan
let planning = false
/** O mundo como veio, e quantas vezes ele mudou, para não desenhar de novo o que está igual. */
let last = ''
let news = 0
let painted = ''
let repaints = 0
let watched = false
let shooting = false
/** Muda quando chega um quadro do mapa, a forma de um objeto ou uma textura. */
let version = 0
const arrived = () => {
  version++
  stir()
}
/** Acorda a volta de `watch`, que com tudo parado dorme até o mundo mudar: algo daqui mudou o que se vê. */
let stir = () => {}

/** Se o que se vê é o mapa: o do menu de pausa do jogo ou o que a janela do fxpilot escolheu. */
const onMap = () => world?.paused || !view.follow

/** O que a página conta ao simulador (Screen em sim/src/browser.ts). */
const tell = (message) => window.__fxpilot(JSON.stringify(message))

function resize() {
  canvas.width = innerWidth
  canvas.height = innerHeight
  document.documentElement.style.setProperty('--fit', String(innerWidth / WIDTH))
  if (world && !shooting) paint(false)
}

window.__sim = (events) => {
  for (const event of events) {
    const frame = frames.get(event.name)
    if (event.type === 'create') create(event)
    else if (event.type === 'loading') cover(event)
    else if (event.type === 'loaded') void uncover()
    else if (event.type === 'said') said(event.lines)
    else if (event.type === 'watch') watch(event.on)
    else if (event.type === 'view') change(event)
    else if (event.type === 'player') document.body.dataset.player = event.number
    else if (event.type === 'dui') duiEvent(event.event)
    else if (event.type === 'cursor') shared(event.on)
    else if (event.type === 'away') release()
    else if (frame === undefined) continue
    else if (event.type === 'destroy') {
      frame.element.remove()
      frame.place?.remove()
      frames.delete(event.name)
    } else if (event.type === 'message') {
      wake(frame)
      if (frame.waiting) frame.waiting.push(event.json)
      else frame.element.contentWindow.postMessage(JSON.parse(event.json), '*')
    } else if (event.type === 'asked') frame.used = true
    else if (event.type === 'focus') {
      if (event.focused) wake(frame)
      frame.element.classList.toggle('focused', event.focused)
      if (event.focused) {
        // Por z-index: mover o iframe no documento o recarregaria.
        for (const other of frames.values()) other.element.style.zIndex = other === frame ? '1' : ''
        if (!typing() && !flying()) frame.element.focus()
      } else if (document.activeElement === frame.element) {
        // O teclado volta a ser do jogo.
        frame.element.blur()
        window.focus()
      }
    } else if (event.type === 'zIndex') frame.element.style.zIndex = String(event.zIndex)
  }
}

function create({ name, url, silent }) {
  frames.get(name)?.element.remove()
  frames.get(name)?.place?.remove()
  const element = document.createElement('iframe')
  element.name = name
  element.allow = 'autoplay; clipboard-read; clipboard-write'
  /** `used`: alguém falou com ela. `place`: onde ela estava no documento, enquanto está guardada. */
  const created = { element, waiting: [], used: false, place: undefined }
  frames.set(name, created)
  // No jogo a página já carregou quando os scripts falam com ela; aqui a mensagem espera.
  element.addEventListener('load', () => {
    for (const json of created.waiting ?? []) element.contentWindow.postMessage(JSON.parse(json), '*')
    created.waiting = undefined
    if (created.used) {
      // O script pôs o foco nela antes de ela voltar.
      if (element.classList.contains('focused') && element.style.zIndex === '1' && !typing() && !flying()) element.focus()
    } else if (name !== LOADING && name !== BRIDGE) setTimeout(() => rest(name, created), SILENT)
  })
  element.src = url
  if (silent) created.place = document.createComment('')
  document.body.append(created.place ?? element)
  return created
}

/** Guarda a página: fora do documento ela não gasta memória. O lugar dela fica, porque a ordem diz qual cobre qual. */
function put(frame) {
  frame.place = document.createComment('')
  frame.waiting = []
  frame.element.replaceWith(frame.place)
}

/** Traz de volta uma página guardada, que carrega de novo. As mensagens esperam por ela, como na entrada. */
function wake(frame) {
  frame.used = true
  if (frame.place === undefined) return
  frame.place.replaceWith(frame.element)
  frame.place = undefined
}

function rest(name, frame) {
  if (frame.used || frames.get(name) !== frame || frame.place !== undefined || !idle(frame.element)) return
  put(frame)
  tell({ type: 'silent', name })
}

/** Se a página não mostra nem toca nada. */
function idle({ contentDocument: page, contentWindow: inside }) {
  // O navegador isolou a página, ou ela foi para outro lugar.
  if (!page?.body) return false
  if ([...page.querySelectorAll('audio, video')].some((media) => !media.paused)) return false
  return ![page.body, ...page.body.querySelectorAll('*')].some((element) => {
    const { width, height } = element.getBoundingClientRect()
    if (width < 2 || height < 2 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    if (/^(img|video|canvas|svg|input|iframe)$/i.test(element.tagName)) return true
    const { backgroundImage, backgroundColor, borderTopWidth, boxShadow } = inside.getComputedStyle(element)
    return backgroundImage !== 'none' || !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor) || borderTopWidth !== '0px' || boxShadow !== 'none' ||
      [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== '')
  })
}

/** Para as tools do agente (src/cdp.rs): traz de volta a NUI de uma resource, e diz se ela ainda está carregando. */
window.__wake = (name) => {
  const [, frame] = [...frames].find(([own]) => own.toLowerCase() === name.toLowerCase()) ?? []
  if (frame?.waiting === undefined) return false
  wake(frame)
  return true
}

/** Cobre a entrada do player com a loading screen, contando a ela o progresso como o jogo conta. */
function cover({ url, cursor, handover }) {
  window.__handover = handover
  const frame = create({ name: LOADING, url })
  const { element } = frame
  frame.since = performance.now()
  element.classList.toggle('focused', cursor)
  element.addEventListener('load', () => setTimeout(() => tell({ type: 'covered' }), SETTLE), { once: true })
  const say = (message) => frame.waiting ?? element.contentWindow?.postMessage(message, '*')
  frame.progress = (part) => {
    say({ eventName: 'loadProgress', loadFraction: part })
    say({ eventName: 'initFunctionInvoking', type: 'INIT_SESSION', name: 'resources', idx: Math.round(part * 100) })
  }
  element.addEventListener('load', () => {
    say({ eventName: 'startInitFunction', type: 'INIT_SESSION' })
    say({ eventName: 'startInitFunctionOrder', type: 'INIT_SESSION', order: 1, count: 100 })
    // As resources sobem todas de uma vez, sem dizer quanto falta: anda cada vez mais devagar até o fim de verdade.
    frame.timer = setInterval(() => frame.progress(0.97 * (1 - Math.exp((frame.since - performance.now()) / 5000))), 100)
  }, { once: true })
}

/** Atrás da loading screen não há o que desenhar. */
function covered() {
  const frame = frames.get(LOADING)
  return frame !== undefined && !frame.closing
}

/** Os scripts fecharam a loading screen. */
async function uncover() {
  const frame = frames.get(LOADING)
  if (!frame || frame.closing) return
  frame.closing = true
  // Fora das capturas, e sem tomar os cliques das interfaces que já estão embaixo.
  frame.element.classList.add('closing')
  const shortest = frame.since + SHORTEST
  const longest = performance.now() + LINGER
  const early = () => performance.now() < shortest || (performance.now() < longest && [...frames.values()].some(({ waiting, place }) => waiting !== undefined && place === undefined))
  while (watched && early()) await wait(50)
  clearInterval(frame.timer)
  if (watched) {
    frame.progress(1)
    await wait(300)
  }
  frame.element.remove()
  frames.delete(LOADING)
}

const tile = (x, y, z) => cityTile(x, y, z, arrived)

/** Pede as paredes de onde o player está. */
async function ask({ x, y, feet, built }, whole) {
  planning = true
  try {
    const data = await load(`plan.json?x=${x}&y=${y}&feet=${feet}${whole ? '&whole' : ''}`)
    plan = { ...(data === undefined ? { at: [x, y, feet], walls: [], floors: [] } : JSON.parse(new TextDecoder().decode(data))), built, whole }
    if (world.built === built) world.plan = plan
    arrived()
  } catch (error) {
    console.debug(error)
  } finally {
    planning = false
  }
}

/**
 * Lê o mundo como se vê pela câmera ou, com o norte para cima, no mapa. `turn`: para a volta de `watch`, que recebe vazio
 * o que está igual ao da volta anterior; em 'still', o emulador só responde quando mudar.
 */
async function read(camera, turn = '', free = false) {
  const paused = world?.paused ?? false
  const text = await (await fetch(`world.json?scale=${zoom.toFixed(2)}${camera ? '' : '&above'}${turn && `&turn=${turn}`}${free ? '&free' : ''}`)).text()
  if (text === '' || text === last) return
  last = text
  news++
  const stock = world?.stock
  world = JSON.parse(last)
  // Uma resource subiu ou parou.
  if (stock !== undefined && stock !== world.stock) dropUnseen(arrived)
  const whole = !camera
  // As de um mapa que mudou não servem mais, e as da câmera não são todas; de resto, vale a última até a próxima chegar.
  world.plan = plan?.built === world.built && plan.whole === whole ? plan : undefined
  // Na câmera livre, as paredes são as de onde ela está.
  const { x, y } = free ? world.scene.camera : world
  if (world.built > 0 && !planning && !(world.plan && Math.hypot(x - plan.at[0], y - plan.at[1]) < 40 && Math.abs(world.feet - plan.at[2]) < 0.4)) void ask({ x, y, feet: world.feet, built: world.built }, whole)
  if (world.paused !== paused) turnedPage()
  hold()
}

/** O menu de pausa abriu ou fechou. */
function turnedPage() {
  center = undefined
  zoom = world.paused ? PAUSED : CLOSEST
  // Fechar o menu volta para o player, mesmo que antes dele se visse o mapa.
  if (!world.paused && !view.follow) change({ follow: true })
}

/** Desenha o último mundo lido. `shot`: para uma captura, que não depende de como a janela está. */
function paint(shot) {
  const filmed = !world.paused && (shot || view.follow)
  // Pela câmera livre, sem o que é de quem joga: o radar e a mira.
  const flown = !shot && view.free
  // Um marker que gira ou balança anda sozinho, sem o mundo mudar.
  const beat = filmed && world.drawn.markers.some(moves) ? performance.now() : 0
  const key = [news, version, beat, canvas.width, canvas.height, shot, zoom, ratio, filmed, center?.x, center?.y, view.interfaces, view.free].join()
  repaints = key === painted ? repaints + 1 : 0
  painted = key
  if (!shot && repaints > 0) return
  drawing()
  const fit = canvas.width / WIDTH
  const text = shot ? 1 : ratio
  forgetWanted()
  if (filmed) drawScene(g, world, paintGround(world.scene.camera, world.scene.floor, CITY, tile, version, canvas.width, canvas.height), text, arrived)
  else drawWorld(g, world, zoom * fit, center ?? world, tile, text)
  // O mapa inteiro na tela já mostra o que ele mostraria.
  if (filmed && !flown && world.radar && (shot || view.interfaces)) drawRadar(g, world.radar, tile, arrived, shot)
  if (filmed && !flown && world.scene.game && world.sights) drawSights(g, world.sights, fit * Math.max(1, Math.min(2, text)))
  if (shot || view.interfaces) drawHud(g, world, { x: 0, y: 0, width: canvas.width, height: canvas.height }, arrived)
  settleDuis()
  // A câmera é do script: o mouse não a gira.
  canvas.classList.toggle('still', filmed && !flown && !world.scene.game)
}

/** O limite de quadros por segundo que a janela escolheu. */
let limit = SEEN

function setPace() {
  window.__pace = 1000 / (watched ? limit : UNSEEN)
}

/** O número da volta que vale: parada e retomada logo, a de antes pode ainda estar esperando o mundo. */
let rounds = 0

async function watch(on) {
  if (watched === on) return
  watched = on
  watching(on)
  setPace()
  void hold()
  const round = ++rounds
  // O que ficou desenhado pode ser de antes de alguém sair.
  repaints = 0
  let reading
  while (watched && round === rounds) {
    if (repaints > STILL && !covered() && !shooting) {
      const stirred = new Promise((done) => (stir = done))
      reading ??= read(!onMap(), 'still', view.free && !onMap()).catch(() => wait(500)).finally(() => {
        reading = undefined
        stir()
      })
      await stirred
      if (watched && !shooting) paint(false)
      continue
    }
    // A vez do próximo já conta enquanto o mundo vem do emulador: um depois do outro, eles não passariam de 60.
    const next = nextFrame()
    if (covered()) await wait(100)
    else if (!shooting) {
      try {
        await read(!onMap(), 'now', view.free && !onMap())
        if (!shooting) paint(false)
      } catch (error) {
        // O simulador está saindo.
        console.debug(error)
        await wait(500)
      }
    }
    await next
    turns++
  }
}

/** Uma escolha dos botões da janela. */
function change({ interfaces, follow, free, city, ratio: scale, console: opened, meter: spent, fps, textures }) {
  if (fps > 0) {
    // Uma janela mais antiga ainda pede 100 ou 200.
    fps = fps > 30 ? 60 : 30
    // Sem ninguém olhando, só o desenho cai: o jogo segue no limite escolhido.
    if (limit !== (limit = fps)) tell({ type: 'pace', fps })
    return setPace()
  }
  if (textures !== undefined) {
    plainPieces(!textures)
    return arrived()
  }
  if (spent) return void measure(spent)
  if (opened) __console(true)
  if (scale > 0) document.body.style.setProperty('--ratio', String((ratio = scale)))
  if (interfaces !== undefined) view.interfaces = interfaces
  const was = view.free
  if (follow !== undefined) {
    view.follow = follow
    view.free = false
    center = undefined
    zoom = CLOSEST
  }
  if (city) {
    view.follow = false
    view.free = false
    ;({ scale: zoom, ...center } = wholeCity(WIDTH, HEIGHT))
  }
  if (free !== undefined) view.free = free
  // Ela solta do que se vê pela câmera do player.
  if (free) {
    view.follow = true
    center = undefined
    zoom = CLOSEST
  }
  if (view.free !== was) {
    // O botão que o jogo tinha apertado, o emulador solta.
    if (view.free) dropButtons()
    lend(false)
  }
  document.body.classList.toggle('bare', !view.interfaces)
  stir()
  void hold()
  tell({ type: 'view', view })
}

/** A interface que um script pôs em foco, se há uma. */
const focusedNui = () => [...frames.values()].find(({ element }) => element.style.zIndex === '1' && element.classList.contains('focused'))

// Voando com a câmera livre, as NUIs ficam sem o mouse e o teclado, mesmo a que um script pôs em foco: dá para voar
// com o menu aberto. O clique e a tecla do agente, que chegam por aqui, os pedem emprestados por um instante.
let lent = false
let lending
const flying = () => view.free && !lent

/** Tira o teclado da interface que o tiver. */
function deafen() {
  if (document.activeElement?.tagName !== 'IFRAME') return
  document.activeElement.blur()
  window.focus()
}

/** Dá o mouse e o teclado a quem os tem agora: a câmera livre ou, fora dela e emprestada, a interface em foco. */
function lend(on) {
  lent = on
  clearTimeout(lending)
  document.body.classList.toggle('flying', flying())
  if (flying()) deafen()
  else if (!typing()) focusedNui()?.element.focus()
  void hold()
}

window.__lend = () => {
  if (!view.free) return
  lend(true)
  lending = setTimeout(() => lend(false), 1000)
}
window.__lent = () => lent
// Uma interface que pegou o teclado por conta própria o devolve.
addEventListener('blur', () => setTimeout(() => flying() && deafen()))

// O medidor de FPS, CPU e RAM. A janela do fxpilot manda a CPU e a RAM dele a cada poucos segundos (SimSlot.tsx).
const meter = document.querySelector('#meter')
/** Sem notícia da janela por tanto tempo, em ms, ninguém está vendo: ele some e para de contar. */
const FORGOTTEN = 8000
/** As voltas de `watch` desde a última conta: cada uma é um quadro do mundo. */
let turns = 0
let spent = {}
let heard = 0

async function measure(news) {
  spent = news
  heard = performance.now()
  if (!meter.hidden) return
  meter.hidden = false
  while (performance.now() - heard < FORGOTTEN) {
    const start = performance.now()
    turns = 0
    let ticks = 0
    // Contar pede todos os quadros ao navegador: com tudo parado basta uma amostra.
    const still = repaints > STILL
    for (; performance.now() - start < (still ? 250 : 1000); ticks++) await nextFrame()
    // Parado, ou com a loading screen, o mundo não é desenhado: vale o ritmo da página, que é o das interfaces.
    const drawn = repaints > STILL || covered() || !watched ? ticks : Math.min(ticks, turns)
    show(Math.round((drawn * 1000) / (performance.now() - start)))
    if (still) await wait(1750)
  }
  meter.hidden = true
}

function show(fps) {
  const parts = [['FPS', fps]]
  if (spent.cpu != null) parts.push(['CPU', `${Math.round(spent.cpu)}%`])
  if (spent.memory_mb) parts.push(['RAM', `${(spent.memory_mb / 1024).toFixed(1)} GB`])
  meter.replaceChildren(...parts.map(([name, value]) => {
    const part = document.createElement('span')
    const label = document.createElement('b')
    label.textContent = name
    part.append(label, String(value))
    return part
  }))
}

// O mouse preso na tela, como no jogo: ele gira a câmera sem botão apertado, e os botões são só do jogo. Como no modo Game,
// só o ícone Control o prende (ui/src/GameActions.tsx): um clique na tela é só um clique.
/** Quem testa quer o mouse preso, mesmo que agora uma interface, o console ou o mapa o tenha soltado por um tempo. */
let wanted = false
/** Um pedido ao navegador está no ar. */
let asking = false
/** Antes desta hora não adianta pedir de novo: `Infinity` espera uma tecla ou um clique, sem os quais o navegador o nega. */
let again = 0
/** Uma interface está com o cursor (SetNuiFocus). */
let pointing = false
const locked = () => document.pointerLockElement === canvas
/** Se o mouse é do jogo agora: sem ninguém olhando, no mapa, no console ou numa interface, ele fica solto. */
const ours = () => watched && world !== undefined && !onMap() && !typing() && (!pointing || flying()) && !covered()

/** Prende ou solta o mouse, conforme o que está na tela. */
async function hold() {
  control.hidden = !watched || locked() || onMap() || covered()
  control.ariaPressed = String(wanted)
  if (locked() && !ours()) return letGo()
  if (!wanted || locked() || asking || performance.now() < again || !ours()) return
  asking = true
  try {
    // Sem a aceleração do Windows, como nos jogos. Nem todo navegador sabe fazer isso.
    await canvas.requestPointerLock({ unadjustedMovement: true }).catch((error) => {
      if (error.name !== 'NotSupportedError') throw error
      return canvas.requestPointerLock()
    })
  } catch (error) {
    // Por um segundo depois de um ESC o navegador nega qualquer pedido (SecurityError); depois, só os sem tecla nem clique.
    console.debug(error)
    const active = navigator.userActivation.isActive
    again = active ? performance.now() + 250 : Infinity
    // Este navegador não prende o mouse: o ícone continua lá, solto.
    if (active && error.name !== 'SecurityError') wanted = false
  } finally {
    asking = false
  }
}

/** Solta o mouse sem o jogo achar que foi o ESC. */
function letGo() {
  leaving = true
  document.exitPointerLock()
}
let leaving = false

/** Quem testa não quer mais o mouse preso, ou foi para outra janela. */
function release() {
  wanted = false
  if (locked()) letGo()
  void hold()
}

/** Uma interface ganhou ou perdeu o cursor. */
function shared(on) {
  pointing = on
  void hold()
}

const [control, hint] = ['#control', '#hint'].map((id) => document.querySelector(id))
// O teclado fica com quem estava, o jogo ou uma interface: com ele no ícone, o espaço de pular o apertaria.
control.addEventListener('mousedown', (event) => event.preventDefault())
control.addEventListener('click', () => {
  // Com uma interface aberta, ele desiste de ter o mouse de volta quando ela fechar.
  if (wanted && !ours()) return release()
  wanted = true
  again = 0
  void hold()
})
document.addEventListener('pointerlockchange', () => {
  document.body.classList.toggle('locked', locked())
  if (locked()) {
    leaving = false
    control.hidden = true
    clearTimeout(hint.timer)
    hint.hidden = false
    hint.timer = setTimeout(() => (hint.hidden = true), 5000)
    if (!ours()) letGo()
    return
  }
  hint.hidden = true
  dropButtons()
  // Ninguém aqui o soltou: foi o ESC, que o navegador guarda para si, ou outra janela. O emulador sabe qual dos dois.
  if (!leaving) tell({ type: 'escaped' })
  leaving = false
})
/** Se o mouse gira a câmera: a do jogo ou a livre, nunca a de um script. */
const steers = () => world && (view.free || world.scene.game)
document.addEventListener('mousemove', ({ movementX, movementY }) => {
  if (locked() && steers() && (movementX || movementY)) tell({ type: 'look', right: movementX * AIM, down: movementY * AIM, zoom: 1 })
})
addEventListener('keydown', ({ code, ctrlKey, altKey }) => {
  // Ctrl+Alt solta sem abrir o mapa, como no jogo de verdade (ui/src-tauri/src/lib.rs). O AltGr também chega com os dois, mas é o da direita.
  if (locked() && ctrlKey && altKey && (code === 'ControlLeft' || code === 'AltLeft')) return release()
  if (code === 'Escape') return
  again = 0
  void hold()
})

let pressed
canvas.addEventListener('pointerdown', (event) => {
  if (locked()) return
  canvas.setPointerCapture(event.pointerId)
  pressed = event
})
canvas.addEventListener('pointerup', ({ button, clientX, clientY }) => {
  if (locked() || button !== 0 || !pressed || !world || !onMap() || Math.hypot(clientX - pressed.clientX, clientY - pressed.clientY) > 4) return
  const scale = zoom * (canvas.width / WIDTH)
  const { x, y } = center ?? world
  tell({ type: 'waypoint', x: x + (clientX - canvas.width / 2) / scale, y: y - (clientY - canvas.height / 2) / scale, near: 12 / scale })
})
canvas.addEventListener('pointermove', ({ buttons, movementX, movementY }) => {
  if (!buttons || !world || locked()) return
  const fit = canvas.width / WIDTH
  if (!onMap()) {
    if (steers()) tell({ type: 'look', right: (movementX / fit) * TURN, down: (movementY / fit) * TURN, zoom: 1 })
    return
  }
  const { x, y } = center ?? world
  center = {
    x: clamp(x - movementX / (zoom * fit), EDGE.left, EDGE.right),
    y: clamp(y + movementY / (zoom * fit), EDGE.bottom, EDGE.top),
  }
  stir()
})
/** Os botões do mouse no jogo: o esquerdo atira ou bate, o direito mira (keys.ts). */
const BUTTONS = ['MouseLeft', 'MouseMiddle', 'MouseRight']
/** Sem arma de fogo, arrastar com o esquerdo é só olhar em volta: parado por tanto tempo, em ms, ou solto no lugar, ele é o do jogo. */
const STEADY = 180
/** Os botões que estão apertados e o que falta para o jogo saber de cada um. */
const holding = new Map()
canvas.addEventListener('mousedown', ({ button, clientX, clientY }) => {
  const code = BUTTONS[button]
  if (code === undefined || onMap() || view.free) return
  const held = { clientX, clientY, sent: false }
  held.send = () => {
    clearTimeout(held.timer)
    if (!held.sent) tell({ type: 'keydown', code })
    held.sent = true
  }
  holding.set(button, held)
  if (locked() || button === 2 || world?.sights) held.send()
  else held.timer = setTimeout(held.send, STEADY)
})
canvas.addEventListener('mousemove', ({ clientX, clientY }) => {
  for (const held of holding.values()) if (Math.hypot(clientX - held.clientX, clientY - held.clientY) > 4) clearTimeout(held.timer)
})
/** O mouse saiu do jogo: nenhum botão fica apertado nele. */
function dropButtons() {
  for (const [button, { sent, timer }] of holding) {
    clearTimeout(timer)
    if (sent) tell({ type: 'keyup', code: BUTTONS[button] })
  }
  holding.clear()
}
canvas.addEventListener('mouseup', ({ button, clientX, clientY }) => {
  const held = holding.get(button)
  if (!held) return
  holding.delete(button)
  clearTimeout(held.timer)
  const up = () => tell({ type: 'keyup', code: BUTTONS[button] })
  if (held.sent) return up()
  if (Math.hypot(clientX - held.clientX, clientY - held.clientY) > 4) return
  held.send()
  // Um clique dura alguns quadros, para os scripts o verem.
  setTimeout(up, 60)
})
canvas.addEventListener('wheel', (event) => {
  event.preventDefault()
  if (!onMap()) return tell({ type: 'look', right: 0, down: 0, zoom: Math.exp(event.deltaY / 800) })
  // De longe, até a ilha inteira caber.
  zoom = clamp(zoom * Math.exp(-event.deltaY / 500), wholeCity(WIDTH, HEIGHT).scale, CLOSEST)
  stir()
}, { passive: false })
// Aqui a tecla é do jogo: a barra não rola, e o Tab não passa para a NUI de ninguém. O Alt+F4 é do Windows.
addEventListener('keydown', (event) => event.altKey || typing() || event.preventDefault())
addEventListener('contextmenu', (event) => event.preventDefault())
addEventListener('resize', resize)
addEventListener('message', ({ source, data }) => {
  if (typeof data?.__solid === 'boolean' && duiSolid(source, data.__solid)) arrived()
})
resize()

// O console do F8: um comando do client deste player. Aberto, o teclado é só dele (FRAME_SCRIPT em sim/src/browser.ts).
const prompt = document.querySelector('#console')
const input = prompt.querySelector('input')
const output = prompt.querySelector('output')
const typing = () => !prompt.hidden
const history = []
/** O comando do histórico que está no campo; o tamanho dele é o que ainda está sendo escrito. */
let recalled = 0

window.__typing = typing
window.__console = (on = !typing()) => {
  if (on === typing()) return
  prompt.hidden = !on
  void hold()
  if (on) return input.focus()
  input.value = output.textContent = ''
  recalled = history.length
  // O teclado volta para a interface que um script pôs em foco, talvez a que o comando abriu; sem uma, ou voando, para o jogo.
  const focused = focusedNui()
  if (focused && !flying()) focused.element.focus()
  else input.blur()
}

function said(lines) {
  output.textContent = [...output.textContent.split('\n'), ...lines].filter((line) => line !== '').slice(-200).join('\n')
  output.scrollTop = output.scrollHeight
}

prompt.addEventListener('submit', (event) => {
  event.preventDefault()
  const line = input.value.trim()
  input.value = ''
  if (line === '') return
  if (history.at(-1) !== line) history.push(line)
  recalled = history.length
  said([`> ${line}`])
  tell({ type: 'command', line })
})
prompt.addEventListener('keydown', ({ key }) => {
  if (key === 'Escape') __console(false)
  else if (key === 'ArrowUp' || key === 'ArrowDown') {
    recalled = clamp(recalled + (key === 'ArrowUp' ? -1 : 1), 0, history.length)
    input.value = history[recalled] ?? ''
    // Depois de o navegador mover o cursor pela tecla.
    setTimeout(() => input.setSelectionRange(input.value.length, input.value.length))
  }
})
// Um clique no jogo ou numa interface tira o teclado daqui. Trocar de janela no Windows, não.
input.addEventListener('blur', () => setTimeout(() => {
  if (typing() && document.hasFocus() && document.activeElement !== input) __console(false)
}))

/** Voando, o mundo ao vivo de antes da captura, que o lê pela câmera do player. */
let live

/** Prepara a tela para uma captura, com as NUIs ou só o cenário, e depois a devolve a quem está olhando. */
window.__shoot = async (on, interfaces = true) => {
  shooting = on
  document.body.classList.toggle('shot', on)
  document.body.classList.toggle('bare', !(on ? interfaces : view.interfaces))
  // Com tudo parado, `watch` espera o mundo mudar: sem isto a captura ficaria na tela de quem está olhando.
  if (!on) {
    // A tela volta à câmera livre na hora, mesmo parada: o emulador só manda o mundo de novo quando ele muda.
    if (live !== undefined) {
      world = live
      live = undefined
      last = ''
      news++
    }
    return stir()
  }
  live = view.free ? world : undefined
  await read(true)
  const taken = world
  /** Uma leitura de `watch` que estava no ar pode trazer a câmera livre no meio da captura. */
  const retake = () => {
    if (live === undefined || world === taken) return
    live = world
    world = taken
  }
  paint(true)
  // Os quadros do mapa que faltam: sem internet eles não chegam, e a captura não espera muito por eles. As construções vêm
  // todas daqui mesmo, mas são muitas.
  await Promise.all([
    Promise.race([Promise.all([tilesSettled(), picturesSettled(), duisSettled()]), wait(1500)]),
    Promise.race([shapesSettled(), wait(6000)]),
  ])
  retake()
  paint(true)
  // A janela pode estar minimizada, e o próximo quadro demorar.
  await Promise.race([nextFrame().then(nextFrame), wait(200)])
  retake()
  return statusOf(world, world.paused ? 'Pause menu open: this is the city map' : captionOf(world.scene))
}

/** O tamanho das fotos por câmera livre: o que o agente enxerga de uma imagem, e menos para codificar. */
const [PHOTO, TALL] = [1280, 720]

/**
 * Uma foto do mundo como outra câmera o vê (sim/src/look.ts), sem HUD nem textos, desenhada fora da tela: quem está
 * olhando não vê nada mudar, só a imagem parada por um instante.
 */
window.__film = async (shot) => {
  shooting = true
  try {
    const sheet = new OffscreenCanvas(PHOTO, TALL)
    const on = sheet.getContext('2d')
    if (shot.built > 0) {
      const data = await load(`plan.json?x=${shot.x}&y=${shot.y}&feet=${shot.feet}`)
      if (data !== undefined) shot.plan = { ...JSON.parse(new TextDecoder().decode(data)), built: shot.built }
    }
    const draw = () => {
      forgetWanted()
      drawScene(on, shot, paintGround(shot.scene.camera, shot.scene.floor, CITY, tile, version, PHOTO, TALL), 1, arrived)
      settleDuis()
    }
    // O que um desenho pede (formas, peças do mapa, texturas) muda o seguinte: repete até não chegar mais nada.
    const until = performance.now() + 8000
    for (let seen = -1; seen !== version && performance.now() < until; ) {
      seen = version
      draw()
      await Promise.race([
        Promise.all([shapesSettled(), builtSettled(), tilesSettled(), picturesSettled(), duisSettled()]),
        wait(Math.max(0, until - performance.now())),
      ])
    }
    draw()
    const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return { data: btoa(text), note: captionOf(shot.scene) }
  } finally {
    shooting = false
    // A tela ao vivo volta a se desenhar, com as peças de perto dela.
    painted = ''
    stir()
  }
}
