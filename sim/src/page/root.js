// A página raiz da NUI simulada: um iframe por resource, como no FiveM, sobre a planta do mundo.

const canvas = document.querySelector('canvas')
const frames = new Map()

function __sim(events) {
  for (const event of events) {
    const frame = frames.get(event.name)
    if (event.type === 'create') {
      frame?.element.remove()
      const element = document.createElement('iframe')
      element.name = event.name
      element.allow = 'autoplay; clipboard-read; clipboard-write'
      const created = { element, waiting: [] }
      frames.set(event.name, created)
      // No jogo a página já carregou quando os scripts falam com ela; aqui a mensagem espera.
      element.addEventListener('load', () => {
        for (const json of created.waiting ?? []) element.contentWindow.postMessage(JSON.parse(json), '*')
        created.waiting = undefined
      })
      element.src = event.url
      document.body.append(element)
    } else if (frame === undefined) {
      continue
    } else if (event.type === 'destroy') {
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
      }
    } else if (event.type === 'zIndex') frame.element.style.zIndex = String(event.zIndex)
  }
}

async function draw() {
  const world = await (await fetch('world.json')).json()
  const g = canvas.getContext('2d')
  const screen = { x: 0, y: 0, width: canvas.width, height: canvas.height }
  // A câmera de um script mostra o personagem (ou o carro) dela no lugar da vista de cima.
  if (world.scene) drawScene(g, world.scene, screen)
  else drawWorld(g, world, world.scale)
  drawHud(g, world, screen)
  drawStatus(g, world)
}

/** JPEG do cenário, sem a NUI. */
async function __picture() {
  await draw()
  return canvas.toDataURL('image/jpeg', 0.8)
}

/** Põe a planta atrás das NUIs, ou tira: ela só aparece nas capturas. */
async function __scene(on) {
  if (on) await draw()
  canvas.hidden = !on
  // Sem janela o próximo quadro pode demorar: não espera para sempre por ele.
  await Promise.race([new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))), new Promise((done) => setTimeout(done, 200))])
}
