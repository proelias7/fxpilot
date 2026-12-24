// A página raiz da NUI simulada: um iframe por resource, como no FiveM, sobre o mundo em volta do player. É a tela
// que a janela do fxpilot mostra e em que o agente clica: o mouse e o teclado chegam direto a ela.

import { paintGround } from './ground.js'
import { CITY, drawHud, drawStatus, drawWorld, wholeCity } from './plan.js'
import { captionOf, drawScene } from './scene.js'
import { cityPixels, cityTile, forgetWanted, tilesSettled } from './tiles.js'

/** O tamanho da tela para as NUIs, o mesmo de SCREEN em sim/src/drawn.ts. */
const WIDTH = 1920
const HEIGHT = 1080
/** Pixels por metro numa tela de 1920: ao entrar, a vista tem uns 100 m de largura. */
const START = 20
const CLOSEST = 80
/** A do mapa do menu de pausa: uns 3 km de largura. */
const PAUSED = 0.6
/** Graus que a câmera gira por pixel arrastado. */
const TURN = 0.2
/** Até onde o meio da vista vai ao arrastar: a ilha e Cayo Perico. */
const EDGE = { left: -4500, right: 6000, bottom: -6500, top: 8000 }
/**
 * O mínimo, em ms, entre um quadro e o próximo (browser.ts): uns 60 por segundo com alguém olhando. Sem ninguém o mundo
 * não é desenhado, e as NUIs vão a 30, que é o que as animações delas precisam para durar o mesmo tempo.
 */
const [SEEN, UNSEEN] = [12.5, 29]
/** Quantos quadros o mundo fica parado até sair com o chão nítido, que custa quatro vezes mais, e até ser lido menos vezes. */
const [SHARP, STILL] = [8, 60]

const canvas = document.querySelector('canvas')
const g = canvas.getContext('2d')
const frames = new Map()
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const nextFrame = () => new Promise((done) => requestAnimationFrame(done))
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

/** O que a janela do fxpilot escolheu ver: `follow` é a câmera do player. As capturas do agente mostram sempre ela e as NUIs. */
const view = { interfaces: true, follow: true }
/** O ponto no meio do mapa; sem um, ele acompanha o player. */
let center
let zoom = START
/** Pixels da tela por pixel de CSS na janela do fxpilot, para os textos do mundo. */
let ratio = 1
let world
let plan
/** O mundo como veio, para não desenhar de novo o que não mudou. */
let last = ''
let painted = ''
let repaints = 0
let watched = false
let shooting = false
/** Muda quando chega um quadro do mapa. */
let version = 0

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
    else if (event.type === 'watch') watch(event.on)
    else if (event.type === 'view') change(event)
    else if (event.type === 'player') document.body.dataset.player = event.number
    else if (frame === undefined) continue
    else if (event.type === 'destroy') {
      frame.element.remove()
      frames.delete(event.name)
    } else if (event.type === 'message') {
      if (frame.waiting) frame.waiting.push(event.json)
      else frame.element.contentWindow.postMessage(JSON.parse(event.json), '*')
    } else if (event.type === 'focus') {
      frame.element.classList.toggle('focused', event.focused)
      if (event.focused) {
        // Por z-index: mover o iframe no documento o recarregaria.
        for (const other of frames.values()) other.element.style.zIndex = other === frame ? '1' : ''
        frame.element.focus()
      } else if (document.activeElement === frame.element) {
        // O teclado volta a ser do jogo.
        frame.element.blur()
        window.focus()
      }
    } else if (event.type === 'zIndex') frame.element.style.zIndex = String(event.zIndex)
  }
}

function create({ name, url }) {
  frames.get(name)?.element.remove()
  const element = document.createElement('iframe')
  element.name = name
  element.allow = 'autoplay; clipboard-read; clipboard-write'
  const created = { element, waiting: [] }
  frames.set(name, created)
  // No jogo a página já carregou quando os scripts falam com ela; aqui a mensagem espera.
  element.addEventListener('load', () => {
    for (const json of created.waiting ?? []) element.contentWindow.postMessage(JSON.parse(json), '*')
    created.waiting = undefined
  })
  element.src = url
  document.body.append(element)
}

const tile = (x, y, z) => cityTile(x, y, z, () => version++)
const pixels = (x, y, z) => cityPixels(x, y, z, () => version++)

/** Lê o mundo como se vê pela câmera ou, com o norte para cima, no mapa. */
async function read(camera) {
  const known = plan ? `&known=${plan.at.join()}` : ''
  const paused = world?.paused ?? false
  last = await (await fetch(`world.json?scale=${zoom.toFixed(2)}${known}${camera ? '' : '&above'}`)).text()
  world = JSON.parse(last)
  // As paredes só vêm de novo quando o player se afasta delas.
  world.plan = plan = world.plan ?? plan
  if (world.paused === paused) return
  center = undefined
  zoom = world.paused ? PAUSED : START
  // Fechar o menu volta para o player, mesmo que antes dele se visse o mapa.
  if (!world.paused && !view.follow) change({ follow: true })
}

/** Desenha o último mundo lido. `shot`: para uma captura, que não depende de como a janela está. */
function paint(shot) {
  const filmed = !world.paused && (shot || view.follow)
  const key = [last, version, canvas.width, canvas.height, shot, zoom, ratio, filmed, center?.x, center?.y, view.interfaces].join()
  repaints = key === painted ? repaints + 1 : 0
  painted = key
  if (!shot && repaints > 0 && repaints !== SHARP) return
  const fit = canvas.width / WIDTH
  const text = shot ? 1 : ratio
  forgetWanted()
  if (filmed) drawScene(g, world, paintGround(world.scene.camera, world.scene.floor, CITY, pixels, version, shot || repaints > 0), text)
  else drawWorld(g, world, zoom * fit, center ?? world, tile, text)
  if (shot || view.interfaces) drawHud(g, world, { x: 0, y: 0, width: canvas.width, height: canvas.height })
  if (shot) drawStatus(g, world, world.paused ? 'Pause menu open: this is the city map' : captionOf(world.scene))
  // A câmera é do script: o mouse não a gira.
  canvas.classList.toggle('still', filmed && !world.scene.game)
}

async function watch(on) {
  if (watched === on) return
  watched = on
  window.__pace = on ? SEEN : UNSEEN
  while (watched) {
    if (!shooting) {
      try {
        await read(!onMap())
        if (!shooting) paint(false)
      } catch (error) {
        // O simulador está saindo.
        console.debug(error)
        await wait(500)
      }
    }
    if (repaints > STILL) await wait(20)
    await nextFrame()
  }
}

/** Uma escolha dos botões da janela. */
function change({ interfaces, follow, city, ratio: scale }) {
  if (scale > 0) document.body.style.setProperty('--ratio', String((ratio = scale)))
  if (interfaces !== undefined) view.interfaces = interfaces
  if (follow !== undefined) {
    view.follow = follow
    center = undefined
    // Voltando da cidade inteira, o player seria só um ponto.
    if (zoom < 2) zoom = START
  }
  if (city) {
    view.follow = false
    ;({ scale: zoom, ...center } = wholeCity(WIDTH, HEIGHT))
  }
  document.body.classList.toggle('bare', !view.interfaces)
  tell({ type: 'view', view })
}

let pressed
canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId)
  pressed = event
})
canvas.addEventListener('pointerup', ({ button, clientX, clientY }) => {
  if (button !== 0 || !pressed || !world || !onMap() || Math.hypot(clientX - pressed.clientX, clientY - pressed.clientY) > 4) return
  const scale = zoom * (canvas.width / WIDTH)
  const { x, y } = center ?? world
  tell({ type: 'waypoint', x: x + (clientX - canvas.width / 2) / scale, y: y - (clientY - canvas.height / 2) / scale, near: 12 / scale })
})
canvas.addEventListener('pointermove', ({ buttons, movementX, movementY }) => {
  if (!buttons || !world) return
  const fit = canvas.width / WIDTH
  if (!onMap()) {
    if (world.scene.game) tell({ type: 'look', right: (movementX / fit) * TURN, down: (movementY / fit) * TURN, zoom: 1 })
    return
  }
  const { x, y } = center ?? world
  center = {
    x: clamp(x - movementX / (zoom * fit), EDGE.left, EDGE.right),
    y: clamp(y + movementY / (zoom * fit), EDGE.bottom, EDGE.top),
  }
})
canvas.addEventListener('wheel', (event) => {
  event.preventDefault()
  if (!onMap()) return tell({ type: 'look', right: 0, down: 0, zoom: Math.exp(event.deltaY / 800) })
  // De longe, até a ilha inteira caber.
  zoom = clamp(zoom * Math.exp(-event.deltaY / 500), wholeCity(WIDTH, HEIGHT).scale, CLOSEST)
}, { passive: false })
// Aqui a tecla é do jogo: a barra não rola, e o Tab não passa para a NUI de ninguém. O Alt+F4 é do Windows.
addEventListener('keydown', (event) => event.altKey || event.preventDefault())
addEventListener('contextmenu', (event) => event.preventDefault())
addEventListener('resize', resize)
resize()

/** Prepara a tela para uma captura, e depois a devolve a quem está olhando. */
window.__shoot = async (on) => {
  shooting = on
  document.body.classList.toggle('shot', on)
  document.body.classList.toggle('bare', !on && !view.interfaces)
  if (!on) return
  await read(true)
  paint(true)
  // Os quadros do mapa que faltam: sem internet eles não chegam, e a captura não espera muito por eles.
  await Promise.race([tilesSettled(), wait(1500)])
  paint(true)
  // A janela pode estar minimizada, e o próximo quadro demorar.
  await Promise.race([nextFrame().then(nextFrame), wait(200)])
}

/** JPEG do cenário, sem as NUIs. */
window.__picture = async () => {
  await window.__shoot(true)
  try {
    return canvas.toDataURL('image/jpeg', 0.8)
  } finally {
    await window.__shoot(false)
  }
}
