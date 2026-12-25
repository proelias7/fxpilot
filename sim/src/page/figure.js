// O boneco no lugar dos peds: um corpo low poly, de poucas faces lisas, sem cabelo nem barba, com o rosto pintado, a mesma pele e
// a mesma roupa em todos. Só a cor dela muda: a de um player é a dele até trocar de roupa. As medidas são as dos ossos em sim/src/skeleton.ts.
import { heldBy, SIDES } from './weapon.js'

const SKIN = [226, 178, 140]
/** A cor de cada player, a mesma das etiquetas dele na tela e na janela (game.html e ui/src/app.css), mais forte. */
const PLAYERS = { 1: [58, 142, 240], 2: [150, 88, 236], 3: [30, 172, 158], 4: [240, 92, 160] }
/** Quanto da cor da roupa fica em cada parte: a camisa clara, a calça e o sapato escuros. */
const SHADES = { shirt: 1, trousers: 0.5, shoes: 0.3 }
/** De onde vem a luz, na câmera: da esquerda, de cima e de trás dela. Assim todo lado do boneco tem faces claras e escuras. */
const LIGHT = [-0.46, 0.7, -0.55]

function hsl(hue, saturation, light) {
  const k = (n) => (n + hue / 30) % 12
  const a = saturation * Math.min(light, 1 - light)
  return [0, 8, 4].map((n) => 255 * (light - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))
}

/**
 * A cor da roupa. A de um player é a dele, e cada roupa que ele troca tem outra, fora dos tons dos quatro (do verde-água ao rosa),
 * para ninguém parecer outro player. A dos outros peds é apagada, para os players se destacarem.
 */
function clothColor({ player, outfit }) {
  if (PLAYERS[player] && outfit === 0) return PLAYERS[player]
  if (!player) return hsl(outfit % 360, 0.22, 0.44)
  // Na proporção áurea, roupas seguidas caem em tons distantes; a luz separa as que voltam para perto.
  return hsl((350 + ((outfit * 0.618034 + player * 0.25) % 1) * 165) % 360, 0.62, [0.46, 0.35, 0.56][outfit % 3])
}

/** Quem vai numa moto: a coxa para a frente, a canela para trás e as mãos no guidão. */
function seated([a, b, h]) {
  if (h > 0.41 || (h > -0.05 && Math.abs(a) < 0.19)) return [a, b + Math.max(0, h) * 0.3, h]
  if (h > -0.2 && Math.abs(a) >= 0.19) return [a * 1.05, b + 0.12 + (0.41 - h) * 0.92, 0.41 - (0.41 - h) * 0.38]
  const [thigh, shin] = [Math.min(0.43, -0.05 - h), Math.max(0, -0.48 - h)]
  return [a * 1.7, b + thigh * 0.9 - shin * 0.35, -0.05 - thigh * 0.42 - shin * 0.92]
}

/** Quem anda agachado: o quadril desce, os joelhos dobram e o tronco vai para a frente. */
function crouching([a, b, h]) {
  if (Math.abs(a) >= 0.19 || h > -0.05) {
    const [sin, cos, up] = [Math.sin(0.38), Math.cos(0.38), h + 0.05]
    return [a, b * cos + up * sin, -0.33 + up * cos - b * sin]
  }
  const [thigh, shin, foot] = [Math.min(0.43, -0.05 - h), Math.min(0.45, Math.max(0, -0.48 - h)), Math.max(0, -0.93 - h)]
  return [a * 1.15, b + thigh * 0.748 - shin * 0.715, -0.33 - thigh * 0.664 - shin * 0.699 - foot]
}

/** Gira (frente, cima) em volta de uma junta. */
function turn(b, h, [joint, height], angle) {
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)]
  return [joint + (b - joint) * cos - (h - height) * sin, height + (b - joint) * sin + (h - height) * cos]
}

/**
 * Quem está no ar: os joelhos sobem e os braços abrem, conforme `lift`, de 0 a 1. `split` é quanto ele vinha andando: um
 * pulo na corrida leva uma perna à frente e deixa a outra atrás.
 */
function leaping(lift, split) {
  return ([a, b, h]) => {
    const [leg, side] = [Math.abs(a) < 0.19, Math.sign(a)]
    if (leg ? h > -0.05 : h > 0.41) return [a, b, h]
    if (leg) {
      if (h < -0.48) [b, h] = turn(b, h, [0.015, -0.48], -lift * (1.15 - 0.25 * split * side))
      return [a, ...turn(b, h, [0, -0.05], lift * (0.65 + 0.55 * split * side))]
    }
    const out = side * (0.41 - h) * 0.5 * lift
    if (h < 0.15) [b, h] = turn(b, h, [-0.01, 0.15], 0.7 * lift)
    return [a + out, ...turn(b, h, [0, 0.41], lift * (0.75 - 0.75 * split * side))]
  }
}

/** Como o corpo de um ped está: dá, de cada ponto dele em pé, onde o ponto fica, e a arma na mão dele. */
function poseOf(actor) {
  const { sway, air = 0, landing = 0 } = actor
  const near = Math.min(1, air / 0.45)
  const lift = near * near * (3 - 2 * near)
  // Quem pousa dobra os joelhos como quem agacha, menos se já segue correndo.
  const squat = Math.max(actor.low ? 1 : 0, landing * 0.8 * (1 - sway * 0.5)) * (1 - lift)
  let pose = seated
  if (actor.dead) pose = stride(actor)
  else if (!actor.riding) {
    const step = stride({ ...actor, sway: sway * (1 - lift) })
    const leap = lift > 0 ? leaping(lift, sway) : (point) => point
    pose = squat === 0 ? (point) => leap(step(point)) : (point) => {
      const from = leap(step(point))
      const to = crouching(from)
      return from.map((n, axis) => n + (to[axis] - n) * squat)
    }
  }
  // O ombro de quem agacha ou vai numa moto: o ponto [0, 0, 0.41] em `crouching` e em `seated`.
  const held = heldBy(actor, actor.riding ? [0.12, 0] : [0.17 * squat, -0.31 * squat])
  return { held, swing: held === undefined ? pose : (point) => (Math.abs(point[0]) >= 0.19 && point[2] <= 0.41 && held.arm(point)) || pose(point) }
}

/**
 * O passo de quem anda: as pernas e os braços balançam conforme o chão percorrido, então quem para, para no lugar. `sway`
 * é quanto do passo aparece, para ele começar e acabar aos poucos, e `rush`, quanto ele corre.
 */
function stride({ walked, sway, rush = 0 }) {
  if (!sway) return (point) => point
  const phase = walked * 2.6
  /** De quem anda a quem corre. */
  const between = (walk, run) => (walk + (run - walk) * rush) * sway
  const lean = (b, h) => turn(b, h, [0, -0.05], between(-0.02, -0.16))
  return ([a, b, h]) => {
    const leg = Math.abs(a) < 0.19
    if (leg ? h > -0.05 : h > 0.41) return [a, ...lean(b, h)]
    // A perna de um lado vai com o braço do outro.
    const side = Math.sign(a) * (leg ? 1 : -1)
    // O joelho dobra enquanto a perna vem de trás, e o cotovelo fica dobrado.
    if (leg && h < -0.48) [b, h] = turn(b, h, [0.015, -0.48], -Math.max(between(0.06, 0.2), Math.cos(phase) * side * between(0.85, 1.5)))
    if (!leg && h < 0.15) [b, h] = turn(b, h, [-0.01, 0.15], between(0.22, 1.45))
    if (leg) return [a, ...turn(b, h, [0, -0.05], Math.sin(phase) * side * between(0.38, 0.56) + between(0.04, 0.12))]
    return [a, ...lean(...turn(b, h, [0, 0.41], Math.sin(phase) * side * between(0.28, 0.46) - between(0, 0.28)))]
  }
}

/** Os ossos da pose de um clipe, na ordem em que ela os traz (POSED, em sim/src/skeleton.ts). O L e o R são os lados do ped. */
const BONE = Object.fromEntries(
  ('root pelvis thighL calfL footL thighR calfR footR spineRoot spine0 spine1 spine2 spine3 ' +
    'clavicleL armL forearmL handL clavicleR armR forearmR handR neck head').split(' ').map((name, i) => [name, i]),
)
/** O ponto do boneco em pé em que a parte de cada osso começa, e um para onde ela vai: por eles se sabe como o passo a gira. */
const SPANS = (() => {
  const trunk = [[0, 0, 0.1], [0, 0, 0.4]]
  const limbs = (side) => [
    [[side * 0.1, 0, -0.08], [side * 0.11, 0, -0.47]], [[side * 0.11, 0, -0.485], [side * 0.11, -0.02, -0.9]], [[side * 0.11, -0.02, -0.92], [side * 0.12, 0.12, -0.96]],
  ]
  const arm = (side) => [trunk, [[side * 0.2, 0, 0.41], [side * 0.25, -0.01, 0.15]], [[side * 0.25, -0.01, 0.149], [side * 0.27, 0.05, -0.08]], [[side * 0.27, 0.05, -0.08], [side * 0.275, 0.07, -0.15]]]
  return [undefined, trunk, ...limbs(-1), ...limbs(1), trunk, trunk, trunk, trunk, trunk, ...arm(-1), ...arm(1), trunk, trunk]
})()
/** Quanto cada osso dos braços gira em volta de si mesmo em quem está de braços caídos: um pouco mais a cada junta, até a mão. */
const TWISTS = { [BONE.armR]: 0.35, [BONE.forearmR]: 0.85, [BONE.handR]: 1.15, [BONE.armL]: -0.35, [BONE.forearmL]: -0.85, [BONE.handL]: -1.15 }
/** Onde cada osso fica no boneco em pé: os de BONES, em sim/src/skeleton.ts. */
const JOINTS = [
  [0, 0, 0], [0, 0, 0], [-0.1, 0, -0.08], [-0.11, 0, -0.48], [-0.11, -0.02, -0.9], [0.1, 0, -0.08], [0.11, 0, -0.48], [0.11, -0.02, -0.9], [0, 0, 0], [0, 0, 0.03], [0, 0, 0.1], [0, 0, 0.22], [0, 0, 0.36],
  [-0.08, 0, 0.44], [-0.2, 0, 0.42], [-0.25, -0.01, 0.16], [-0.27, 0.05, -0.08], [0.08, 0, 0.44], [0.2, 0, 0.42], [0.25, -0.01, 0.16], [0.27, 0.05, -0.08], [0, 0, 0.52], [0, 0.02, 0.66],
]
/** Os que seguem o passo do ped, e não o clipe, quando este só move da cintura para cima. */
const LEGS = new Set(['root', 'pelvis', 'thighL', 'calfL', 'footL', 'thighR', 'calfR', 'footR', 'spineRoot'].map((name) => BONE[name]))

/** Leva um ponto do ped em pé para onde o osso `bone` o põe na pose. */
function carried({ parts }, bone, [a, b, h]) {
  const [x, y, z, w, da, db, dh] = parts.slice(bone * 7, bone * 7 + 7)
  // Duas vezes o produto vetorial do giro com o ponto.
  const [ta, tb, th] = [2 * (y * h - z * b), 2 * (z * a - x * h), 2 * (x * b - y * a)]
  return [a + w * ta + y * th - z * tb + da, b + w * tb + z * ta - x * th + db, h + w * th + x * tb - y * ta + dh]
}

const times = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz,
]
const back = ([x, y, z, w]) => [-x, -y, -z, w]
const steady = (turn) => {
  const length = Math.hypot(...turn) || 1
  return turn.map((n) => n / length)
}
/** Gira um ponto. */
function spun([x, y, z, w], [a, b, h]) {
  const [ta, tb, th] = [2 * (y * h - z * b), 2 * (z * a - x * h), 2 * (x * b - y * a)]
  return [a + w * ta + y * th - z * tb, b + w * tb + z * ta - x * th, h + w * th + x * tb - y * ta]
}
/** O menor giro que leva uma direção à outra. */
function toward(from, to) {
  const [a, b] = [unit(from), unit(to)]
  return steady([...cross(a, b), 1 + dot(a, b)])
}
const plus = (p, q) => p.map((n, i) => n + q[i])

/**
 * O corpo de quem veste peças de verdade, que tem as medidas dos peds do jogo: de cada osso, quanto ele girou desde o boneco em
 * pé e onde ele está. `rest` vem com a peça (Rest, em sim/src/skeleton.ts).
 */
function bodyOf(actor, swing, { parents, turns, places }, held) {
  const { pose } = actor
  const lean = pose === undefined || pose.whole ? undefined : leaning(actor)
  const tilt = lean && toward([0, 0, 1], minus(lean([0, 0, 1]), lean([0, 0, 0])))
  const step = (bone) => {
    const span = SPANS[bone]
    if (span === undefined) return [0, 0, 0, 1]
    const change = toward(minus(span[1], span[0]), minus(swing(span[1]), swing(span[0])))
    // Sem nada nas mãos, as palmas ficam viradas para as coxas, e não para a frente, como no modelo.
    const twist = held ? 0 : (TWISTS[bone] ?? 0) / 2
    return twist === 0 ? change : times(change, [...unit(minus(span[0], span[1])).map((n) => n * Math.sin(twist)), Math.cos(twist)])
  }
  const changes = parents.map((_, bone) => {
    if (pose === undefined || (!pose.whole && LEGS.has(bone))) return step(bone)
    const own = pose.parts.slice(bone * 7, bone * 7 + 4)
    const to = tilt === undefined ? own : times(tilt, own)
    if (pose.weight === 1) return to
    const from = step(bone)
    const side = from.reduce((sum, n, i) => sum + n * to[i], 0) < 0 ? -1 : 1
    return steady(from.map((n, i) => n * (1 - pose.weight) + to[i] * side * pose.weight))
  })
  const at = (bone) => places.slice(bone * 3, bone * 3 + 3)
  // De pé e andando, a sola fica plana, como o modelo a traz: o pé do boneco é que aponta para baixo.
  const flat = (bone) => (bone === BONE.footL || bone === BONE.footR) && (pose === undefined || !pose.whole)
  const skins = changes.map((change, bone) => times(change, flat(bone) ? [0, 0, 1, 0] : turns.slice(bone * 4, bone * 4 + 4)))
  // O quadril desce com quem agacha, e um clipe leva o corpo inteiro.
  const sunk = swing([0, 0, 0])
  const root = pose?.whole ? pose.parts.slice(4, 7).map((n, i) => sunk[i] + (n - sunk[i]) * pose.weight) : sunk
  const spots = []
  for (let bone = 0; bone < parents.length; bone++) {
    const above = parents[bone]
    spots.push(above < 0 ? plus(at(bone), root) : plus(spots[above], spun(skins[above], minus(at(bone), at(above)))))
  }
  // Com as pernas abertas no passo, o quadril desce até o pé mais baixo pisar no chão; quem corre sai um pouco dele.
  if (pose === undefined && actor.sway > 0 && !actor.low && !actor.riding && !actor.dead && !actor.air) {
    const above = Math.min(...[BONE.footL, BONE.footR].map((foot) => spots[foot][2] - at(foot)[2]))
    for (const spot of spots) spot[2] -= Math.max(0, above) * actor.sway * (1 - 0.6 * (actor.rush ?? 0))
  }
  return { changes, skins, spots, at }
}

/** Junta aos ossos do corpo os dos dedos, que só um clipe move; sem ele, vão com a mão como estão no modelo. */
function addFingers({ pose }, { fingers }, skins, spots, at) {
  if (fingers === undefined) return
  const [body, four] = [skins.length, (list, i) => list.slice(i * 4, i * 4 + 4)]
  const spotOf = (bone) => (bone < body ? at(bone) : fingers.places.slice((bone - body) * 3, (bone - body) * 3 + 3))
  fingers.parents.forEach((above, i) => {
    const own = pose?.fingers?.[i]
    let skin = skins[above]
    if (own) {
      const [bind, rest] = [four(fingers.binds, i), four(fingers.turns, i)]
      const side = own.reduce((sum, n, k) => sum + n * rest[k], 0) < 0 ? -1 : 1
      const turn = pose.weight === 1 ? own : steady(rest.map((n, k) => n * (1 - pose.weight) + own[k] * side * pose.weight))
      skin = times(times(times(skin, bind), times(turn, back(rest))), back(bind))
    }
    spots.push(plus(spots[above], spun(skins[above], minus(spotOf(body + i), spotOf(above)))))
    skins.push(steady(skin))
  })
}

/** Do que é o corpo do boneco, o que as peças de verdade tomam o lugar: por componente (SLOTS, em sim/src/clothes.ts). */
const [HEAD, ARMS, TROUSERS, SHOES, SHIRT, TOP] = [0, 3, 4, 6, 8, 11]

/** Se um trecho do boneco ainda aparece. `sleeves` é até onde as peças cobrem o braço e o antebraço, e `topless`, se o script tirou a camisa do ped: aí o peito é o das outras peças. */
function shows({ kind }, segment, slots, sleeves, topless) {
  if (kind === 'head') return !slots.has(HEAD)
  if (kind === 'leg') return !slots.has(TROUSERS)
  if (kind === 'foot') return !slots.has(SHOES)
  const chest = slots.has(TOP) || (topless && (slots.has(SHIRT) || slots.has(ARMS)))
  if (kind === 'torso') return !chest
  if (slots.has(ARMS)) return false
  if (kind === 'hand') return true
  // O primeiro trecho do braço é o ombro, dois são de cima e dois do antebraço.
  return segment === 0 ? !chest : segment < 3 ? sleeves[0] < segment * 0.5 - 0.25 : sleeves[1] < (segment - 2) * 0.5 - 0.25
}

/** A cor, de 0 a 1, de uma peça que só empresta a forma à roupa que falta: a mesma que o boneco teria nela. */
export function plainColor(actor, slot) {
  const shade = slot === TROUSERS ? SHADES.trousers : slot === SHOES ? SHADES.shoes : SHADES.shirt
  return clothColor(actor).map((n) => (n * shade) / 255)
}

/**
 * Um ped com peças de verdade, para a placa de vídeo (props.js): `bones` leva os pontos delas, uma matriz de 3 linhas por osso, e
 * `solids` é o que sobra do boneco e o que ele segura, em triângulos, por cor. De um ped que uma resource traz inteiro (`whole`) não sobra nada. `pieces` são as formas das peças que já chegaram.
 */
export function wornFigure(actor, pieces) {
  const { swing, held } = poseOf(actor)
  const { rest } = pieces[0]
  const slots = new Set(pieces.map(({ slot }) => slot))
  const sleeves = [0, 1].map((i) => Math.max(...pieces.filter(({ slot }) => slot === TOP || slot === SHIRT).map((piece) => piece.sleeves[i]), 0))
  const { changes, skins, spots, at } = bodyOf(actor, swing, rest, held !== undefined)
  // Um salto alto desce além do chão: o jogo ergue quem o calça.
  const lift = actor.dead ? 0 : Math.max(0, -0.995 - (pieces.find(({ slot }) => slot === SHOES) ?? pieces.find(({ slot }) => slot === TROUSERS))?.sole || 0)
  const joints = [...skins.keys()].map(at)
  addFingers(actor, rest, skins, spots, at)
  joints.push(...(rest.fingers === undefined ? [] : rest.fingers.parents.map((_, i) => rest.fingers.places.slice(i * 3, i * 3 + 3))))
  const bones = new Float32Array(skins.length * 12)
  skins.forEach((skin, bone) => {
    const [x, y, z] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => spun(skin, axis))
    const from = spun(skin, joints[bone])
    for (let row = 0; row < 3; row++) bones.set([x[row], y[row], z[row], spots[bone][row] - from[row] + (row === 2 ? lift : 0)], bone * 12 + row * 4)
  })
  /** Leva um ponto do boneco em pé para onde os ossos do corpo o põem. */
  const carry = (point, over) => {
    const places = over.map((bone) => plus(spots[bone], spun(changes[bone], minus(point, JOINTS[bone]))))
    const to = [0, 1, 2].map((axis) => places.reduce((sum, place) => sum + place[axis], 0) / places.length)
    return [to[0], to[1], to[2] + lift]
  }

  const solids = new Map()
  const face = (points, color) => {
    const key = color.join()
    if (!solids.has(key)) solids.set(key, { color: color.map((n) => n / 255), points: [] })
    for (let i = 1; i + 1 < points.length; i++) solids.get(key).points.push(...points[0], ...points[i], ...points[i + 1])
  }
  for (const part of actor.whole ? [] : bodyParts(actor)) {
    const rings = corners(part, (point) => point).map((ring, i) => ring.map((point) => carry(point, part.bones[i])))
    // O que aparece por baixo de uma peça de verdade é pele.
    const bare = part.kind === 'arm' && (slots.has(TOP) || slots.has(SHIRT))
    const shown = rings.slice(1).map((_, i) => shows(part, i, slots, sleeves, actor.topless))
    shown.forEach((seen, i) => {
      if (!seen) return
      const color = bare ? SKIN : part.colors[Math.min(i, part.colors.length - 1)]
      rings[i].forEach((corner, k) => {
        const next = (k + 1) % rings[i].length
        face([corner, rings[i][next], rings[i + 1][next], rings[i + 1][k]], color)
      })
      if (!shown[i - 1]) face(rings[i], color)
      if (!shown[i + 1]) face(rings[i + 1], color)
    })
  }
  // O rosto fica um pouco à frente da cabeça, cada tinta por cima da anterior.
  if (!actor.whole && !slots.has(HEAD)) FACE.forEach(({ points, color }, i) => face(points.map(([a, b, h]) => carry([a, b + 0.002 + i * 0.0004, h], [BONE.head])), color))

  // O que ele segura vai com a mão do corpo, e não com a do boneco.
  const hand = BONE.handR
  const slip = minus(spots[hand], swing([0.27, 0.05, -0.08]))
  const grip = (point) => (actor.pose === undefined ? [point[0] + slip[0], point[1] + slip[1], point[2] + slip[2] + lift] : carry(point, [hand]))
  for (const { corners, color } of held?.boxes ?? []) for (const side of SIDES) face(side.map((i) => grip(corners[i])), color)
  return { bones, solids: [...solids.values()], flash: held?.flash && ((g, spot, put, nearest) => drawFlash(g, held.flash, (point) => spot(grip(point)), put, nearest)) }
}

/** O que o jeito de o ped estar faz com o tronco inteiro: quem agacha ou vai numa moto leva junto a parte de cima de um clipe. */
function leaning(actor) {
  if (actor.riding) return ([a, b, h]) => [a, b + Math.max(0, h) * 0.3, h]
  if (!actor.low || actor.dead) return (point) => point
  const [sin, cos] = [Math.sin(0.38), Math.cos(0.38)]
  return ([a, b, h]) => [a, b * cos + (h + 0.05) * sin, -0.33 + (h + 0.05) * cos - b * sin]
}

/**
 * Leva os pontos de um anel de `bones` para onde eles ficam: num clipe, com os ossos dele, a média de dois numa junta;
 * sem clipe, ou nas pernas de um só da parte de cima, com `swing`.
 */
function moverOf(actor, swing) {
  const { pose } = actor
  if (pose === undefined) return () => swing
  const lean = pose.whole ? (point) => point : leaning(actor)
  return (bones) => {
    if (!pose.whole && bones.every((bone) => LEGS.has(bone))) return swing
    return (point) => {
      const places = bones.map((bone) => (!pose.whole && LEGS.has(bone) ? swing(point) : lean(carried(pose, bone, point))))
      const to = [0, 1, 2].map((axis) => places.reduce((sum, place) => sum + place[axis], 0) / places.length)
      if (pose.weight === 1) return to
      const from = swing(point)
      return to.map((value, axis) => from[axis] + (value - from[axis]) * pose.weight)
    }
  }
}

/**
 * As partes do corpo. Cada uma é uma fila de anéis [direita, frente, cima, meia largura, meia profundidade], medidos da
 * origem do ped, com o contorno `sides` (OUTLINES). `bones` são os ossos que levam cada anel, `over` é uma parte por cima de
 * outra, e `colors`, a cor de cada trecho entre dois anéis.
 */
function bodyParts(actor) {
  const { female } = actor
  const cloth = clothColor(actor)
  const [shirt, trousers, shoes] = [SHADES.shirt, SHADES.trousers, SHADES.shoes].map((shade) => cloth.map((n) => n * shade))
  const parts = []
  const add = (kind, sides, rings, colors, bones, over = 0, arm = 0) =>
    parts.push({ kind, sides, rings, colors: Array.isArray(colors[0]) ? colors : [colors], bones: bones.split(' ').map((ring) => ring.split('+').map((name) => BONE[name])), over, arm })

  for (const side of [-1, 1]) {
    const of = side < 0 ? 'L' : 'R'
    const thigh = female ? 0.088 : 0.084
    add('leg', 6, [
      [side * 0.078, 0, -0.03, thigh * 0.86, 0.09],
      [side * 0.086, 0.004, -0.17, thigh, 0.094],
      [side * 0.102, 0.015, -0.48, 0.058, 0.062],
      [side * 0.106, -0.01, -0.63, 0.057, 0.066],
      [side * 0.11, -0.02, -0.91, 0.04, 0.046],
    ], trousers, `pelvis+thigh${of} thigh${of} thigh${of}+calf${of} calf${of} calf${of}`)
    add('foot', 6, [
      [side * 0.112, -0.085, -0.935, 0.036, 0.04],
      [side * 0.114, 0.03, -0.925, 0.046, 0.055],
      [side * 0.122, 0.15, -0.957, 0.04, 0.026],
    ], shoes, `foot${of} foot${of} foot${of}`)
    const shoulder = female ? 0.191 : 0.206
    add('arm', 6, [
      [side * (shoulder - 0.1), 0, 0.424, 0.036, 0.062],
      [side * (shoulder - 0.012), 0, 0.392, 0.05, 0.07],
      [side * (shoulder + 0.014), -0.005, 0.28, 0.048, 0.056],
      [side * (shoulder + 0.03), -0.01, 0.15, 0.041, 0.045],
      [side * (shoulder + 0.045), 0.02, 0.03, 0.039, 0.043],
      [side * (shoulder + 0.058), 0.05, -0.09, 0.026, 0.03],
    ], [shirt, shirt, SKIN, SKIN, SKIN], `clavicle${of} clavicle${of}+arm${of} arm${of} arm${of}+forearm${of} forearm${of} forearm${of}+hand${of}`, 0, side)
    add('hand', 4, [
      [side * (shoulder + 0.058), 0.05, -0.085, 0.024, 0.036],
      [side * (shoulder + 0.062), 0.06, -0.14, 0.028, 0.048],
      [side * (shoulder + 0.058), 0.07, -0.19, 0.018, 0.034],
    ], SKIN, `hand${of} hand${of} hand${of}`, 0, side)
  }
  const [waist, chest] = female ? [0.118, 0.148] : [0.142, 0.178]
  add('leg', 8, [
    [0, 0, 0.09, waist + 0.006, 0.1],
    [0, 0, -0.03, female ? 0.178 : 0.17, 0.116],
    [0, 0, -0.11, female ? 0.13 : 0.12, 0.09],
  ], trousers, 'spine0+pelvis pelvis pelvis')
  add('torso', 8, [
    [0, 0, 0.07, waist + 0.012, 0.106],
    [0, 0, 0.16, waist, 0.1],
    [0, female ? 0.026 : 0.008, 0.31, chest, female ? 0.132 : 0.124],
    [0, 0, 0.405, chest - 0.012, 0.1],
    [0, -0.004, 0.485, 0.076, 0.066],
  ], shirt, 'spine0+pelvis spine1 spine2 spine3 spine3')
  add('head', 6, [[0, -0.004, 0.45, 0.058, 0.06], [0, 0.004, 0.57, 0.053, 0.056]], SKIN, 'spine3+neck head')

  add('head', 'head', [
    [0, 0.034, 0.538, 0.036, 0.042],
    [0, 0.02, 0.575, 0.064, 0.082],
    [0, 0.01, 0.645, 0.08, 0.1],
    [0, 0.002, 0.725, 0.086, 0.106],
    [0, -0.006, 0.785, 0.07, 0.088],
    [0, -0.01, 0.82, 0.034, 0.046],
  ], SKIN, 'head head head head head head')
  // Dá um perfil ao rosto.
  add('head', 4, [[0, 0.098, 0.684, 0.005, 0.006], [0, 0.111, 0.647, 0.011, 0.013], [0, 0.1, 0.634, 0.008, 0.006]], SKIN, 'head head head', 0.06)
  return parts
}

/** Quanto a frente do rosto avança na altura `h`: a dos anéis da cabeça, em bodyParts. */
function faceAt(h) {
  const rings = [[0.538, 0.073], [0.575, 0.097], [0.645, 0.104], [0.725, 0.102], [0.785, 0.077]]
  const i = Math.max(1, rings.findIndex(([height]) => h <= height))
  const [[low, back], [high, front]] = [rings[i - 1], rings[i]]
  return back + ((h - low) / (high - low)) * (front - back) + 0.0005
}

const mix = (color, other, amount) => color.map((n, i) => n + (other[i] - n) * amount)
const oval = (a, h, w, l, points = 10) => Array.from({ length: points }, (_, i) => [a + Math.cos((i / points) * 2 * Math.PI) * w, h + Math.sin((i / points) * 2 * Math.PI) * l])

/** O rosto, só pintado na frente da cabeça: olhos, sobrancelhas, nariz e boca, cada um por cima do anterior. */
const FACE = (() => {
  const painted = []
  const paint = (points, color) => painted.push({ points: points.map(([a, h]) => [a, faceAt(h), h]), color, over: 0.05 + painted.length * 0.0005 })
  const brow = mix(SKIN, [34, 24, 20], 0.86)
  for (const side of [-1, 1]) {
    paint(oval(side * 0.025, 0.681, 0.0125, 0.0066), [240, 238, 232])
    paint(oval(side * 0.025, 0.681, 0.0058, 0.0062), [78, 52, 36])
    paint(oval(side * 0.025, 0.681, 0.0028, 0.003, 6), [18, 16, 18])
    paint([[0.01, 0.699], [0.026, 0.705], [0.041, 0.7], [0.04, 0.704], [0.026, 0.711], [0.01, 0.706]].map(([a, h]) => [side * a, h]), brow)
  }
  const shade = mix(SKIN, [70, 30, 20], 0.26)
  paint([[0.004, 0.676], [0.015, 0.643], [0.009, 0.636], [-0.009, 0.636], [-0.015, 0.643], [-0.004, 0.676]], shade)
  const lips = mix(SKIN, [150, 48, 52], 0.5)
  paint([[-0.021, 0.61], [-0.006, 0.6155], [0, 0.614], [0.006, 0.6155], [0.021, 0.61], [0.009, 0.6025], [-0.009, 0.6025]], lips)
  paint([[-0.021, 0.61], [0, 0.6112], [0.021, 0.61], [0, 0.6086]], mix(lips, [40, 14, 16], 0.6))
  return painted
})()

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

/** Os cantos de cada anel de uma parte, com o ped como `swing` o põe: o anel fica atravessado ao caminho entre o de antes e o de depois. */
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

/** Um polígono sem a parte dele que está atrás da câmera: some só o pedaço, e não a face inteira de repente. */
function clipped(points, nearest) {
  if (points.every((p) => p[2] >= nearest)) return points
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length]
    const kept = p[2] >= nearest ? [p] : []
    if (p[2] >= nearest === q[2] >= nearest) return kept
    const k = (p[2] - nearest) / (p[2] - q[2])
    return [...kept, p.map((n, axis) => n + (q[axis] - n) * k)]
  })
}

/**
 * Desenha um ped. `spot` leva um ponto dele (direita, frente, cima) à câmera, e `put`, dela à tela.
 * @param {CanvasRenderingContext2D} g
 */
export function drawFigure(g, actor, spot, put, nearest) {
  drawBody(g, actor, poseOf(actor), bodyParts(actor), spot, put, nearest)
}

/** Onde ficam os ombros de quem se vê pelos próprios olhos, abaixo e atrás deles, e a altura deles no ped. */
const [BELOW, BEHIND, LEVEL] = [0.17, 0.04, 0.41]

/** O que o player vê de si mesmo em primeira pessoa: a arma e os braços que a seguram, sempre no mesmo lugar da tela. */
export function drawHands(g, actor, put, nearest) {
  const ready = actor.aim === undefined && actor.shot === undefined && !actor.reloading
  // Sem mirar, a arma fica mais baixa, com o cano para cima; parada ou não, ela só balança um pouco com o passo.
  const [aside, low] = ready ? [0.05, 0.07 + Math.abs(Math.sin(actor.walked * 2.6)) * 0.012 * actor.sway] : [0, 0]
  const held = heldBy({ ...actor, aim: ready ? 8 : 0, low: false }, [0, 0])
  if (held === undefined) return
  const raised = actor.reloading ? 0.16 : 0
  const spot = ([a, b, h]) => [a + aside, h - LEVEL - BELOW - low + raised, b - BEHIND]
  const arms = bodyParts(actor).filter(({ arm }) => arm && held.arm([arm, 0, 0]))
  drawBody(g, { ...actor, pose: undefined }, { held, swing: (point) => held.arm(point) }, arms, spot, put, nearest)
}

function drawBody(g, actor, { swing, held }, parts, spot, put, nearest) {
  const mover = moverOf(actor, swing)
  // O que ele segura vai com a mão do clipe.
  const hand = actor.pose === undefined ? (point) => point : moverOf({ ...actor, pose: { ...actor.pose, weight: 1 } }, swing)([BONE.handR])
  const faces = []
  /** Uma face lisa, se está virada para a câmera. `inside` é um ponto dentro do corpo, que diz qual lado é o de fora. */
  const face = (points, inside, color, over) => {
    if (points.every((p) => p[2] < nearest)) return
    const middle = [0, 1, 2].map((n) => points.reduce((sum, p) => sum + p[n], 0) / points.length)
    let normal = unit(cross(minus(points[1], points[0]), minus(points.at(-1), points[0])))
    if (dot(normal, minus(middle, inside)) < 0) normal = normal.map((n) => -n)
    if (dot(normal, middle) >= 0) return
    const light = 0.6 + 0.52 * Math.max(0, dot(normal, LIGHT))
    faces.push({ points: clipped(points, nearest), far: Math.hypot(...middle) - over, color: `rgb(${color.map((n) => Math.round(Math.min(255, n * light))).join(',')})` })
  }
  for (const part of parts) {
    // Num clipe os ossos levam cada canto do ped em pé: o braço que gira leva junto o lado dele.
    const rings = actor.pose === undefined ? corners(part, swing).map((ring) => ring.map(spot)) : corners(part, (point) => point).map((ring, i) => ring.map((point) => spot(mover(part.bones[i])(point))))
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

  const head = mover([BONE.head])
  const at = (point) => spot(head(point))
  if (parts.some(({ sides }) => sides === 'head')) for (const { points, color, over } of FACE) face(points.map(at), at([0, 0, 0.67]), color, over)

  for (const { corners, color } of held?.boxes ?? []) {
    const seen = corners.map((point) => spot(hand(point)))
    const inside = [0, 1, 2].map((n) => seen.reduce((sum, p) => sum + p[n], 0) / seen.length)
    for (const side of SIDES) face(side.map((i) => seen[i]), inside, color, 0.02)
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
  if (held?.flash !== undefined) drawFlash(g, held.flash, (point) => spot(hand(point)), put, nearest)
}

/** O clarão na ponta do cano: uma estrela que se alonga para onde o tiro vai. */
function drawFlash(g, { from, ahead, k }, spot, put, nearest) {
  const [at, tip] = [from, from.map((n, i) => n + ahead[i] * 0.3 * k)].map(spot)
  if (at[2] < nearest || tip[2] < nearest) return
  const [[x, y], [tx, ty], [rx, ry]] = [put(at), put(tip), put([at[0] + 0.1, at[1], at[2]])]
  const size = Math.hypot(rx - x, ry - y) * (0.5 + k * 0.5)
  for (const [scale, color] of [[1, 'rgba(255,176,64,.75)'], [0.5, 'rgba(255,248,214,.95)']]) {
    g.beginPath()
    for (let i = 0; i < 16; i++) {
      const [angle, r] = [(i / 16) * 2 * Math.PI, size * scale * (i % 2 === 0 ? 1 : 0.42)]
      // Do lado para onde ele vai, a estrela chega até `tip`.
      const along = Math.max(0, Math.cos(angle)) * scale * (i % 2 === 0 ? 1 : 0.6)
      const way = Math.atan2(ty - y, tx - x)
      g.lineTo(x + Math.cos(angle + way) * r + (tx - x) * along, y + Math.sin(angle + way) * r + (ty - y) * along)
    }
    g.closePath()
    g.fillStyle = color
    g.fill()
  }
}
