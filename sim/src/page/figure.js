// O boneco no lugar dos peds: um corpo low poly, de poucas faces lisas, sem cabelo nem barba. As cores só dizem que a
// peça de roupa mudou, e as medidas são as mesmas dos ossos em sim/src/scene.ts.

const SKINS = [[240, 205, 176], [230, 184, 147], [217, 164, 124], [199, 141, 99], [173, 116, 73], [141, 90, 54], [109, 66, 39], [80, 48, 28]]
/** De onde vem a luz, na câmera: da esquerda, de cima e de trás dela. Assim todo lado do boneco tem faces claras e escuras. */
const LIGHT = [-0.46, 0.7, -0.55]

export function hsl(hue, saturation, light) {
  const k = (n) => (n + hue / 30) % 12
  const a = saturation * Math.min(light, 1 - light)
  return [0, 8, 4].map((n) => 255 * (light - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))
}

/** Uma cor para cada peça e textura: troca quando o script troca a roupa. */
function clothColor(slot, [drawable, texture]) {
  const hue = (slot * 67 + drawable * 47 + texture * 101) % 360
  return hsl(hue, (12 + ((drawable * 13 + texture * 29) % 24)) / 100, (34 + ((drawable * 7 + texture * 17) % 26)) / 100)
}

/** Quem vai numa moto: a coxa para a frente, a canela para trás e as mãos no guidão. */
function seated([a, b, h]) {
  if (h > 0.41 || (h > -0.05 && Math.abs(a) < 0.19)) return [a, b + Math.max(0, h) * 0.3, h]
  if (h > -0.2 && Math.abs(a) >= 0.19) return [a * 1.05, b + 0.12 + (0.41 - h) * 0.92, 0.41 - (0.41 - h) * 0.38]
  const [thigh, shin] = [Math.min(0.43, -0.05 - h), Math.max(0, -0.48 - h)]
  return [a * 1.7, b + thigh * 0.9 - shin * 0.35, -0.05 - thigh * 0.42 - shin * 0.92]
}

/** O passo de quem anda: as pernas e os braços balançam conforme o chão percorrido, então quem para, para no lugar. */
function stride({ moving, x, y, m }) {
  if (!moving) return (point) => point
  const angle = Math.sin((x * m[1] + y * m[4]) * 2.6) * 0.5
  return ([a, b, h]) => {
    const leg = Math.abs(a) < 0.19
    if (leg ? h > -0.05 : h > 0.41) return [a, b, h]
    // A perna de um lado vai com o braço do outro.
    const turn = angle * Math.sign(a) * (leg ? 1 : -1)
    const from = leg ? -0.05 : 0.41
    const [sin, cos] = [Math.sin(turn), Math.cos(turn)]
    return [a, b * cos - (h - from) * sin, from + b * sin + (h - from) * cos]
  }
}

/**
 * As partes do corpo. Cada uma é uma fila de anéis [direita, frente, cima, meia largura, meia profundidade], medidos da
 * origem do ped, com o contorno `sides` (OUTLINES). `over` é uma peça por cima de outra, e `colors`, a cor de cada trecho entre dois anéis.
 */
function bodyParts(actor) {
  const { female, components, props } = actor
  // Quem não é freemode não tem peças para trocar: a cor vem do modelo, para dois peds não ficarem iguais.
  const piece = (slot) => components[slot] ?? [actor.freemode ? 0 : (actor.model >>> (slot % 8)) % 97, 0]
  const worn = (slot) => (components[slot]?.[0] ?? 0) > 0
  const skin = SKINS[actor.skin % SKINS.length]
  const [top, legs, shoes] = [piece(11), piece(4), piece(6)]
  // Os números que os servidores usam para "sem roupa" nos personagens freemode.
  const bare = actor.freemode && top[0] === 15
  const shorts = actor.freemode && legs[0] === (female ? 15 : 21)
  const barefoot = actor.freemode && shoes[0] === (female ? 35 : 34)
  const shirt = bare ? skin : clothColor(11, top)
  const trousers = clothColor(4, legs)
  const leg = shorts ? skin : trousers
  const shoe = barefoot ? skin : clothColor(6, shoes)
  const sleeve = top[0] % 2 === 1 && !bare ? shirt : skin
  const glove = piece(3)[0] > 15 ? clothColor(3, piece(3)) : skin
  const mask = worn(1) ? clothColor(1, components[1]) : skin
  const parts = []
  const add = (sides, rings, colors, over = 0) => parts.push({ sides, rings, colors: Array.isArray(colors[0]) ? colors : [colors], over })

  for (const side of [-1, 1]) {
    const thigh = female ? 0.088 : 0.084
    add(6, [
      [side * 0.078, 0, -0.03, thigh * 0.86, 0.09],
      [side * 0.086, 0.004, -0.17, thigh, 0.094],
      [side * 0.102, 0.015, -0.48, 0.058, 0.062],
      [side * 0.106, -0.01, -0.63, 0.057, 0.066],
      [side * 0.11, -0.02, -0.91, 0.04, 0.046],
    ], leg)
    add(6, [
      [side * 0.112, -0.085, -0.935, 0.036, 0.04],
      [side * 0.114, 0.03, -0.925, 0.046, 0.055],
      [side * 0.122, 0.15, -0.957, 0.04, 0.026],
    ], shoe)
    const shoulder = female ? 0.191 : 0.206
    add(6, [
      [side * (shoulder - 0.05), 0, 0.446, 0.02, 0.04],
      [side * shoulder, 0, 0.4, 0.05, 0.064],
      [side * (shoulder + 0.014), -0.005, 0.28, 0.048, 0.056],
      [side * (shoulder + 0.03), -0.01, 0.15, 0.041, 0.045],
      [side * (shoulder + 0.045), 0.02, 0.03, 0.039, 0.043],
      [side * (shoulder + 0.058), 0.05, -0.09, 0.026, 0.03],
    ], [shirt, shirt, shirt, sleeve, sleeve])
    add(4, [
      [side * (shoulder + 0.058), 0.05, -0.085, 0.024, 0.036],
      [side * (shoulder + 0.062), 0.06, -0.14, 0.028, 0.048],
      [side * (shoulder + 0.058), 0.07, -0.19, 0.018, 0.034],
    ], glove)
  }
  const [waist, chest] = female ? [0.118, 0.148] : [0.142, 0.178]
  add(8, [
    [0, 0, 0.09, waist + 0.006, 0.1],
    [0, 0, -0.03, female ? 0.178 : 0.17, 0.116],
    [0, 0, -0.11, female ? 0.13 : 0.12, 0.09],
  ], trousers)
  add(8, [
    [0, 0, 0.07, waist + 0.012, 0.106],
    [0, 0, 0.16, waist, 0.1],
    [0, female ? 0.026 : 0.008, 0.31, chest, female ? 0.132 : 0.124],
    [0, 0, 0.415, chest + 0.004, 0.096],
    [0, -0.004, 0.485, 0.076, 0.066],
  ], shirt)
  if (worn(9)) {
    add(8, [
      [0, 0, 0.12, waist + 0.02, 0.122],
      [0, female ? 0.026 : 0.008, 0.31, chest + 0.014, female ? 0.148 : 0.142],
      [0, 0, 0.415, chest - 0.04, 0.112],
    ], clothColor(9, components[9]), 0.05)
  }
  add(6, [[0, -0.004, 0.45, 0.058, 0.06], [0, 0.004, 0.57, 0.053, 0.056]], skin)
  if (worn(7)) add(8, [[0, 0, 0.44, 0.092, 0.084], [0, 0.002, 0.5, 0.07, 0.072]], clothColor(7, components[7]), 0.05)

  add('head', [
    [0, 0.034, 0.538, 0.036, 0.042],
    [0, 0.02, 0.575, 0.064, 0.082],
    [0, 0.01, 0.645, 0.08, 0.1],
    [0, 0.002, 0.725, 0.086, 0.106],
    [0, -0.006, 0.785, 0.07, 0.088],
    [0, -0.01, 0.82, 0.034, 0.046],
  ], [mask, mask, skin, skin, skin])
  if (props[0]) {
    const hat = clothColor(20, props[0])
    add(8, [[0, 0, 0.735, 0.096, 0.116], [0, -0.004, 0.8, 0.084, 0.1], [0, -0.008, 0.838, 0.044, 0.056]], hat, 0.05)
    add(4, [[0, 0.09, 0.745, 0.075, 0.01], [0, 0.185, 0.732, 0.055, 0.008]], hat, 0.05)
  }
  return parts
}

const minus = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
const unit = (p) => {
  const length = Math.hypot(...p) || 1
  return [p[0] / length, p[1] / length, p[2] / length]
}

/** O contorno de um anel, de raio 1. Um lado, e não um canto, fica de frente; o da cabeça, a testa, é mais largo. */
const outline = (sides) => Array.from({ length: sides }, (_, k) => [Math.cos(Math.PI / 2 + ((k + 0.5) / sides) * 2 * Math.PI), Math.sin(Math.PI / 2 + ((k + 0.5) / sides) * 2 * Math.PI)])
const OUTLINES = { 4: outline(4), 6: outline(6), 8: outline(8), head: [[-0.56, 0.94], [-0.97, 0.36], [-0.97, -0.42], [-0.5, -0.94], [0.5, -0.94], [0.97, -0.42], [0.97, 0.36], [0.56, 0.94]] }

/** Os cantos de cada anel de uma parte, no ped: o anel fica atravessado ao caminho entre o de antes e o de depois. */
function corners({ sides, rings }, swing) {
  const centres = rings.map(([a, b, h]) => swing([a, b, h]))
  return centres.map((centre, i) => {
    const axis = unit(minus(centres[Math.min(i + 1, centres.length - 1)], centres[Math.max(i - 1, 0)]))
    const across = unit([1 - axis[0] * axis[0], -axis[0] * axis[1], -axis[0] * axis[2]])
    const front = cross(axis, across)
    const [, , , w, d] = rings[i]
    return OUTLINES[sides].map(([x, y]) => [0, 1, 2].map((n) => centre[n] + across[n] * x * w + front[n] * y * d))
  })
}

/**
 * Desenha um ped. `spot` leva um ponto dele (direita, frente, cima) à câmera, e `put`, dela à tela.
 * @param {CanvasRenderingContext2D} g
 */
export function drawFigure(g, actor, spot, put, nearest) {
  const swing = actor.riding ? seated : stride(actor)
  const at = (point) => spot(swing(point))
  const faces = []
  /** Uma face lisa, se está virada para a câmera. `inside` é um ponto dentro do corpo, que diz qual lado é o de fora. */
  const face = (points, inside, color, over) => {
    if (points.some((p) => p[2] < nearest)) return
    const middle = [0, 1, 2].map((n) => points.reduce((sum, p) => sum + p[n], 0) / points.length)
    let normal = unit(cross(minus(points[1], points[0]), minus(points.at(-1), points[0])))
    if (dot(normal, minus(middle, inside)) < 0) normal = normal.map((n) => -n)
    if (dot(normal, middle) >= 0) return
    const light = 0.6 + 0.52 * Math.max(0, dot(normal, LIGHT))
    faces.push({ points, far: Math.hypot(...middle) - over, color: `rgb(${color.map((n) => Math.round(Math.min(255, n * light))).join(',')})` })
  }
  for (const part of bodyParts(actor)) {
    const rings = corners(part, swing).map((ring) => ring.map(spot))
    const centres = rings.map((ring) => [0, 1, 2].map((n) => ring.reduce((sum, p) => sum + p[n], 0) / ring.length))
    const color = (i) => part.colors[Math.min(i, part.colors.length - 1)]
    for (let i = 0; i + 1 < rings.length; i++) {
      const inside = centres[i].map((n, axis) => (n + centres[i + 1][axis]) / 2)
      for (let k = 0; k < rings[i].length; k++) {
        const next = (k + 1) % rings[i].length
        face([rings[i][k], rings[i][next], rings[i + 1][next], rings[i + 1][k]], inside, color(i), part.over)
      }
    }
    face(rings[0], centres[1], color(0), part.over)
    face(rings.at(-1), centres.at(-2), color(rings.length - 2), part.over)
  }

  // Os olhos e o nariz dizem para onde ele olha.
  const head = at([0, 0, 0.67])
  const glasses = actor.props[1]
  const [inner, outer, low, high] = glasses ? [0.006, 0.05, 0.662, 0.7] : [0.019, 0.037, 0.676, 0.69]
  for (const side of [-1, 1]) {
    const eye = [[side * inner, 0.107, low], [side * outer, 0.107, low], [side * outer, 0.107, high], [side * inner, 0.107, high]]
    face(eye.map(at), head, glasses ? clothColor(21, glasses) : [44, 46, 54], 0.05)
  }
  if ((actor.components[1]?.[0] ?? 0) === 0) {
    const skin = SKINS[actor.skin % SKINS.length]
    const [bridge, left, right, tip] = [[0, 0.104, 0.676], [-0.013, 0.104, 0.634], [0.013, 0.104, 0.634], [0, 0.127, 0.638]].map(at)
    face([bridge, left, tip], head, skin, 0.05)
    face([bridge, right, tip], head, skin, 0.05)
    face([left, right, tip], at([0, 0.1, 0.68]), skin, 0.05)
  }

  faces.sort((p, q) => q.far - p.far)
  g.lineWidth = 1
  g.lineJoin = 'round'
  for (const { points, color } of faces) {
    g.beginPath()
    for (const point of points) g.lineTo(...put(point))
    g.closePath()
    // O traço da mesma cor fecha a fresta do antialiasing entre faces vizinhas.
    g.fillStyle = g.strokeStyle = color
    g.fill()
    g.stroke()
  }
}
