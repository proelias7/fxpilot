// As formas que DrawMarker desenha. O jogo não as entrega a ninguém, então aqui são refeitas: do tamanho, da cor e da
// posição que o script pediu, com um traço parecido. Com uma textura do script, a imagem dela no lugar da forma.
import { isDui, showDui } from './duis.js'
import { drawTriangle, pictureOf, tinted } from './pictures.js'

/**
 * @typedef {{ type: number, x: number, y: number, z: number, w: number, l: number, h: number, heading: number, tilt?: [number, number], aim?: [number, number, number],
 *   color: readonly [number, number, number, number], bob?: true, face?: true, spin?: true, image?: string }} Marker
 * @typedef {[number, number, number]} Point
 * @typedef {[number, number][]} Flat
 */

const TURN = Math.PI * 2
/** Subida e descida de quem balança, em metros e voltas por segundo, e as voltas de quem gira. */
const [BOB, SWAY, SPIN] = [0.1, 0.8, 0.35]
/** Até onde um marker aparece, em metros: os de corrida se veem de longe. */
const SIGHT = 300

// Cada forma é uma soma de polígonos no sentido anti-horário, de -0.5 a 0.5: juntos num traço só, não somam transparência.

/** @returns {Flat} */
const poly = (...points) => {
  const area = points.reduce((sum, [x, y], i) => sum + x * points[(i + 1) % points.length][1] - y * points[(i + 1) % points.length][0], 0)
  return area < 0 ? points.reverse() : points
}
const arc = (x, y, rx, ry, from, to, steps = 14) =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const angle = ((from + ((to - from) * i) / steps) * Math.PI) / 180
    return [x + Math.cos(angle) * rx, y + Math.sin(angle) * ry]
  })
const disc = (x, y, r, ry = r) => poly(...arc(x, y, r, ry, 0, 360, 20).slice(1))
/** Uma faixa entre dois raios, inteira ou só de um ângulo a outro. */
const band = (x, y, outer, inner, from = 0, to = 360) => {
  const steps = Math.ceil(Math.abs(to - from) / 11)
  const [out, into] = [outer, inner].map((r) => arc(x, y, r, r, from, to, steps))
  return out.slice(1).map((point, i) => poly(out[i], point, into[i + 1], into[i]))
}
/** Uma linha grossa de cantos redondos. */
const stroke = (points, width) => [
  ...points.map(([x, y]) => disc(x, y, width / 2)),
  ...points.slice(1).map(([x, y], i) => {
    const [px, py] = points[i]
    const long = Math.hypot(x - px, y - py) || 1
    const [nx, ny] = [((y - py) / long) * (width / 2), ((px - x) / long) * (width / 2)]
    return poly([px + nx, py + ny], [px - nx, py - ny], [x - nx, y - ny], [x + nx, y + ny])
  }),
]
const chevron = (top, drop, thick) => [poly([0, top], [-0.5, top - drop], [-0.5, top - drop - thick], [0, top - thick], [0.5, top - drop - thick], [0.5, top - drop])]
const checks = (inside) => {
  const cells = []
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    const [x, y] = [i / 8 - 0.5, j / 8 - 0.5]
    if ((i + j) % 2 === 0 && inside(x + 1 / 16, y + 1 / 16)) cells.push(poly([x, y], [x + 1 / 8, y], [x + 1 / 8, y + 1 / 8], [x, y + 1 / 8]))
  }
  return cells
}
const arrow = (x, y, angle, size) => {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)]
  return poly(...[[size, 0], [-size * 0.6, size * 0.8], [-size * 0.6, -size * 0.8]].map(([a, b]) => [x + a * cos - b * sin, y + a * sin + b * cos]))
}

const FAT = 0.15
const DIGITS = [
  stroke(arc(0, 0, 0.24, 0.42, 0, 360, 24), FAT),
  stroke([[-0.16, 0.24], [0.04, 0.42], [0.04, -0.42]], FAT),
  stroke([...arc(0, 0.19, 0.23, 0.23, 165, -35), [-0.24, -0.42], [0.25, -0.42]], FAT),
  stroke([...arc(-0.02, 0.21, 0.23, 0.21, 150, -90), ...arc(-0.02, -0.21, 0.26, 0.21, 90, -150)], FAT),
  stroke([[0.12, -0.42], [0.12, 0.42], [-0.27, -0.16], [0.28, -0.16]], FAT),
  stroke([[0.22, 0.42], [-0.18, 0.42], [-0.22, 0.03], ...arc(-0.01, -0.16, 0.25, 0.26, 130, -150)], FAT),
  stroke([[0.14, 0.42], [-0.15, 0.08], ...arc(0, -0.17, 0.24, 0.25, 160, -200, 22)], FAT),
  stroke([[-0.25, 0.42], [0.25, 0.42], [-0.08, -0.42]], FAT),
  [...stroke(arc(0, 0.22, 0.2, 0.2, 0, 360, 20), FAT), ...stroke(arc(0, -0.19, 0.25, 0.23, 0, 360, 20), FAT)],
  stroke([[-0.14, -0.42], [0.15, -0.08], ...arc(0, 0.17, 0.24, 0.25, -20, 340, 22)], FAT),
]
/** Um avião visto de cima, com o bico para a frente. */
const PLANE = [
  poly([0, 0.5], [0.05, 0.38], [0.06, -0.38], [0, -0.45], [-0.06, -0.38], [-0.05, 0.38]),
  poly([0, 0.14], [0.5, -0.1], [0.5, -0.17], [0, -0.06], [-0.5, -0.17], [-0.5, -0.1]),
  poly([0, -0.3], [0.19, -0.42], [0.19, -0.47], [0, -0.42], [-0.19, -0.47], [-0.19, -0.42]),
]
const CYCLE = [...band(-0.29, -0.14, 0.2, 0.15), ...band(0.29, -0.14, 0.2, 0.15)]
/** Um disco com o crânio alado dos motoqueiros, bem por alto. */
const SKULL = [...band(0, 0, 0.5, 0.44), disc(0, 0.06, 0.2, 0.22), poly([-0.12, -0.08], [0.12, -0.08], [0.09, -0.28], [-0.09, -0.28]), ...[1, -1].map((side) => poly([side * 0.18, 0.12], [side * 0.42, 0.2], [side * 0.38, 0], [side * 0.18, -0.04]))]

/** As formas em pé, de frente para quem olha para o norte: para a direita e para cima. */
const STANDING = {
  2: chevron(0.5, 0.5, 0.5),
  3: chevron(0.42, 0.55, 0.22),
  4: checks(() => true),
  5: checks((x, y) => Math.hypot(x, y) < 0.5),
  6: band(0, 0, 0.5, 0.44),
  ...Object.fromEntries(DIGITS.map((digit, i) => [10 + i, digit])),
  20: chevron(0.32, 0.4, 0.24),
  21: [...chevron(0.48, 0.36, 0.2), ...chevron(0.1, 0.36, 0.2)],
  22: [...chevron(0.5, 0.28, 0.15), ...chevron(0.22, 0.28, 0.15), ...chevron(-0.06, 0.28, 0.15)],
  24: [...band(0, 0, 0.42, 0.28, 60, 360), arrow(0.35, 0.08, 90, 0.17)],
  29: [...stroke([...arc(0, 0.17, 0.2, 0.17, 20, 270), ...arc(0, -0.17, 0.2, 0.17, 90, -160)], 0.11), ...stroke([[0, 0.46], [0, -0.46]], 0.07)],
  30: [0.28, 0, -0.28].map((y) => poly([-0.42, y - 0.08], [0.42, y - 0.08], [0.42, y + 0.08], [-0.42, y + 0.08])),
  31: [poly([-0.42, 0.5], [-0.17, 0.27], [0.17, 0.27], [0.42, 0.5], [0.38, 0.02], [0.12, -0.42], [0, -0.5], [-0.12, -0.42], [-0.38, 0.02])],
  32: [...stroke([...arc(0, 0.22, 0.2, 0.2, 170, -45), [0, -0.05], [0, -0.17]], 0.13), disc(0, -0.39, 0.09)],
  33: PLANE,
  34: [disc(0.08, 0, 0.24, 0.17), poly([0, 0.08], [-0.46, 0.07], [-0.46, 0], [0, -0.06]), poly([-0.5, 0.18], [-0.42, 0.18], [-0.42, -0.02], [-0.5, -0.02]), ...stroke([[-0.32, 0.3], [0.46, 0.3]], 0.05), ...stroke([[0.07, 0.28], [0.07, 0.12]], 0.05), ...stroke([[-0.16, -0.27], [0.3, -0.27]], 0.05), ...stroke([[-0.02, -0.12], [-0.05, -0.26]], 0.04), ...stroke([[0.18, -0.12], [0.2, -0.26]], 0.04)],
  35: [poly([-0.5, -0.04], [0.5, -0.04], [0.34, -0.3], [-0.38, -0.3]), poly([-0.28, 0], [0.18, 0], [0.04, 0.22], [-0.28, 0.22])],
  36: [poly([-0.5, -0.12], [0.5, -0.12], [0.5, 0.03], [0.34, 0.08], [-0.44, 0.08], [-0.5, 0.02]), poly([-0.36, 0.08], [0.28, 0.08], [0.1, 0.27], [-0.22, 0.27]), disc(-0.28, -0.13, 0.11), disc(0.28, -0.13, 0.11)],
  37: [...CYCLE, poly([-0.3, -0.12], [-0.16, 0.12], [0.16, 0.12], [0.1, -0.16]), ...stroke([[0.29, -0.14], [0.14, 0.24], [0.04, 0.26]], 0.05), ...stroke([[-0.34, 0.14], [-0.08, 0.12]], 0.07)],
  38: [...CYCLE, ...stroke([[-0.29, -0.14], [-0.1, 0.14], [0.17, 0.14], [-0.03, -0.14], [-0.29, -0.14]], 0.045), ...stroke([[-0.03, -0.14], [-0.13, 0.22]], 0.045), ...stroke([[-0.2, 0.22], [-0.06, 0.22]], 0.05), ...stroke([[0.29, -0.14], [0.15, 0.26], [0.26, 0.28]], 0.045)],
  39: [poly([-0.5, -0.14], [0.16, -0.14], [0.16, 0.28], [-0.5, 0.28]), poly([0.2, -0.14], [0.5, -0.14], [0.5, 0.04], [0.38, 0.2], [0.2, 0.2]), disc(-0.34, -0.17, 0.1), disc(-0.08, -0.17, 0.1), disc(0.34, -0.17, 0.1)],
  40: [poly(...arc(0, 0.1, 0.48, 0.38, 0, 180, 18)), ...stroke([[-0.44, 0.1], [0, -0.32], [0.44, 0.1]], 0.03), ...stroke([[-0.16, 0.1], [0, -0.32], [0.16, 0.1]], 0.03), disc(0, -0.38, 0.08)],
  41: [...[-1, 1].flatMap((side) => [disc(side * 0.22, 0.28, 0.14), poly([side * 0.08, 0.28], [side * 0.36, 0.28], [side * 0.36, -0.2], [side * 0.08, -0.2]), poly([side * 0.12, -0.24], [side * 0.32, -0.24], [side * 0.22, -0.48])]), poly([-0.1, 0.12], [0.1, 0.12], [0.1, -0.06], [-0.1, -0.06])],
  42: [...band(0, 0, 0.38, 0.1), ...Array.from({ length: 12 }, (_, i) => {
    const at = (r, step) => [Math.cos(((i + step) / 12) * TURN) * r, Math.sin(((i + step) / 12) * TURN) * r]
    return poly(at(0.37, 0), at(0.5, 0.15), at(0.37, 0.9))
  })],
}
/** As deitadas: para a direita e para a frente. */
const LYING = {
  7: PLANE,
  8: SKULL,
  9: SKULL,
  23: band(0, 0, 0.5, 0.34),
  25: band(0, 0, 0.5, 0.455),
  26: [...band(0, 0, 0.42, 0.38), arrow(0, 0.44, 90, 0.07)],
  27: [0, 90, 180, 270].flatMap((from) => [...band(0, 0, 0.47, 0.4, from + 8, from + 74), arrow(Math.cos(((from + 78) / 360) * TURN) * 0.435, Math.sin(((from + 78) / 360) * TURN) * 0.435, from + 168, 0.06)]),
}
/** Os que têm volume: quantos lados, o raio embaixo e em cima, de onde a onde na altura, e se somem para cima. */
const SOLID = {
  0: { sides: 24, radii: [0, 0.5], from: -0.5, to: 0.5 },
  1: { sides: 32, radii: [0.5, 0.5], from: 0, to: 1, fades: true },
  43: { sides: 4, radii: [Math.SQRT1_2, Math.SQRT1_2], from: 0, to: 1, fades: true },
}
/** Dos que têm espessura, quanto dela para cada lado. */
const THICK = { 2: 0.16, 3: 0.06 }
/** O quanto um marker que some para cima ainda se vê a cada altura dele, da base ao topo. */
const FADE = [0, 0.25, 0.5, 0.75, 1].map((part) => [part, 0.12 + 0.78 * (1 - part) ** 1.6])
/** Pixels de contorno por lado de um cilindro: de longe ele tem menos lados. */
const EDGE = 12

/** De um ponto da forma, já no tamanho dela, ao mundo: os giros na ordem do jogo, primeiro y, depois x e por fim z. */
function placed({ x, y, z, heading, tilt = [0, 0], aim, bob, face, spin }, camera, now) {
  let [rx, ry, rz] = [tilt[0], tilt[1], heading].map((angle) => (angle * Math.PI) / 180)
  if (aim) [rx, rz] = [Math.atan2(aim[2], Math.hypot(aim[0], aim[1])), Math.atan2(-aim[0], aim[1])]
  if (face) rz = Math.atan2(camera.x - x, y - camera.y)
  if (spin) rz += now * SPIN * TURN
  if (bob) z += Math.sin(now * SWAY * TURN) * BOB
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(rx), Math.sin(rx), Math.cos(ry), Math.sin(ry), Math.cos(rz), Math.sin(rz)]
  return (a, b, c) => {
    const [across, up] = [a * cy + c * sy, c * cy - a * sy]
    const [ahead, rise] = [b * cx - up * sx, b * sx + up * cx]
    return [x + across * cz - ahead * sz, y + across * sz + ahead * cz, z + rise]
  }
}

/** Se um marker muda de um quadro para o outro sem o script mexer nele. */
export const moves = ({ bob, spin }) => bob === true || spin === true

/**
 * Os markers como camadas da cena, cada uma com a distância dela: quem está dentro de um cilindro fica entre o fundo e a frente.
 * @param {CanvasRenderingContext2D} g
 * @param {Marker[]} markers
 * @param {{ camera: { x: number, y: number, z: number }, floor: number, zoom: number, see: (x: number, y: number, z: number) => Point, put: (seen: Point) => [number, number],
 *   lens: (seen: Point) => Point, nearest: number,
 *   arrived: () => void }} view `zoom` são pixels da tela por metro a um metro da câmera, e `arrived` avisa que uma textura chegou
 * @returns {{ far: number, near: number, draw: () => void }[]} `near` é a distância do ponto mais perto da câmera
 */
export function markerLayers(g, markers, { camera, floor, zoom, see, put, lens, nearest, arrived }) {
  const now = performance.now() / 1000
  const { width, height } = g.canvas
  /**
   * Pinta polígonos do mundo num traço só, sem o que está atrás da câmera. Com `shades`, a opacidade muda entre dois
   * pontos da tela.
   */
  const fill = (polygons, [r, green, b, a], light = 1, opacity = 1, shades) => {
    g.beginPath()
    for (const points of polygons) {
      const seen = points.map((point) => see(...point))
      let corners = 0
      seen.forEach((p, i) => {
        const q = seen[(i + 1) % seen.length]
        const add = (point) => g[corners++ === 0 ? 'moveTo' : 'lineTo'](...put(point))
        if (p[2] >= nearest) add(p)
        if (p[2] >= nearest === q[2] >= nearest) return
        const k = (p[2] - nearest) / (p[2] - q[2])
        add(p.map((value, axis) => value + (q[axis] - value) * k))
      })
      if (corners > 0) g.closePath()
    }
    const tone = (opacity) => `rgba(${Math.round(r * light)},${Math.round(green * light)},${Math.round(b * light)},${((a / 255) * opacity).toFixed(3)})`
    if (shades === undefined) g.fillStyle = tone(opacity)
    else {
      const [from, to, stops] = shades
      const gradient = g.createLinearGradient(...from, ...to)
      for (const [part, opacity] of stops) gradient.addColorStop(part, tone(opacity))
      g.fillStyle = gradient
    }
    g.fill()
  }
  /** Os lados de um sólido virados para a câmera, ou os outros. */
  const facing = (quads, front) =>
    quads.filter(([p, , q, s]) => {
      // De baixo para cima e em volta: o produto das duas arestas aponta para fora.
      const [e, f] = [q.map((v, i) => v - s[i]), s.map((v, i) => v - p[i])]
      const out = (e[1] * f[2] - e[2] * f[1]) * (camera.x - s[0]) + (e[2] * f[0] - e[0] * f[2]) * (camera.y - s[1]) + (e[0] * f[1] - e[1] * f[0]) * (camera.z - s[2])
      return out > 0 === front
    })

  const layers = []
  for (const marker of markers) {
    const { type, x, y, z, w, l, h, color } = marker
    // O tamanho é o diâmetro, menos no da esfera, em que é o raio.
    const reach = Math.max(w, l, h) * (type === 28 ? 1 : 0.75)
    const [right, up, far] = see(x, y, z)
    const add = (...parts) => layers.push(...parts.map((part) => ({ ...part, near: far - reach })))
    if (color[3] === 0 || far + reach < nearest || far - reach > SIGHT) continue
    // Fora da tela, para os lados ou para cima; bem de perto não dá para dizer.
    const pixels = zoom / Math.max(far, nearest)
    if (far > reach * 2 && ((Math.abs(right) - reach * 1.5) * pixels > width / 2 || (Math.abs(up) - reach * 1.5) * pixels > height / 2)) continue
    if (type === 28) {
      add({ far: far - reach, draw: () => sphere(g, marker, see(x, y, z), camera, put) })
      continue
    }
    const at = placed(marker, camera, now)
    const page = isDui(marker.image)
    const image = page ? undefined : pictureOf(marker.image, arrived)
    if (page || image !== undefined) {
      const draw = page
        ? () => {
            const seen = [[0, 0], [1, 0], [0, 1]].map(([u, v]) => see(...cornerOf(marker, at, u, v)))
            if (seen.every((p) => p[2] >= nearest)) showDui(g, marker.image, seen.map(lens), [[0, 0], [1, 0], [0, 1]], color[3] / 255, [[0, 0], [1, 0], [1, 1], [0, 1]])
          }
        : () => picture(g, image, marker, at, see, put, nearest)
      add({ far: h === 0 && Math.abs(z - floor) < 0.5 ? SIGHT + far : far, draw })
      continue
    }
    const solid = SOLID[type]
    if (solid) {
      const { radii, from, to, fades } = solid
      const sides = solid.sides <= 4 ? solid.sides : Math.max(10, Math.min(solid.sides, Math.ceil((Math.max(w, l) * pixels * Math.PI) / EDGE)))
      const ring = (part) => Array.from({ length: sides }, (_, i) => {
        const [angle, r] = [((i + 0.5) / sides) * TURN, radii[0] + (radii[1] - radii[0]) * part]
        return at(Math.cos(angle) * r * w, Math.sin(angle) * r * l, (from + (to - from) * part) * h)
      })
      const [low, high] = [ring(0), ring(1)]
      const walls = low.map((from, i) => [from, low[(i + 1) % sides], high[(i + 1) % sides], high[i]])
      const paint = (front) => () => {
        // Um degradê só, da base ao topo como se veem: por faixas, cada marker custaria centenas de polígonos.
        const ends = fades && [from, to].map((part) => see(...at(0, 0, part * h)))
        const shades = ends && ends.every((end) => end[2] >= nearest) ? FADE : undefined
        fill(facing(walls, front), color, front || fades ? 1 : 0.8, fades ? 0.5 : 0.9, shades && [...ends.map(put), shades])
      }
      const side = Math.max(w, l) / 2
      add({ far: far + side, draw: paint(false) }, { far: far - side, draw: paint(true) })
      // A tampa do cone, que é o lado de cima.
      if (!fades) add({ far: far - side * 0.9, draw: () => camera.z > high[0][2] && fill([high], color, 0.9, 0.9) })
      continue
    }
    const lying = LYING[type]
    if (lying) {
      // Rente ao chão, fica debaixo de quem pisa nele.
      const low = Math.abs(z - floor) < 0.5
      add({ far: low ? SIGHT + far : far, draw: () => fill(lying.map((points) => points.map(([a, b]) => at(a * w, b * l, 0))), color) })
      continue
    }
    const shape = STANDING[type] ?? STANDING[2]
    const thick = (THICK[type] ?? 0) * l
    const sheet = (b) => shape.map((points) => points.map(([a, c]) => at(a * w, b, c * h)))
    add({
      far,
      draw: () => {
        if (thick === 0) return fill(sheet(0), color)
        const [front, back] = [sheet(-thick), sheet(thick)]
        // As bordas, mais escuras, e por cima a face virada para a câmera.
        const edges = front.flatMap((points, i) => points.map((p, j) => [p, points[(j + 1) % points.length], back[i][(j + 1) % points.length], back[i][j]].reverse()))
        fill(facing(edges, true), color, 0.7)
        const near = (sheet) => sheet.flat().reduce((sum, point) => sum + see(...point)[2], 0)
        fill(near(front) < near(back) ? front : back, color)
      },
    })
  }
  return layers
}

/**
 * Onde um ponto da textura de um marker cai no mundo. Ela é um retângulo com o tamanho dele: em pé e de lado, que é como o
 * jogo a guarda (os scripts a põem de pé girando 90° em y), ou deitado, se ele não tem altura.
 */
const cornerOf = ({ w, l, h }, at, u, v) => (h === 0 ? at((u - 0.5) * w, (0.5 - v) * l, 0) : at((v - 0.5) * w, 0, (u - 0.5) * h))

/** A textura de um marker, no lugar dele. */
function picture(g, image, marker, at, see, put, nearest) {
  const { color } = marker
  const sheet = tinted(image, color)
  const corner = (u, v) => cornerOf(marker, at, u, v)
  // De perto, um triângulo só entortaria a imagem: a perspectiva vem dos pedaços.
  const depths = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => see(...corner(u, v))[2])
  const parts = Math.max(1, Math.min(8, Math.ceil((Math.max(...depths) / Math.max(nearest, Math.min(...depths)) - 1) * 8)))
  const points = Array.from({ length: parts + 1 }, (_, i) => Array.from({ length: parts + 1 }, (_, j) => see(...corner(i / parts, j / parts))))
  g.save()
  g.globalAlpha = color[3] / 255
  for (let i = 0; i < parts; i++) {
    for (let j = 0; j < parts; j++) {
      const square = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]]
      if (square.some(([a, b]) => points[a][b][2] < nearest)) continue
      const [corners, uv] = [square.map(([a, b]) => put(points[a][b])), square.map(([a, b]) => [a / parts, b / parts])]
      drawTriangle(g, sheet, corners.slice(0, 3), uv.slice(0, 3))
      drawTriangle(g, sheet, [corners[0], corners[2], corners[3]], [uv[0], uv[2], uv[3]])
    }
  }
  g.restore()
}

/** A esfera de type 28: por dentro dela, a cor cobre a tela toda. */
function sphere(g, { x, y, z, w, color: [r, green, b, a] }, centre, camera, put) {
  const opacity = a / 255
  const { width, height } = g.canvas
  if (Math.hypot(x - camera.x, y - camera.y, z - camera.z) <= w) {
    g.fillStyle = `rgba(${r},${green},${b},${(opacity * 0.6).toFixed(3)})`
    g.fillRect(0, 0, width, height)
    return
  }
  if (centre[2] <= w * 0.2) return
  const [left, top] = put(centre)
  // De perto, o contorno se vê um pouco para a frente do meio.
  const far = Math.max(centre[2] ** 2 - w ** 2, (w * 0.1) ** 2)
  const size = Math.hypot(...put([centre[0] + w, centre[1], Math.sqrt(far)]).map((value, i) => value - put([centre[0], centre[1], Math.sqrt(far)])[i]))
  const shade = g.createRadialGradient(left - size * 0.3, top - size * 0.35, size * 0.1, left, top, size)
  shade.addColorStop(0, `rgba(${r},${green},${b},${(opacity * 0.75).toFixed(3)})`)
  shade.addColorStop(0.8, `rgba(${r},${green},${b},${(opacity * 0.9).toFixed(3)})`)
  shade.addColorStop(1, `rgba(${Math.round(r * 0.75)},${Math.round(green * 0.75)},${Math.round(b * 0.75)},${opacity.toFixed(3)})`)
  g.beginPath()
  g.arc(left, top, size, 0, TURN)
  g.fillStyle = shade
  g.fill()
}
