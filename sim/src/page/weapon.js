// A arma na mão do boneco (figure.js): poucas caixas do tamanho dela, a posição dos braços que a seguram e o clarão do tiro.
// As medidas são em metros, nos eixos do ped: direita, frente e cima.

const [STEEL, BLACK, WOOD, OLIVE, RED, PALE] = [[70, 75, 84], [40, 43, 50], [124, 86, 54], [86, 92, 66], [176, 52, 44], [196, 200, 206]]

/** As caixas de cada tipo, medidas de onde a mão direita segura: [meia largura, de trás, à frente, de baixo, a cima, cor]. */
const LONG = [[0.017, -0.06, 0.2, 0.01, 0.075, STEEL], [0.013, -0.3, -0.06, -0.03, 0.055, BLACK], [0.012, -0.03, 0.01, -0.1, 0.01, BLACK]]
const SHAPES = {
  GROUP_PISTOL: [[0.013, -0.05, 0.16, 0.02, 0.062, STEEL], [0.013, -0.045, 0, -0.085, 0.02, BLACK]],
  GROUP_STUNGUN: [[0.016, -0.05, 0.13, 0.02, 0.066, [210, 176, 44]], [0.013, -0.045, 0, -0.085, 0.02, BLACK]],
  GROUP_SMG: [[0.019, -0.12, 0.2, 0.01, 0.075, STEEL], [0.009, 0.2, 0.28, 0.035, 0.055, BLACK], [0.012, 0.07, 0.11, -0.15, 0.01, BLACK], [0.012, -0.03, 0.01, -0.09, 0.01, BLACK]],
  GROUP_RIFLE: [...LONG, [0.017, 0.2, 0.4, 0.02, 0.07, BLACK], [0.008, 0.4, 0.55, 0.035, 0.052, STEEL], [0.012, 0.09, 0.15, -0.15, 0.01, BLACK]],
  GROUP_SHOTGUN: [...LONG, [0.011, 0.2, 0.56, 0.045, 0.068, STEEL], [0.018, 0.2, 0.4, 0.005, 0.045, WOOD]],
  GROUP_SNIPER: [...LONG, [0.016, 0.2, 0.42, 0.02, 0.065, OLIVE], [0.009, 0.42, 0.82, 0.035, 0.053, STEEL], [0.016, -0.05, 0.19, 0.09, 0.125, BLACK]],
  GROUP_MG: [...LONG, [0.024, 0.2, 0.42, 0.01, 0.08, STEEL], [0.01, 0.42, 0.62, 0.035, 0.057, BLACK], [0.05, 0.03, 0.15, -0.15, 0.01, OLIVE]],
  GROUP_HEAVY: [[0.05, -0.45, 0.5, 0.03, 0.13, OLIVE], [0.064, 0.5, 0.62, 0.018, 0.142, BLACK], [0.012, -0.03, 0.01, -0.1, 0.03, BLACK]],
  GROUP_THROWN: [[0.032, -0.032, 0.032, -0.03, 0.045, OLIVE]],
  GROUP_PETROLCAN: [[0.07, -0.15, 0.15, -0.34, -0.03, RED]],
  GROUP_FIREEXTINGUISHER: [[0.06, -0.06, 0.06, -0.4, 0.02, RED]],
}
/** As que cabem numa mão só: apontadas com os braços esticados, e abaixadas ao lado do corpo. */
const SMALL = new Set(['GROUP_PISTOL', 'GROUP_STUNGUN', 'GROUP_TRANQILIZER', 'GROUP_THROWN'])
/** O comprimento das de bater, pelo nome do modelo, e as que são uma lâmina. */
const LENGTHS = [[/knife|dagger|bottle|switchblade/, 0.2], [/flashlight|hammer|wrench|hatchet/, 0.34], [/night|rod|machet|crowbar|candy|axe/, 0.52], [/poolcue|gclub/, 0.95], [/./, 0.8]]
const BLADES = /knife|dagger|switchblade|machet|axe|hatchet/
/** Onde ficam o ombro e a altura dele, e o tamanho do braço até o cotovelo e de lá até a mão. */
const [SHOULDER, LEVEL, UPPER, FORE] = [0.2, 0.41, 0.26, 0.29]
/** Quanto duram o golpe e o clarão, em ms, e o coice. */
const [STRIKE, FLASH, KICK] = [400, 70, 110]

function boxesOf({ group, model }) {
  if (group === 'GROUP_MELEE') {
    const long = LENGTHS.find(([name]) => name.test(model))[1]
    const color = BLADES.test(model) ? PALE : /bat|poolcue|hammer/.test(model) ? WOOD : BLACK
    return [[0.013, -0.06, 0.07, -0.015, 0.018, BLACK], [long > 0.7 ? 0.022 : 0.011, 0.07, long, -0.02, 0.022, color]]
  }
  const boxes = SHAPES[group] ?? (group === 'GROUP_TRANQILIZER' ? SHAPES.GROUP_STUNGUN : undefined)
  // As curtas de um grupo: a escopeta serrada, as submetralhadoras de uma mão.
  if (!/micro|mini|compact|sawnoff|pistolsmg/.test(model)) return boxes
  return boxes?.map(([w, back, front, low, high, color]) => [w, back * 0.45, front * 0.7, low, high, color])
}

const unit = (p) => {
  const length = Math.hypot(...p) || 1
  return p.map((n) => n / length)
}
const add = (p, q, k = 1) => p.map((n, i) => n + q[i] * k)
const between = (p, q, k) => p.map((n, i) => n + (q[i] - n) * k)

/** Para onde uma arma aponta: a frente, a direita e o cima dela, com `pitch` graus para cima e `yaw` para a direita. */
function towards(pitch, yaw = 0) {
  const [p, y] = [pitch, yaw].map((degrees) => (degrees * Math.PI) / 180)
  const ahead = [Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), Math.sin(p)]
  const right = [Math.cos(y), -Math.sin(y), 0]
  return { ahead, right, up: [right[1] * ahead[2] - right[2] * ahead[1], right[2] * ahead[0] - right[0] * ahead[2], right[0] * ahead[1] - right[1] * ahead[0]] }
}

/** A palma da mão direita, com o braço caído. */
export const PALM = [0.27, 0.06, -0.14]
/** Onde o cano se apoia na esquerda: na frente da palma, e não dentro dela. */
export const CRADLE = [-0.27, 0.1, -0.15]
/** Os números das mãos na pose (`BONE`, em figure.js). */
const [LEFT, RIGHT] = [16, 20]
const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
const spun = ([x, y, z, w], p) => {
  const t = cross([x, y, z], p).map((n) => n * 2)
  return add(add(p, t, w), cross([x, y, z], t))
}

/**
 * Num clipe, a arma de duas mãos passa pela esquerda também; as outras saem reto da direita. `palms` são esses dois pontos (CRADLE e
 * PALM) no corpo de verdade, que tem ombros mais largos que o boneco; sem elas, as do boneco.
 */
function along({ parts }, weapon, palms) {
  const usual = towards(-74)
  if (SMALL.has(weapon.group) || weapon.group === 'GROUP_MELEE' || weapon.group === 'GROUP_PETROLCAN' || weapon.group === 'GROUP_FIREEXTINGUISHER') return usual
  const moved = (bone, p) => add(spun(parts.slice(bone * 7, bone * 7 + 4), p), parts.slice(bone * 7 + 4, bone * 7 + 7))
  const [x, y, z, w] = parts.slice(RIGHT * 7, RIGHT * 7 + 4)
  const way = spun([-x, -y, -z, w], add(...(palms ?? [moved(LEFT, CRADLE), moved(RIGHT, PALM)]), -1))
  const long = Math.hypot(...way)
  const ahead = unit(way)
  // A mão que recarrega ou solta a arma não a leva junto.
  if (long < 0.15 || long > 0.55 || dot(ahead, usual.ahead) < 0.8) return usual
  const up = unit(add(usual.up, ahead, -dot(usual.up, ahead)))
  return { ahead, up, right: cross(ahead, up) }
}

/**
 * Como um ped segura o que tem na mão: onde fica a mão direita, para onde a arma aponta e onde fica a outra mão, se ela
 * também a segura. Sem valor, os braços são os de quem não tem nada.
 */
function gripOf({ weapon, aim, reloading, shot, struck, riding, pose }, palms) {
  // Num clipe quem leva a mão é ele (figure.js): a arma segue os dedos, medida aqui com o braço caído.
  if (pose !== undefined) return weapon === undefined || boxesOf(weapon) === undefined ? undefined : { hand: PALM, ...along(pose, weapon, palms) }
  const thrown = weapon?.group === 'GROUP_THROWN'
  const swing = struck ?? (thrown ? shot : undefined)
  if (swing !== undefined) {
    const t = Math.min(1, swing / STRIKE)
    if (weapon === undefined || weapon.group === 'GROUP_UNARMED') return { hand: between([0.15, 0.2, 0.32], [0.04, 0.6, 0.44], Math.sin(Math.PI * Math.min(1, t * 1.3))), other: [-0.12, 0.24, 0.34], ...towards(0) }
    const down = Math.min(1, t * 2.2)
    return { hand: between([0.24, 0.02, 0.68], [0.08, 0.46, 0.12], down * down * (3 - 2 * down)), ...towards(105 - 125 * down), empty: thrown && t > 0.25 }
  }
  if (weapon === undefined || boxesOf(weapon) === undefined) return undefined
  const small = SMALL.has(weapon.group)
  const carried = weapon.group === 'GROUP_PETROLCAN' || weapon.group === 'GROUP_FIREEXTINGUISHER'
  if (carried) return { hand: [0.27, 0.03, -0.12], ...towards(0) }
  if (weapon.group === 'GROUP_MELEE') return { hand: [0.27, 0.09, -0.12], ...towards(-35) }
  if (reloading) return small ? { hand: [0.1, 0.34, 0.25], other: [0.05, 0.33, 0.12], ...towards(35, -15) } : { hand: [0.15, 0.22, 0.2], other: [0.07, 0.33, 0.06], ...towards(20, -20) }
  if (aim !== undefined) {
    const kick = shot === undefined ? 0 : Math.max(0, 1 - shot / KICK)
    const at = towards(aim + kick * 3)
    /** Um ponto de quem aponta em frente, com os braços girados em volta do ombro até a altura para onde ele aponta. */
    const raised = ([a, b, h]) => [a, 0, LEVEL].map((n, i) => n + at.ahead[i] * (b - kick * 0.05) + at.up[i] * (h - LEVEL))
    if (small) return { hand: raised([0.1, 0.46, 0.42]), other: riding ? undefined : raised([0.05, 0.45, 0.39]), ...at }
    if (weapon.group === 'GROUP_HEAVY') return { hand: raised([0.2, 0.24, 0.42]), other: raised([0.1, 0.36, 0.42]), ...at }
    return { hand: raised([0.13, 0.2, 0.41]), other: raised([0.09, 0.4, 0.4]), ...at }
  }
  if (riding) return undefined
  return small ? { hand: [0.27, 0.1, -0.12], ...towards(-62) } : { hand: [0.15, 0.2, 0.1], other: [0.08, 0.29, 0.01], ...towards(-40, -40) }
}

/** O braço de um lado, do ombro à mão em `hand`: dá, da altura de um ponto dele com o braço solto, onde o ponto fica. */
function armTo(side, hand) {
  const from = [side * SHOULDER, 0, LEVEL]
  const way = add(hand, from, -1)
  const long = Math.max(0.12, Math.min(UPPER + FORE - 0.004, Math.hypot(...way)))
  const along = unit(way)
  // O cotovelo cai para baixo e para fora.
  const loose = [side * 0.55, -0.25, -1]
  const drop = unit(add(loose, along, -(loose[0] * along[0] + loose[1] * along[1] + loose[2] * along[2])))
  const cos = (UPPER * UPPER + long * long - FORE * FORE) / (2 * UPPER * long)
  const elbow = add(add(from, along, UPPER * cos), drop, UPPER * Math.sqrt(Math.max(0, 1 - cos * cos)))
  const fore = unit(add(add(from, along, long), elbow, -1))
  return (h) => {
    const t = Math.max(0, LEVEL - h)
    return t < UPPER ? between(from, elbow, t / UPPER) : add(elbow, fore, t - UPPER)
  }
}

/**
 * O que um ped tem na mão, ou undefined. `shift` é quanto o tronco dele foi para a frente e para cima, porque agachou ou sentou.
 * `arm` dá onde fica um ponto do braço, se ele é de um que a arma ocupa.
 */
export function heldBy(actor, [forth, raise], palms) {
  if (actor.dead) return undefined
  const grip = gripOf(actor, palms)
  if (grip === undefined) return undefined
  const [right, left] = [armTo(1, grip.hand), grip.other && armTo(-1, grip.other)]
  const moved = ([a, b, h]) => [a, b + forth, h + raise]
  /** Um ponto da arma, medido de onde a mão a segura. */
  const at = (a, b, h) => moved(add(add(add(grip.hand, grip.right, a), grip.ahead, b), grip.up, h))
  const boxes = (actor.weapon === undefined || grip.empty ? undefined : boxesOf(actor.weapon)) ?? []
  const fired = actor.shot < FLASH && actor.weapon?.group !== 'GROUP_THROWN' && boxes.length > 0
  return {
    arm: ([a, , h]) => {
      const reach = a > 0 ? right : left
      return reach && moved(reach(h))
    },
    boxes: boxes.map(([w, back, front, low, high, color]) => ({ color, corners: [-w, w].flatMap((a) => [back, front].flatMap((b) => [low, high].map((h) => at(a, b, h)))) })),
    /** A ponta do cano, enquanto o clarão de um tiro aparece, e para onde ele vai. */
    flash: fired ? { from: at(0, Math.max(...boxes.map(([, , front]) => front)), 0.045), ahead: grip.ahead, k: 1 - actor.shot / FLASH } : undefined,
  }
}

/** Os lados de uma caixa, pelos cantos na ordem em que `heldBy` os dá. */
export const SIDES = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]

/**
 * A mira no meio da tela, o acerto e as balas: as do pente e as que sobram.
 * @param {CanvasRenderingContext2D} g
 */
export function drawSights(g, { reticle, hit, reloading, ammo }, ratio) {
  const { width, height } = g.canvas
  g.save()
  if (reticle && !reloading) {
    const [x, y] = [width / 2, height / 2]
    g.beginPath()
    g.arc(x, y, 3.4 * ratio, 0, 7)
    g.fillStyle = hit ? '#ff5a4d' : '#fff'
    g.strokeStyle = 'rgba(0,0,0,.7)'
    g.lineWidth = 2 * ratio
    g.stroke()
    g.fill()
    if (hit) {
      g.beginPath()
      for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        g.moveTo(x + a * 6 * ratio, y + b * 6 * ratio)
        g.lineTo(x + a * 12 * ratio, y + b * 12 * ratio)
      }
      g.lineWidth = 3.5 * ratio
      g.stroke()
      g.lineWidth = 1.8 * ratio
      g.strokeStyle = '#fff'
      g.stroke()
    }
  }
  if (ammo !== undefined) {
    const size = 30 * ratio
    g.font = `700 ${size}px "Bahnschrift Condensed", "Arial Narrow", Arial, sans-serif`
    g.textAlign = 'right'
    g.lineJoin = 'round'
    g.lineWidth = 3.5 * ratio
    g.strokeStyle = 'rgba(0,0,0,.75)'
    let x = width - 24 * ratio
    // As que sobram ficam à direita das do pente, mais apagadas.
    for (const [text, color] of [[ammo[1], '#a9b0b8'], [reloading ? '…' : ammo[0], ammo[0] === 0 ? '#ff6b5e' : '#fff']]) {
      if (text === undefined) continue
      g.strokeText(text, x, 46 * ratio)
      g.fillStyle = color
      g.fillText(text, x, 46 * ratio)
      x -= g.measureText(text).width + 8 * ratio
    }
  }
  g.restore()
}
