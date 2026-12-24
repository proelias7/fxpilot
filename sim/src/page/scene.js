// O que a câmera vê, a do jogo ou a de um script: o chão (ground.js), as paredes dos mapas das resources e bonecos,
// carros e objetos desenhados aqui mesmo, no lugar da cena 3D do jogo. Nada vem dele: as cores só dizem que a peça de
// roupa mudou, e as medidas são as mesmas dos ossos em sim/src/scene.ts.

const SKINS = ['#f0cdb0', '#e6b893', '#d9a47c', '#c78d63', '#ad7449', '#8d5a36', '#6d4227', '#50301c']
const HAIRS = ['#15110f', '#33241b', '#5a4030', '#846246', '#b08d66', '#dac39b', '#6b2b1c', '#b84d24', '#7239a0', '#c92f7b', '#2f67c9', '#1fa3a3', '#57b947', '#e8c62a', '#7c7d80', '#e6e6e4']
const FONT = 'Nunito, "Segoe UI", system-ui, sans-serif'
const EYES = ['#5b3a22', '#3f6f9e', '#4f7d4a', '#7a7f86', '#8a5a2b']

/** Uma cor para cada peça e textura: troca quando o script troca a roupa. */
function clothColor(slot, [drawable, texture]) {
  const hue = (slot * 67 + drawable * 47 + texture * 101) % 360
  const [saturation, light] = [12 + ((drawable * 13 + texture * 29) % 24), 34 + ((drawable * 7 + texture * 17) % 26)]
  return `hsl(${hue} ${saturation}% ${light}%)`
}

/**
 * @typedef {{ x: number, y: number, z: number, m: readonly number[], model: number, alpha: number, hidden: boolean, self: boolean }} Place
 * @typedef {Place & { type: 'ped', dead: boolean, moving: boolean, female: boolean, freemode: boolean, components: Record<string, number[]>, props: Record<string, number[]>,
 *   beard: number, beardColour: number, lips: number, lipsColour: number, hair: number, eyes: number, skin: number }} Actor
 * @typedef {Place & { type: 'vehicle', box: readonly number[], bike: boolean, riders: Actor[], paint?: readonly number[], colour: number, doors: number[] }} Car
 * @typedef {{ camera: { x: number, y: number, z: number, m: readonly number[], fov: number }, game: boolean, floor: number, actors: (Actor | Car)[] }} Scene
 */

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
    const leg = h < -0.05
    if (!leg && (Math.abs(a) < 0.19 || h > 0.4)) return [a, b, h]
    // A perna de um lado vai com o braço do outro.
    const turn = angle * Math.sign(a) * (leg ? 1 : -1)
    const from = leg ? -0.05 : 0.41
    const [sin, cos] = [Math.sin(turn), Math.cos(turn)]
    return [a, b * cos - (h - from) * sin, from + b * sin + (h - from) * cos]
  }
}

/** As partes do corpo: cada uma vai de um ponto a outro (direita, frente, cima a partir da origem) e afina de um raio ao outro. */
function bodyParts(actor) {
  const { female, components, props } = actor
  // Quem não é freemode não tem peças para trocar: a cor vem do modelo, para dois peds não ficarem iguais.
  const piece = (slot) => components[slot] ?? [actor.freemode ? 0 : (actor.model >>> (slot % 8)) % 97, 0]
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
  const long = top[0] % 2 === 1 && !bare
  const wide = female ? 0.155 : 0.18
  const chest = female ? 0.125 : 0.15
  const parts = []
  const swing = actor.riding ? seated : stride(actor)
  const add = (from, to, r1, r2, color) => parts.push({ from: swing(from), to: swing(to), r1, r2, color })
  for (const side of [-1, 1]) {
    add([side * 0.095, 0, -0.06], [side * 0.105, 0.01, -0.48], female ? 0.092 : 0.088, 0.058, leg)
    add([side * 0.105, 0.01, -0.48], [side * 0.11, -0.02, -0.88], 0.06, 0.042, leg)
    add([side * 0.11, -0.03, -0.94], [side * 0.125, 0.14, -0.96], 0.046, 0.036, shoe)
    add([side * (wide + 0.02), 0, 0.41], [side * 0.245, -0.01, 0.16], 0.052, 0.042, shirt)
    add([side * 0.245, -0.01, 0.16], [side * 0.27, 0.05, -0.08], 0.041, 0.031, long ? shirt : skin)
    add([side * 0.272, 0.055, -0.11], [side * 0.278, 0.07, -0.17], 0.036, 0.028, piece(3)[0] > 15 ? clothColor(3, piece(3)) : skin)
    // O tronco são duas metades: mais largo do que fundo.
    add([side * (female ? 0.05 : 0.045), 0, -0.05], [side * 0.05, 0, 0.12], female ? 0.105 : 0.095, 0.09, shorts || !bare ? trousers : leg)
    add([side * 0.045, 0, 0.08], [side * 0.06, 0, 0.32], female ? 0.082 : 0.1, chest - 0.02, shirt)
    if (female) add([side * 0.065, 0.075, 0.3], [side * 0.065, 0.08, 0.29], 0.062, 0.062, shirt)
  }
  add([-wide + 0.02, 0, 0.41], [wide - 0.02, 0, 0.41], 0.066, 0.066, shirt)
  if ((components[9]?.[0] ?? 0) > 0) add([0, 0.05, 0.08], [0, 0.06, 0.34], 0.13, 0.13, clothColor(9, components[9]))
  add([0, 0, 0.45], [0, 0.01, 0.57], 0.056, 0.05, skin)
  if ((components[7]?.[0] ?? 0) > 0) add([-0.04, 0.03, 0.47], [0.04, 0.03, 0.47], 0.05, 0.05, clothColor(7, components[7]))
  add([0, 0.045, 0.605], [0, 0.02, 0.69], 0.074, 0.102, (components[1]?.[0] ?? 0) > 0 ? clothColor(1, components[1]) : skin)
  const hair = piece(2)[0]
  if (hair > 0 || !actor.freemode) {
    const color = HAIRS[actor.hair % HAIRS.length]
    add([0, -0.03, 0.725], [0, -0.02, 0.735], 0.108, 0.108, color)
    if (female || hair % 3 === 2) add([0, -0.06, 0.68], [0, -0.075, hair % 2 === 0 ? 0.36 : 0.52], 0.095, 0.055, color)
  }
  if (props[0]) {
    add([0, 0, 0.765], [0, 0, 0.79], 0.112, 0.095, clothColor(20, props[0]))
    add([-0.05, 0.105, 0.752], [0.05, 0.105, 0.752], 0.026, 0.026, clothColor(20, props[0]))
  }
  return parts
}

/** Quem está escondido ou translúcido é desenhado aqui e vai inteiro para a tela: as peças não somam transparência. */
const layer = new OffscreenCanvas(1, 1)

/** Até onde as paredes e os objetos aparecem, em metros, e a altura das paredes, de que só se conhece o corte no peito. */
const [SIGHT, WALL] = [70, 2.6]
/** Quantas paredes cabem num quadro. */
const WALLS = 1500

const rgba = ([r, g, b, a], most = 1) => `rgba(${r},${g},${b},${Math.min(most, a / 255)})`

/**
 * @param {CanvasRenderingContext2D} g
 * @param {import('./plan.js').World} world
 * @param {CanvasImageSource} backdrop o céu e o chão
 * @param {number} ratio pixels do canvas por pixel da tela, para os textos
 */
export function drawScene(g, { scene: { camera, floor, actors }, plan, entities, drawn: { markers, lines, areas, labels } }, backdrop, ratio) {
  const { width, height } = g.canvas
  const zoom = height / 2 / Math.tan((camera.fov * Math.PI) / 360)
  const c = camera.m
  /** Um ponto do mundo na câmera: direita, cima e distância à frente. */
  const see = (x, y, z) => {
    const [dx, dy, dz] = [x - camera.x, y - camera.y, z - camera.z]
    return [c[0] * dx + c[3] * dy + c[6] * dz, c[2] * dx + c[5] * dy + c[8] * dz, c[1] * dx + c[4] * dy + c[7] * dz]
  }
  const put = ([right, up, ahead]) => [width / 2 + (right / ahead) * zoom, height / 2 - (up / ahead) * zoom]
  const NEAREST = 0.08
  /** Traça um polígono do mundo, sem a parte dele que está atrás da câmera; false se não sobra nada. */
  const trace = (points) => {
    const seen = points.map((point) => see(...point))
    g.beginPath()
    let corners = 0
    for (let i = 0; i < seen.length; i++) {
      const [p, q] = [seen[i], seen[(i + 1) % seen.length]]
      if (p[2] >= NEAREST) {
        g.lineTo(...put(p))
        corners++
      }
      if (p[2] >= NEAREST === q[2] >= NEAREST) continue
      const k = (p[2] - NEAREST) / (p[2] - q[2])
      g.lineTo(...put(p.map((value, axis) => value + (q[axis] - value) * k)))
      corners++
    }
    if (corners > 2) g.closePath()
    return corners > 1
  }

  g.save()
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.imageSmoothingQuality = 'high'
  g.drawImage(backdrop, 0, 0, width, height)

  // O chão dos mapas das resources, do mais baixo para o mais alto.
  const { walls, floors: f } = plan ?? { walls: [], floors: [] }
  const near = (x, y) => Math.hypot(x - camera.x, y - camera.y) < SIGHT
  const floors = []
  for (let i = 0; i < f.length; i += 7) if (f[i + 6] < camera.z && near(f[i], f[i + 1])) floors.push(i)
  floors.sort((a, b) => f[a + 6] - f[b + 6])
  for (const i of floors) {
    const z = f[i + 6]
    if (!trace([[f[i], f[i + 1], z], [f[i + 2], f[i + 3], z], [f[i + 4], f[i + 5], z]])) continue
    g.fillStyle = g.strokeStyle = `hsl(32 8% ${Math.round(Math.max(38, Math.min(66, 56 + (z - floor) * 4)))}%)`
    g.fill()
    // Fecha a fresta do antialiasing entre triângulos vizinhos.
    g.lineWidth = 0.6
    g.stroke()
  }

  // Uma malha de um metro no chão em volta de quem está em cena: diz a escala e o quanto a câmera anda.
  const first = actors.find(({ self }) => self) ?? actors[0]
  if (first !== undefined) {
    const [ox, oy] = [Math.round(first.x), Math.round(first.y)]
    g.lineWidth = ratio
    for (let i = -12; i <= 12; i++) {
      g.strokeStyle = `rgba(20,24,30,${(0.2 * (1 - Math.abs(i) / 13)).toFixed(3)})`
      if (trace([[ox + i, oy - 12, floor], [ox + i, oy + 12, floor]])) g.stroke()
      if (trace([[ox - 12, oy + i, floor], [ox + 12, oy + i, floor]])) g.stroke()
    }
  }

  /** Uma elipse deitada no mundo; false se parte dela está atrás da câmera. */
  const ring = (at, w, l) => {
    const points = Array.from({ length: 28 }, (_, i) => see(...at(Math.cos((i / 14) * Math.PI) * w, Math.sin((i / 14) * Math.PI) * l)))
    if (points.some((p) => p[2] < NEAREST)) return false
    g.beginPath()
    for (const p of points) g.lineTo(...put(p))
    g.closePath()
    return true
  }
  for (const { points, rise = 0, color } of areas) {
    const base = []
    for (let i = 0; i < points.length; i += 3) base.push(points.slice(i, i + 3))
    const top = base.map(([x, y, z]) => [x, y, z + rise])
    const sides = rise > 0 ? base.map((corner, i) => [corner, base[(i + 1) % base.length], top[(i + 1) % base.length], top[i]]) : []
    g.fillStyle = rgba(color, 0.5)
    for (const face of rise > 0 ? [base, ...sides, top] : [base]) if (trace(face)) g.fill()
  }
  g.lineWidth = 1.5 * ratio
  for (const [x1, y1, z1, x2, y2, z2, color] of lines) {
    g.strokeStyle = rgba(color)
    if (trace([[x1, y1, z1], [x2, y2, z2]])) g.stroke()
  }
  for (const marker of markers) {
    // O tamanho do marker é o diâmetro, menos no da esfera, em que é o raio.
    const k = marker.type === 28 ? 1 : 0.5
    const [cos, sin] = [Math.cos((marker.heading * Math.PI) / 180), Math.sin((marker.heading * Math.PI) / 180)]
    const at = (rise) => (a, b) => [marker.x + a * cos - b * sin, marker.y + a * sin + b * cos, marker.z + rise]
    if (!ring(at(0), marker.w * k, marker.l * k)) continue
    const [r, green, b] = marker.color
    g.fillStyle = `rgba(${r},${green},${b},.3)`
    g.fill()
    g.strokeStyle = `rgba(${r},${green},${b},.95)`
    g.lineWidth = 2 * ratio
    g.stroke()
    // O cilindro tem parede; a esfera, contorno.
    if (marker.type === 28) {
      const [centre, size] = [see(marker.x, marker.y, marker.z), marker.w]
      if (centre[2] <= size) continue
      g.beginPath()
      g.arc(...put(centre), (size / centre[2]) * zoom, 0, 7)
      g.fill()
      g.stroke()
    } else if (marker.type === 1) {
      const side = Array.from({ length: 24 }, (_, i) => [Math.cos((i / 12) * Math.PI) * marker.w * k, Math.sin((i / 12) * Math.PI) * marker.l * k])
      g.fillStyle = `rgba(${r},${green},${b},.1)`
      side.forEach((from, i) => {
        const to = side[(i + 1) % side.length]
        if (trace([at(0)(...from), at(0)(...to), at(marker.h)(...to), at(marker.h)(...from)])) g.fill()
      })
    }
  }

  const world = ({ x, y, z, m, dead }) => (point) => {
    // Quem morreu está deitado de costas.
    const [a, b, h] = dead ? [point[0], point[2], point[1] - 0.86] : point
    return [x + m[0] * a + m[1] * b + m[2] * h, y + m[3] * a + m[4] * b + m[5] * h, z + m[6] * a + m[7] * b + m[8] * h]
  }
  const drawActor = (actor) => {
    const at = world(actor)
    const spot = (point) => see(...at(point))
    const opacity = actor.hidden ? 0.45 : actor.alpha
    // Sombra no chão.
    const [w, l, low] = actor.type === 'ped' ? [0.34, 0.26, -0.995] : [(actor.box[3] - actor.box[0]) / 1.9, (actor.box[4] - actor.box[1]) / 2.05, actor.box[2]]
    if (!actor.dead && ring((a, b) => at([a, b, low]), w, l)) {
      g.fillStyle = `rgba(0,0,0,${0.35 * opacity})`
      g.fill()
    }
    let on = g
    if (opacity < 1) {
      // Mudar o tamanho também limpa.
      layer.width = width
      layer.height = height
      on = layer.getContext('2d')
    }
    if (actor.type === 'ped') drawFigure(on, actor, spot, put, zoom, NEAREST)
    else {
      const [m, dx, dy, dz] = [actor.m, camera.x - actor.x, camera.y - actor.y, camera.z - actor.z]
      const eye = [m[0] * dx + m[3] * dy + m[6] * dz, m[1] * dx + m[4] * dy + m[7] * dz]
      drawCar(on, actor, spot, put, NEAREST, eye)
      const [x0, y0, z0, x1, y1, z1] = actor.box
      const [middle, l] = [(x0 + x1) / 2, y1 - y0]
      // Do assento para cima, um atrás do outro.
      actor.riders.forEach((rider, i) => {
        const [back, up] = [y0 + l * 0.34 - i * 0.32, z0 + Math.min(z1 - z0, l * 0.53) * 0.66 + 0.13]
        drawFigure(on, { ...rider, riding: true }, ([a, b, h]) => spot([middle + a, back + b, up + h]), put, zoom, NEAREST)
      })
    }
    if (on === g) return
    g.globalAlpha = opacity
    g.drawImage(layer, 0, 0)
    g.globalAlpha = 1
  }
  /** Um polígono liso, com a luz vindo de um lado só. */
  const face = (points, color) => {
    if (!trace(points)) return
    g.fillStyle = color
    g.fill()
    g.strokeStyle = 'rgba(20,24,30,.35)'
    g.lineWidth = ratio
    g.stroke()
  }

  // Do mais longe para o mais perto: paredes, objetos, carros e peds.
  const layers = actors.map((actor) => ({ far: see(actor.x, actor.y, actor.z)[2], draw: () => drawActor(actor) }))
  const feet = (plan?.at[2] ?? floor)
  for (let i = 0; i < walls.length; i += 4) {
    const [x1, y1, x2, y2] = [walls[i], walls[i + 1], walls[i + 2], walls[i + 3]]
    const far = see((x1 + x2) / 2, (y1 + y2) / 2, feet + 1.1)[2]
    if (far < 0.3 || far > SIGHT) continue
    const light = 52 + 14 * Math.abs(Math.cos(Math.atan2(y2 - y1, x2 - x1) - 0.6)) - far * 0.15
    layers.push({
      far,
      wall: true,
      draw: () => face([[x1, y1, feet], [x2, y2, feet], [x2, y2, feet + WALL], [x1, y1, feet + WALL]], `hsl(34 9% ${light.toFixed(1)}%)`),
    })
  }
  const names = []
  for (const { type, x, y, z, heading, box, model, name, hidden, self, inside } of entities) {
    const at = see(x, y, z)
    if (hidden || at[2] < NEAREST || at[2] > SIGHT) continue
    if (type === 'object') {
      const [x0, y0, z0, x1, y1, z1] = box
      const [cos, sin] = [Math.cos((heading * Math.PI) / 180), Math.sin((heading * Math.PI) / 180)]
      const corner = (a, b, h) => [x + a * cos - b * sin, y + a * sin + b * cos, z + h]
      const [low, high] = [z0, z1].map((h) => [corner(x0, y0, h), corner(x1, y0, h), corner(x1, y1, h), corner(x0, y1, h)])
      const sides = low.map((from, i) => ({ points: [from, low[(i + 1) % 4], high[(i + 1) % 4], high[i]], color: i % 2 ? '#8d7a63' : '#a18c72' }))
      const depth = ({ points }) => points.reduce((sum, point) => sum + see(...point)[2], 0)
      layers.push({
        far: at[2],
        draw: () => {
          for (const side of sides.sort((a, b) => depth(b) - depth(a))) face(side.points, side.color)
          face(high, '#b9a489')
        },
      })
      if (model && at[2] < 15) names.push({ x, y, z: z + z1 + 0.15, text: model, color: [217, 204, 186, 255], small: true })
    } else if (name && !self && !inside && at[2] < 40) names.push({ x, y, z: z + 1.05, text: name, color: [255, 255, 255, 255] })
  }
  layers.sort((a, b) => a.far - b.far)
  let room = WALLS
  for (const { draw } of layers.filter(({ wall }) => !wall || room-- > 0).reverse()) draw()

  g.textAlign = 'center'
  g.lineJoin = 'round'
  for (const { x, y, z, text, color, small } of [...labels, ...names]) {
    const at = see(x, y, z)
    if (at[2] < NEAREST || at[2] > SIGHT) continue
    const [left, top] = put(at)
    const size = (small ? 11 : 13) * ratio
    g.font = `600 ${size}px ${FONT}`
    g.lineWidth = 3 * ratio
    g.strokeStyle = 'rgba(13,15,20,.85)'
    g.fillStyle = `rgba(${color[0]},${color[1]},${color[2]},${color[3] / 255})`
    text.split('\n').forEach((row, i, rows) => {
      const line = top + (i - rows.length + 1) * size * 1.25
      g.strokeText(row, left, line)
      g.fillText(row, left, line)
    })
  }
  g.restore()
}

function drawFigure(g, actor, spot, put, zoom, nearest) {
  const parts = bodyParts(actor)
    .map((part) => ({ ...part, a: spot(part.from), b: spot(part.to) }))
    .filter(({ a, b }) => a[2] > nearest && b[2] > nearest)
    .sort((p, q) => q.a[2] + q.b[2] - p.a[2] - p.b[2])
  for (const { a, b, r1, r2, color } of parts) capsule(g, put(a), (r1 * zoom) / a[2], put(b), (r2 * zoom) / b[2], color)

  // O rosto só aparece para quem está na frente dele.
  const [head, nose] = [spot([0, 0.02, 0.66]), spot([0, 0.13, 0.655])]
  if (nose[2] > nearest && nose[2] < head[2] - 0.02) {
    const size = zoom / nose[2]
    const facing = Math.min(1, (head[2] - nose[2]) / 0.11)
    g.globalAlpha = Math.min(1, facing * 2)
    const dot = (point, w, h, color) => {
      const [x, y] = put(spot(point))
      g.fillStyle = color
      g.beginPath()
      g.ellipse(x, y, Math.max(0.5, w * size), Math.max(0.5, h * size), 0, 0, 7)
      g.fill()
    }
    const hairColor = HAIRS[actor.hair % HAIRS.length]
    const masked = (actor.components[1]?.[0] ?? 0) > 0
    if (actor.beard !== 255 && !masked) dot([0, 0.095, 0.59], 0.06 * facing, 0.042, HAIRS[actor.beardColour % HAIRS.length])
    for (const side of [-1, 1]) {
      dot([side * 0.036, 0.115, 0.685], 0.0155 * facing, 0.0095, '#f4f1ec')
      dot([side * 0.036, 0.117, 0.685], 0.0078 * facing, 0.0078, EYES[actor.eyes % EYES.length])
      dot([side * 0.037, 0.113, 0.707], 0.021 * facing, 0.0045, hairColor)
    }
    if (!masked) {
      dot([0, 0.13, 0.65], 0.0085, 0.013, 'rgba(60,25,10,.28)')
      dot([0, 0.117, 0.608], 0.024 * facing, 0.0065, actor.lips !== 255 ? `hsl(${340 + ((actor.lipsColour * 11) % 40)} 60% 42%)` : 'rgba(110,45,35,.75)')
    }
    if (actor.props[1]) {
      const color = clothColor(21, actor.props[1])
      for (const side of [-1, 1]) dot([side * 0.037, 0.12, 0.684], 0.03 * facing, 0.021, color)
      dot([0, 0.122, 0.688], 0.014, 0.004, color)
    }
    g.globalAlpha = 1
  }
}

/** Dois círculos e o que há entre eles, com luz no meio e sombra nas bordas. */
function capsule(g, [x1, y1], r1, [x2, y2], r2, color) {
  const length = Math.hypot(x2 - x1, y2 - y1)
  const big = Math.max(r1, r2)
  g.beginPath()
  if (length <= Math.abs(r1 - r2) + 0.5) g.arc(r1 > r2 ? x1 : x2, r1 > r2 ? y1 : y2, big, 0, 7)
  else {
    const angle = Math.atan2(y2 - y1, x2 - x1)
    const lean = Math.acos((r1 - r2) / length)
    g.arc(x1, y1, r1, angle + lean, angle - lean + 2 * Math.PI)
    g.arc(x2, y2, r2, angle - lean, angle + lean)
    g.closePath()
  }
  g.fillStyle = color
  g.fill()
  // Atravessada à peça; numa bola, da esquerda para a direita.
  const [nx, ny] = length < big ? [1, 0] : [-(y2 - y1) / length, (x2 - x1) / length]
  const flip = nx < 0 ? -1 : 1
  const [mx, my] = [(x1 + x2) / 2, (y1 + y2) / 2]
  const shade = g.createLinearGradient(mx - nx * big * flip, my - ny * big * flip, mx + nx * big * flip, my + ny * big * flip)
  shade.addColorStop(0, 'rgba(0,0,0,.2)')
  shade.addColorStop(0.32, 'rgba(255,255,255,.13)')
  shade.addColorStop(0.6, 'rgba(0,0,0,.04)')
  shade.addColorStop(1, 'rgba(0,0,0,.42)')
  g.fillStyle = shade
  g.fill()
}

/** Um carro ou uma moto de caixas, nas medidas do modelo. `eye` é a câmera vista por ele (direita, frente). */
function drawCar(g, car, spot, put, nearest, eye) {
  const [x0, y0, z0, x1, y1, z1] = car.box
  const [w, l, h] = [x1 - x0, y1 - y0, z1 - z0]
  const [cx, belt] = [(x0 + x1) / 2, z0 + h * 0.58]
  const hue = (car.colour * 47) % 360
  const base = car.paint ?? (car.colour === 0 ? [44, 48, 56] : hsl(hue, 0.45, 0.42))
  const paint = (k) => `rgb(${base.map((n) => Math.round(Math.min(255, n * k + 12 * k))).join(',')})`
  const faces = []
  /** Uma caixa que afina em cima, por seis faces; `inset` é quanto o teto recua: lados, trás e frente. */
  const box = ([ax, ay, az], [bx, by, bz], [side, back, front], colors) => {
    const bottom = [[ax, ay, az], [bx, ay, az], [bx, by, az], [ax, by, az]]
    const top = [[ax + side, ay + back, bz], [bx - side, ay + back, bz], [bx - side, by - front, bz], [ax + side, by - front, bz]]
    faces.push({ points: top, color: colors[0] })
    for (let i = 0; i < 4; i++) faces.push({ points: [bottom[i], bottom[(i + 1) % 4], top[(i + 1) % 4], top[i]], color: colors[1 + (i % 2)] })
  }
  const depth = (points) => points.reduce((sum, p) => sum + spot(p)[2], 0) / points.length
  const draw = ({ points, color }) => {
    const seen = points.map(spot)
    if (seen.some((p) => p[2] < nearest)) return
    g.beginPath()
    for (const p of seen) g.lineTo(...put(p))
    g.closePath()
    g.fillStyle = color
    g.fill()
    g.strokeStyle = 'rgba(10,12,16,.45)'
    g.lineWidth = 1
    g.lineJoin = 'round'
    g.stroke()
  }
  const wheel = (x, y, r) => {
    const points = Array.from({ length: 22 }, (_, i) => [x, y + Math.cos((i / 11) * Math.PI) * r, z0 + r + Math.sin((i / 11) * Math.PI) * r])
    draw({ points, color: '#15171b' })
    const [my, mz] = [1, 2].map((axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length)
    draw({ points: points.map(([x, y, z]) => [x, my + (y - my) * 0.6, mz + (z - mz) * 0.6]), color: '#8b929c' })
  }
  const byDepth = (list) => list.map((face) => ({ ...face, far: depth(face.points) })).sort((a, b) => b.far - a.far)
  if (car.bike) {
    // A caixa de uma moto guarda lugar para quem vai nela.
    const [r, tall] = [l * 0.16, Math.min(h, l * 0.53)]
    const thin = w * 0.17
    const [tread, near] = [thin * 0.45, eye[0] < cx ? -1 : 1]
    for (const y of eye[1] > (y0 + y1) / 2 ? [y0 + r, y1 - r] : [y1 - r, y0 + r]) {
      // O pneu, que de frente é só uma faixa, e a face dele do lado da câmera.
      box([cx - tread, y - r * 0.35, z0 + r * 0.07], [cx + tread, y + r * 0.35, z0 + r * 1.93], [0, 0, 0], ['#1c1f24', '#0f1013', '#15171b'])
      for (const face of byDepth(faces.splice(0))) draw(face)
      wheel(cx + near * tread, y, r)
    }
    const part = (width, [back, low], [front, high], colors) => box([cx - width, y0 + l * back, z0 + tall * low], [cx + width, y0 + l * front, z0 + tall * high], [width * 0.2, 0, 0], colors)
    const dark = ['#3a3f48', '#20242a', '#2a2f37']
    part(thin, [0.34, 0.24], [0.64, 0.52], dark)
    part(thin * 1.25, [0.44, 0.52], [0.72, 0.76], [paint(1.35), paint(0.95), paint(1.12)])
    part(thin, [0.06, 0.56], [0.44, 0.66], dark)
    part(w * 0.48, [0.7, 0.82], [0.73, 0.87], dark)
    part(thin * 0.5, [0.76, 0.3], [0.8, 0.82], dark)
    for (const face of byDepth(faces)) draw(face)
    const [y, z, color] = eye[1] > y1 ? [0.81, 0.66, '#fff4cf'] : [0.05, 0.6, '#e2453c']
    if (eye[1] > y1 || eye[1] < y0) {
      const [a, b, low, high] = [cx - thin * 0.6, cx + thin * 0.6, z0 + tall * z, z0 + tall * (z + 0.07)]
      draw({ points: [[a, y0 + l * y, low], [b, y0 + l * y, low], [b, y0 + l * y, high], [a, y0 + l * y, high]], color })
    }
    return
  }
  box([x0, y0, z0 + h * 0.17], [x1, y1, belt], [w * 0.03, l * 0.015, l * 0.03], [paint(1.35), paint(0.95), paint(1.12)])
  const cabin = faces.length
  box([x0 + w * 0.05, y0 + l * 0.16, belt], [x1 - w * 0.05, y1 - l * 0.27, z1], [w * 0.11, l * 0.09, l * 0.14], [paint(1.45), '#262c35', '#343c47'])
  for (const face of byDepth(faces.slice(0, cabin))) draw(face)
  for (const face of byDepth(faces.slice(cabin))) draw(face)
  // Só as rodas do lado da câmera: as outras ficam atrás da carroceria.
  for (const side of [-1, 1]) {
    if (side * (eye[0] - cx) <= w / 2) continue
    for (const y of [y0 + l * 0.2, y1 - l * 0.19]) wheel(cx + side * (w / 2 - 0.01), y, h * 0.25)
  }
  // Faróis na frente, lanternas atrás: só do lado que se vê.
  for (const [y, color] of [[y1, '#fff4cf'], [y0, '#e2453c']]) {
    if (y === y1 ? eye[1] < y1 : eye[1] > y0) continue
    for (const side of [-1, 1]) {
      const [a, b] = [cx + side * w * 0.44, cx + side * w * 0.28]
      draw({ points: [[a, y, z0 + h * 0.4], [b, y, z0 + h * 0.4], [b, y, z0 + h * 0.48], [a, y, z0 + h * 0.48]], color })
    }
  }
}

function hsl(hue, saturation, light) {
  const k = (n) => (n + hue / 30) % 12
  const a = saturation * Math.min(light, 1 - light)
  return [0, 8, 4].map((n) => 255 * (light - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))
}

/** Diz que é um boneco: numa captura, o agente não pode achar que está vendo o modelo ou a roupa. */
export function captionOf({ actors }) {
  const peds = actors.filter(({ type }) => type === 'ped')
  if (peds.length === 0) return actors.length === 0 ? '' : 'Stand-in vehicle: real size, not the real model'
  if (peds.every(({ hidden }) => hidden)) return 'Stand-in figure, see-through because a script has it hidden'
  return 'Stand-in figure: not the real model or clothes'
}
