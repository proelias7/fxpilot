// As páginas que os scripts usam como textura (CreateDui, sim/src/game/dui.ts). O navegador não deixa copiar uma página
// para o canvas: cada uma fica num iframe, torcido até cair onde o script a desenha, e continua viva sem custar um quadro.
// A de fundo sólido fica atrás do canvas, que abre um furo ali: o que está na frente dela a cobre. A de fundo transparente
// fica na frente dele, para o mundo aparecer através dela.

/** @type {Map<number, { element: HTMLIFrameElement, waiting?: unknown[], solid: boolean, places: Place[], style?: string }>} */
const pages = new Map()
/** @typedef {{ map: number[], pieces: number[][][], alpha: number, area: number, far: number, under: boolean }} Place `under`: atrás do canvas */

const FAR_AWAY = 'translate(-99999px)'

export function openDui({ id, url, width, height }) {
  const element = document.createElement('iframe')
  element.name = `dui:${id}`
  element.className = 'dui'
  element.allow = 'autoplay'
  const page = { element, waiting: [], solid: false, places: [], width, height }
  pages.set(id, page)
  settle(page)
  element.addEventListener('load', () => {
    for (const message of page.waiting ?? []) element.contentWindow.postMessage(message, '*')
    page.waiting = undefined
  })
  element.src = url
  // Depois do canvas e antes das NUIs, que ficam por cima.
  document.querySelector('canvas').after(element)
}

/** O que o simulador conta de uma página (DuiEvent). */
export function duiEvent(event) {
  if (event.do === 'open') return openDui(event)
  const page = pages.get(event.id)
  if (page === undefined) return
  const say = (message) => (page.waiting ? page.waiting.push(message) : page.element.contentWindow.postMessage(message, '*'))
  if (event.do === 'message') say(JSON.parse(event.json))
  // Quem faz o gesto é a própria página (FRAME_SCRIPT em sim/src/browser.ts): a do iframe não é a daqui.
  else if (event.do === 'mouse') say({ __mouse: event })
  else if (event.do === 'close') {
    page.element.remove()
    pages.delete(event.id)
  } else if (event.do === 'go') {
    page.waiting = []
    page.solid = false
    page.element.src = event.url
  }
}

/** A página conta se o fundo dela é sólido; true se isso muda onde ela fica. */
export function duiSolid(source, solid) {
  for (const page of pages.values()) {
    if (page.element.contentWindow !== source || page.solid === solid) continue
    page.solid = solid
    return true
  }
  return false
}

const numberOf = (image) => (image?.startsWith('dui.') ? Number(image.slice(4)) : undefined)
export const isDui = (image) => numberOf(image) !== undefined

/**
 * Mostra uma página num pedaço da tela, neste quadro.
 * @param {CanvasRenderingContext2D} g
 * @param {string} image a textura, como `Pictures.find` a chama
 * @param {readonly number[][]} corners três cantos em pontos do canvas vezes a distância, e ela: [x * w, y * w, w]
 * @param {readonly number[][]} uv onde cada um cai na página, de 0 a 1
 * @param {number} alpha
 * @param {readonly number[][]} [piece] o que aparece da página, em uv; sem ele, só o triângulo dos três cantos
 * @param {boolean} [cut] quem chama já abriu o furo dela no canvas: ela fica atrás dele, qualquer que seja o fundo
 */
export function showDui(g, image, corners, uv, alpha, piece = uv, cut = false) {
  const page = pages.get(numberOf(image))
  if (page === undefined) return
  const [[u1, v1], [u2, v2], [u3, v3]] = uv
  const size = u1 * (v2 - v3) - v1 * (u2 - u3) + (u2 * v3 - u3 * v2)
  if (Math.abs(size) < 1e-9) return
  // O plano da página no espaço da câmera: os três cantos dizem para onde vai qualquer ponto dela.
  const back = [v2 - v3, u3 - u2, u2 * v3 - u3 * v2, v3 - v1, u1 - u3, u3 * v1 - u1 * v3, v1 - v2, u2 - u1, u1 * v2 - u2 * v1].map((value) => value / size)
  const map = []
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) map.push(corners[0][row] * back[column] + corners[1][row] * back[3 + column] + corners[2][row] * back[6 + column])
  const put = ([u, v]) => {
    const w = map[6] * u + map[7] * v + map[8]
    return [(map[0] * u + map[1] * v + map[2]) / w, (map[3] * u + map[4] * v + map[5]) / w, w]
  }
  const points = piece.map(put)
  const behind = points.some(([, , w]) => w <= 0)
  // De perto, um canto pode estar atrás da câmera: o navegador corta a página ali, mas o furo daqui não sairia certo.
  if (behind && !cut) return
  const area = behind ? Infinity : Math.abs(points.reduce((sum, [x, y], i) => sum + x * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * y, 0)) / 2
  // Os triângulos de um retângulo caem no mesmo plano: são a mesma vista da página.
  const scale = Math.max(...map.map(Math.abs))
  let place = page.places.find((other) => other.map.every((value, i) => Math.abs(value - map[i]) < scale * 1e-4))
  if (place === undefined) page.places.push((place = { map, pieces: [], alpha, area: 0, far: put([0.5, 0.5])[2], under: cut || page.solid }))
  const same = (a, b) => a.length === b.length && a.every((p) => b.some((q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) < 1e-4))
  // Alguns scripts desenham os dois lados de cada triângulo.
  if (place.pieces.some((other) => same(other, piece))) return
  place.pieces.push(piece)
  place.area += area
  if (cut || !page.solid) return
  g.save()
  g.globalCompositeOperation = 'destination-out'
  g.globalAlpha = alpha
  g.fillStyle = g.strokeStyle = '#000'
  g.beginPath()
  for (const [x, y] of points) g.lineTo(x, y)
  g.closePath()
  g.fill()
  // Fecha a fresta do antialiasing entre dois triângulos vizinhos.
  if (alpha === 1 && piece.length === 3) g.stroke()
  g.restore()
}

/** Põe cada página onde o quadro que acabou a mostrou, e tira da vista as que ele não mostrou. */
export function settleDuis() {
  // De duas no mesmo lugar, a mais perto fica por cima.
  const depths = [...pages.values()].flatMap(({ places }) => places.map(({ far }) => far)).sort((a, b) => a - b)
  for (const page of pages.values()) {
    // Um iframe só está num lugar: vale o maior.
    const place = page.places.reduce((best, each) => (best === undefined || each.area > best.area ? each : best), undefined)
    page.places = []
    settle(page, place, place && depths.indexOf(place.far))
  }
}

function settle(page, place, rank) {
  const style = `width:${page.width}px;height:${page.height}px;${place === undefined ? `transform:${FAR_AWAY}` : styleOf(page, place, rank)}`
  if (style !== page.style) page.element.style.cssText = page.style = style
}

function styleOf({ width, height }, { map: [a, b, c, d, e, f, p, q, r], pieces, alpha, under }, rank) {
  const matrix = [a / width, d / width, 0, p / width, b / height, e / height, 0, q / height, 0, 0, 1, 0, c, f, 0, r].map((value) => value.toPrecision(9))
  const rules = [`transform:matrix3d(${matrix.join()})`, `z-index:${under ? -1 - rank : 0}`]
  // Atrás do canvas é o furo que recorta.
  if (!under) {
    if (alpha < 1) rules.push(`opacity:${alpha.toFixed(3)}`)
    const covered = pieces.reduce((sum, piece) => sum + Math.abs(piece.reduce((s, [u, v], i) => s + u * piece[(i + 1) % piece.length][1] - piece[(i + 1) % piece.length][0] * v, 0)) / 2, 0)
    if (covered < 0.999) rules.push(`clip-path:path("${pieces.map((piece) => `M${piece.map(([u, v]) => `${(u * width).toFixed(1)} ${(v * height).toFixed(1)}`).join('L')}Z`).join('')}")`)
  }
  return rules.join(';')
}

/** Espera as páginas que estão abrindo, para uma captura. */
export async function duisSettled() {
  while ([...pages.values()].some(({ waiting }) => waiting !== undefined)) await new Promise((done) => setTimeout(done, 20))
}
