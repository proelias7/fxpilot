// node --test sim/test/driving.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Driving, type Obstacle, overlap, RELEASED, STOCK, type Terrain } from '../src/game/driving.ts'
import { GameMap } from '../src/geometry/map.ts'
import { completed, type Handling, readHandlings, topSpeedOf } from '../src/handling.ts'

type P = readonly [number, number, number]
const FRAME = 1 / 60
const BOX = [-1, -2.3, -0.6, 1, 2.3, 0.7] as const
const AXLES = { front: 1.4, rear: -1.4, side: 0.8, base: -0.6 }
const KNOWN = { kind: 'CAR', type: 6, speed: 48, acceleration: 0.3, braking: 0.8, traction: 2.3, heavy: 0.47, side: 0.8 } as const
const stock = completed(undefined, KNOWN)
const withThe = (changes: Record<string, number | P>): Handling => new Map([...stock, ...Object.entries(changes)])
const VOID: Terrain = { empty: true, floor: () => undefined, ray: () => undefined }

const place = (handling = stock, at: P = [0, 0, 0.6], bike = false) => new Driving([...at], [1, 0, 0, 0, 1, 0, 0, 0, 1], BOX, AXLES, handling, bike)
/** Roda até `until` ou por `most` segundos; devolve quantos passaram. */
function run(car: Driving, most: number, pedals = {}, { terrain = VOID, near = () => [] as Obstacle[], until = () => false, tune = {} } = {}): number {
  let passed = 0
  while (passed < most && !until()) {
    car.turn(FRAME, { ...RELEASED, ...pedals }, { ...STOCK, ...tune }, terrain, near())
    passed += FRAME
  }
  return passed
}
const sprint = (car: Driving, speed: number) => run(car, 60, { gas: 1 }, { until: () => car.forward >= speed })
const stopFrom = (car: Driving, speed: number) => {
  sprint(car, speed)
  const from = car.at[1]
  run(car, 60, { brake: 1 }, { until: () => car.forward < 0.2 })
  return car.at[1] - from
}

const quad = (a: P, b: P, c: P, d: P) => [...a, ...b, ...c, ...a, ...c, ...d]
/** Uma pista de 20 m de largura que acaba em y = 50 numa queda de 3 m, com uma rampa de y = 100 a 110, uma parede em y = 200 e um poste. */
const track = new GameMap()
track.add(Float32Array.from([
  ...quad([-10, -20, 5], [10, -20, 5], [10, 50, 5], [-10, 50, 5]),
  ...quad([-10, 50, 2], [10, 50, 2], [10, 300, 2], [-10, 300, 2]),
  ...quad([-10, 100, 2], [10, 100, 2], [10, 110, 4], [-10, 110, 4]),
  ...quad([-10, 200, 2], [10, 200, 2], [10, 200, 8], [-10, 200, 8]),
]))

test('parado, ele dorme na altura do modelo', () => {
  const car = place()
  run(car, 2)
  assert.ok(car.asleep)
  assert.ok(Math.abs(car.at[2] - 0.6) < 0.005 && Math.hypot(car.at[0], car.at[1]) < 0.005, `foi para ${car.at}`)
})

test('chega à velocidade que o jogo dá para ele, passando as marchas', () => {
  const car = place()
  const quick = sprint(car, 27.78)
  assert.ok(quick > 3 && quick < 6, `0 a 100 em ${quick} s`)
  run(car, 60, { gas: 1 })
  assert.ok(Math.abs(car.forward - 48) < 0.5 && Math.abs(topSpeedOf(stock) - 48) < 0.5, `${car.forward} e ${topSpeedOf(stock)}`)
  assert.equal(car.gear, 6)
  assert.ok(Math.abs(car.at[0]) < 0.01, 'saiu da reta')
})

test('os campos do handling mudam o que devem', () => {
  const time = (changes: Record<string, number>) => sprint(place(withThe(changes)), 27.78)
  assert.ok(time({ fInitialDriveForce: 0.6 }) < time({}) * 0.75)
  assert.ok(stopFrom(place(withThe({ fBrakeForce: 0.2 })), 27) > stopFrom(place(), 27) * 1.7)
  const top = (changes: Record<string, number>) => {
    const car = place(withThe(changes))
    run(car, 60, { gas: 1 })
    return car.forward
  }
  assert.ok(top({ fInitialDragCoeff: 30 }) < top({}) - 5)
  assert.ok(Math.abs(top({ fInitialDragCoeff: 0.1, fInitialDriveMaxFlatVel: 100 }) - (100 / 3.6) * 1.333) < 1.5)
  const corner = (changes: Record<string, number>) => {
    const car = place(withThe(changes))
    sprint(car, 20)
    run(car, 1.5, { steer: 1 })
    return Math.abs(Math.atan2(car.rotation[1]!, car.rotation[4]!))
  }
  assert.ok(corner({ fTractionCurveMax: 1, fTractionCurveMin: 0.9 }) < corner({}) * 0.7)
  const rest = (changes: Record<string, number>) => {
    const car = place(withThe(changes))
    run(car, 3)
    return car.at[2]
  }
  assert.ok(rest({ fSuspensionForce: 1.2 }) < rest({}) - 0.03, 'mola mole não abaixou')
  assert.ok(rest({ fSuspensionRaise: 0.1 }) > rest({}) + 0.07, 'raise não levantou')
})

test('mudar o handling andando vale na hora', () => {
  const car = place()
  sprint(car, 20)
  car.tune(withThe({ fInitialDriveForce: 0 }))
  const speed = car.forward
  run(car, 1, { gas: 1 })
  assert.ok(car.forward < speed)
})

test('direita vira para a direita, e a ré anda para trás', () => {
  const car = place()
  sprint(car, 10)
  run(car, 0.5, { steer: 1 })
  assert.ok(car.rotation[1]! > 0.1 && car.at[0] > 0)
  const back = place()
  run(back, 2, { brake: 1 })
  assert.ok(back.forward < -5 && back.at[1] < -4 && back.gear === 0)
})

test('o freio de mão solta a traseira', () => {
  const drift = (handbrake: boolean) => {
    const car = place()
    sprint(car, 22)
    let most = 0
    run(car, 1.2, { steer: 1, handbrake }, { until: () => ((most = Math.max(most, Math.abs(Math.atan2(car.velocity[0] * car.rotation[0]! + car.velocity[1] * car.rotation[3]!, car.forward)))), false) })
    return most
  }
  assert.ok(drift(true) > drift(false) * 1.5, `${drift(true)} contra ${drift(false)}`)
})

test('cai na borda, bate no fim da mola e pousa de pé', () => {
  const car = place(stock, [0, 0, 5.6])
  let [air, squeezed] = [0, 0]
  run(car, 6, { gas: 1 }, { terrain: track, until: () => ((air += car.grounded === 0 ? FRAME : 0), (squeezed = Math.max(squeezed, ...car.wheels.map(({ squeeze }) => squeeze))), car.at[1] > 90) })
  assert.ok(air > 0.3 && air < 1.2, `${air} s no ar`)
  assert.ok(squeezed > 0.95 && car.rotation[8]! > 0.95 && Math.abs(car.at[2] - 2.6) < 0.1, `mola ${squeezed}, altura ${car.at[2]}`)
})

test('a rampa o inclina e o joga para cima', () => {
  const car = place(stock, [0, 60, 2.6])
  let [pitch, high] = [0, 0]
  run(car, 8, { gas: 1 }, { terrain: track, until: () => ((pitch = Math.max(pitch, car.rotation[7]!)), (high = Math.max(high, car.at[2])), car.at[1] > 160) })
  assert.ok(pitch > 0.15 && high > 5, `inclinou ${pitch}, subiu a ${high}`)
  assert.ok(car.rotation[8]! > 0.9)
})

test('a parede para o carro, sem deixá-lo passar', () => {
  const car = place(stock, [0, 150, 2.6])
  let impact = 0
  run(car, 6, { gas: 1 }, { terrain: track, until: () => ((impact = Math.max(impact, car.impact)), false) })
  assert.ok(impact > 15 && car.at[1] < 198 && car.at[1] > 195, `bateu a ${impact} e parou em ${car.at[1]}`)
})

test('a velocidade máxima prevista é a que ele alcança, também quando o ar o segura numa marcha do meio', () => {
  for (const changes of [{}, { fInitialDragCoeff: 14, fInitialDriveForce: 0.19, fInitialDriveMaxFlatVel: 180 }, { nInitialDriveGears: 1 }, { fInitialDragCoeff: 1 }]) {
    const handling = withThe(changes)
    const car = place(handling)
    run(car, 90, { gas: 1 })
    assert.ok(Math.abs(car.forward - topSpeedOf(handling)) < 0.02 * car.forward, `${JSON.stringify(changes)}: ${car.forward} e ${topSpeedOf(handling)}`)
  }
})

test('encostado numa parede ou mureta, acelerando, ele escorrega nela: não treme, não sobe e não recua', () => {
  for (const tall of [0.35, 0.5, 0.9, 3]) {
    const street = new GameMap()
    street.add(Float32Array.from([
      ...quad([-60, -60, 0], [60, -60, 0], [60, 90, 0], [-60, 90, 0]),
      ...quad([3, -60, 0], [3, 90, 0], [3, 90, tall], [3, -60, tall]),
      ...quad([3, -60, tall], [3.4, -60, tall], [3.4, 90, tall], [3, 90, tall]),
    ]))
    const car = place()
    let [high, tilt, back, far] = [0, 1, 0, -Infinity]
    run(car, 8, { gas: 0.6, steer: 0.3 }, { terrain: street, until: () => {
      ;[high, tilt, far] = [Math.max(high, car.at[2]), Math.min(tilt, car.rotation[8]!), Math.max(far, car.at[1])]
      back = Math.max(back, far - car.at[1])
      return false
    } })
    assert.ok(high < 0.65 && tilt > 0.998 && back < 0.1, `mureta de ${tall}: subiu a ${high}, inclinou ${tilt}, recuou ${back}`)
    assert.ok(car.at[0] < 2.1 && car.at[1] > 30, `mureta de ${tall}: parou em ${car.at}`)
  }
})

test('uma escada baixa e inclinada é rampa, não parede', () => {
  const stairs = new GameMap()
  const faces = [...quad([-10, -30, 0], [10, -30, 0], [10, 0, 0], [-10, 0, 0])]
  for (let i = 0; i < 40; i++) {
    const [y, z] = [i * 0.4, i * 0.15]
    faces.push(...quad([-10, y, z], [10, y, z], [10, y, z + 0.15], [-10, y, z + 0.15]), ...quad([-10, y, z + 0.15], [10, y, z + 0.15], [10, y + 0.4, z + 0.15], [-10, y + 0.4, z + 0.15]))
  }
  faces.push(...quad([-10, 16, 6], [10, 16, 6], [10, 60, 6], [-10, 60, 6]))
  stairs.add(Float32Array.from(faces))
  const car = place(stock, [0, -8, 0.6])
  run(car, 12, { gas: 0.6 }, { terrain: stairs, until: () => car.at[1] > 30 })
  assert.ok(car.at[1] > 30 && Math.abs(car.at[2] - 6.6) < 0.3 && car.rotation[8]! > 0.95, `parou em ${car.at}`)
})

test('com a direção solta, o bico não prende na mureta de uma subida estreita e torta', () => {
  // O alto da rampa de um mapa de verdade: o piso cai para o lado da mureta, de 0,42 m, e leva o carro para ela.
  const [a, b, c, d, e, f, g, h] = [[-4.4, -5.61, 15.65], [2.41, -5.32, 17.68], [2.89, -8.69, 16.88], [-3.86, -9.99, 15.65], [3.48, -5.01, 17.68], [3.94, -8.66, 16.92], [21.92, -7.82, 17.72], [21.64, 0.31, 17.75]] as const satisfies readonly P[]
  const wall = (from: P, to: P) => {
    const [top, end] = [[from[0], from[1], from[2] + 0.42], [to[0], to[1], to[2] + 0.42]] as const
    return [...quad(from, to, end, top), ...quad(top, end, [end[0], end[1] - 0.18, end[2] - 0.04], [top[0], top[1] - 0.18, top[2] - 0.04])]
  }
  const climb = new GameMap()
  climb.add(Float32Array.from([
    ...quad(a, d, c, b), ...quad(b, c, f, e), ...quad(e, f, g, h), ...wall(d, c), ...wall(c, f), ...wall(f, g),
    ...quad([-22, -6.4, 10.35], [-22, -13.4, 10.35], d, a),
  ]))
  for (const y of [-7.3, -7.73]) {
    const turned = (110 * Math.PI) / 180
    const [cos, sin] = [Math.cos(turned), Math.sin(turned)]
    const car = new Driving([-6, y, 16.1], [cos, sin, 0, -sin, cos, 0, 0, 0, 1], [-0.97, -2.3, -0.4, 0.97, 2.2, 0.95], { front: 1.35, rear: -1.35, side: 0.78, base: -0.4 }, completed(undefined, { ...KNOWN, type: 4, speed: 45, acceleration: 0.26, braking: 0.6, traction: 2.2, heavy: 0.4, side: 0.8 }), false)
    let slow = 0
    run(car, 9, { gas: 1 }, { terrain: climb, until: () => ((slow += Math.hypot(...car.velocity) < 1.4 ? FRAME : 0), car.at[0] > 18) })
    assert.ok(car.at[0] > 18 && slow < 1.8, `de ${y}: parou em ${car.at}, ${slow} s devagar`)
  }
})

test('de uma queda alta ele para em cima do chão, não no que há embaixo dele', () => {
  const yard = new GameMap()
  yard.add(Float32Array.from([...quad([-20, -20, 5], [20, -20, 5], [20, 20, 5], [-20, 20, 5]), ...quad([-20, -20, 4.35], [20, -20, 4.35], [20, 20, 4.35], [-20, 20, 4.35])]))
  for (const high of [1, 5, 12, 13, 13.2, 13.4, 13.6, 13.8, 14, 20, 40]) {
    const car = place(stock, [0, 0, 5.6 + high])
    run(car, 8, {}, { terrain: yard })
    assert.ok(Math.abs(car.at[2] - 5.6) < 0.05, `de ${high} m ficou em ${car.at[2]}`)
  }
})

test('num barranco ele não escorrega parado', () => {
  const slope = new GameMap()
  slope.add(Float32Array.from(quad([-50, -50, -10], [50, -50, -10], [50, 50, 10], [-50, 50, 10])))
  const car = place(stock, [0, 0, 0.7])
  run(car, 1, {}, { terrain: slope })
  const from = car.at[1]
  run(car, 4, {}, { terrain: slope })
  assert.ok(Math.abs(car.at[1] - from) < 0.1, `escorregou ${car.at[1] - from}`)
  assert.ok(Math.abs(car.rotation[7]! - 0.196) < 0.03, `inclinação ${car.rotation[7]}`)
})

test('dois carros trocam velocidade conforme o peso', () => {
  const crash = (mass: number) => {
    const [car, other] = [place(), place(withThe({ fMass: mass }), [0, 30, 0.6])]
    sprint(car, 15)
    run(car, 3, {}, {
      near: () => [{ at: other.at, rotation: other.rotation, box: BOX, velocity: other.velocity, mass, hit: (by) => other.push(by) }],
      until: () => (other.turn(FRAME, RELEASED, STOCK, VOID, []), other.forward > 1),
    })
    return [car.forward, other.forward]
  }
  const [light, heavy] = [crash(500), crash(9000)]
  assert.ok(light[0]! > 5 && light[1]! > light[0]!, `leve: ${light}`)
  assert.ok(heavy[0]! < 1 && heavy[1]! < 4, `pesado: ${heavy}`)
})

test('uma moto se inclina na curva e volta', () => {
  const bike = place(completed(undefined, { ...KNOWN, kind: 'BIKE', type: 8 }), [0, 0, 0.6], true)
  sprint(bike, 20)
  run(bike, 1, { steer: 1 })
  assert.ok(bike.rotation[6]! < -0.3, `inclinou ${bike.rotation[6]}`)
  run(bike, 3)
  assert.ok(Math.abs(bike.rotation[6]!) < 0.05)
})

test('nenhum quadro longo nem handling absurdo o faz explodir', () => {
  for (const changes of [{ fSuspensionForce: 30, fSuspensionCompDamp: 10, fSuspensionReboundDamp: 10 }, { fMass: 1 }, { fTractionCurveMax: 20 }, { fInitialDriveForce: 10 }, { vecInertiaMultiplier: [0, 0, 0] as const }]) {
    const car = place(withThe(changes))
    for (let i = 0; i < 100; i++) car.turn(0.1, { gas: 1, brake: 0, steer: i % 20 > 10 ? 1 : -1, handbrake: i % 7 === 0 }, STOCK, VOID, [])
    assert.ok([...car.at, ...car.velocity, ...car.rotation].every(Number.isFinite) && Math.abs(car.at[2]) < 20, `${JSON.stringify(changes)}: ${car.at}`)
  }
})

test('handling.meta: números, vetores, comentários e o que falta', () => {
  const all = readHandlings(`<CHandlingDataMgr><HandlingData>
    <Item type="CHandlingData"><handlingName>CARRINHO</handlingName><fMass value="900.000000" /><!-- <fMass value="1" /> -->
      <vecInertiaMultiplier x="1.0" y="1.1" z="1.5" /><nInitialDriveGears value="4" /><strModelFlags>440010</strModelFlags>
      <SubHandlingData><Item type="CCarHandlingData"><fDownforceModifier value="1.5" /></Item></SubHandlingData></Item>
    <Item type="CHandlingData"><handlingName>outro</handlingName><fMass value="abc" /></Item></HandlingData></CHandlingDataMgr>`)
  const own = all.get('carrinho')!
  assert.deepEqual([own.get('fMass'), own.get('vecInertiaMultiplier'), own.get('nInitialDriveGears'), own.get('fDownforceModifier')], [900, [1, 1.1, 1.5], 4, 1.5])
  assert.equal(all.get('outro')!.size, 0)
  const full = completed(own, KNOWN)
  assert.deepEqual([full.get('fMass'), full.get('fTractionCurveMax')], [900, 2.3])
})

test('dois retângulos: por onde sair e quanto', () => {
  const square = (x: number) => [[x, 0], [x + 2, 0], [x + 2, 2], [x, 2]] as const
  assert.equal(overlap(square(0), square(3)), undefined)
  const { normal, depth } = overlap(square(0), square(1.5))!
  assert.deepEqual([normal[0], Math.abs(normal[1]), depth], [-1, 0, 0.5])
})
