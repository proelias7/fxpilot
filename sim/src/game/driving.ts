import { apply, headingOf } from '../../engine/src/core/engine/world/rotation.ts'
import { DOWN, G, type Handling, HEAVY, limitOf, ratioOf, torqueAt, UP } from '../handling.ts'

export type Vec = [x: number, y: number, z: number]
type Matrix = readonly number[]
type Box = readonly [number, number, number, number, number, number]

/** O mapa, como um veículo o sente. */
export interface Terrain {
  /** O chão mais alto em (x, y) até a altura `z`. */
  floor(x: number, y: number, z: number): { readonly z: number; readonly normal: readonly [number, number, number] } | undefined
  ray(from: Vec, to: Vec): { readonly point: readonly [number, number, number]; readonly normal: readonly [number, number, number] } | undefined
  readonly empty: boolean
}

/** Onde ficam as rodas, a partir da origem do modelo: os eixos da frente e de trás, e a que distância do meio cada roda está. */
export interface Axles {
  readonly front: number
  readonly rear: number
  readonly side: number
  /** A altura em que elas tocam o chão com a suspensão no lugar. */
  readonly base: number
}

/** O que o motorista pede, de 0 a 1; a direção, de -1 (esquerda) a 1. */
export interface Pedals {
  readonly gas: number
  readonly brake: number
  readonly steer: number
  readonly handbrake: boolean
}
export const RELEASED: Pedals = { gas: 0, brake: 0, steer: 0, handbrake: false }

/** O que os scripts e os estragos mudam no veículo. */
export interface Tune {
  /** Se o motor puxa. */
  readonly running: boolean
  readonly power: number
  readonly grip: number
  readonly gravity: number
  /** Em m/s; 0 é sem limite. */
  readonly fastest: number
  /** As rodas com o pneu furado: esquerda e direita da frente, esquerda e direita de trás. */
  readonly flat: readonly boolean[]
}
export const STOCK: Tune = { running: true, power: 1, grip: 1, gravity: 1, fastest: 0, flat: [] }

/** Contra o que ele pode bater: outro veículo ou um objeto. */
export interface Obstacle {
  readonly at: Vec
  readonly rotation: Matrix
  readonly box: Box
  readonly velocity: Vec
  /** Infinita para o que não sai do lugar. */
  readonly mass: number
  /** Recebe o impulso que tomou, em kg.m/s. */
  hit(impulse: Vec): void
}

interface Wheel {
  readonly x: number
  readonly y: number
  readonly front: boolean
  /** O plano do chão embaixo dela neste frame. */
  ground: number
  normal: Vec
  /** Onde o plano foi medido. */
  px: number
  py: number
  /** Quanto a mola está apertada, de 0 (solta) a 1 (no fim do curso), e a força dela, em N. */
  squeeze: number
  load: number
  /** Se o pneu passou do limite dele. */
  sliding: boolean
}

/** Até onde, em metros, um canto do para-choque sai de lado de uma parede. */
const POST = 0.45
/** O passo da conta, em segundos: mais longo que isto, uma mola dura tremeria. */
const STEP = 1 / 120
/** Quanto a roda sobe num degrau, em metros: mais alto que isto é parede, e um raio passa logo abaixo. */
const CLIMB = 0.3
/** Da força de fSuspension*Damp de cada roda, por kg e por m/s, e a da mola depois do fim do curso. */
const [DAMP, BUMP] = [1.4, 160]
/** fBrakeForce é a força de cada roda, em g do veículo inteiro: o freio todo é quatro vezes ela. */
const BRAKES = 4
/** Quanto dura uma troca de marcha com fClutchChangeRateScale* igual a 1, em segundos. */
const SHIFT = 0.35
/** A inclinação máxima de uma moto, em radianos. */
const LEAN = 0.9
/** Parado por este tempo, em segundos, ele dorme: a conta para até alguém mexer nele. */
const TIRED = 0.4
/** O aperto que o ar dá em cada roda, em g: o do fDownforceModifier até 1. */
const DOWNFORCE = 0.035

const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
const unit = (v: Vec): Vec => {
  const length = Math.hypot(...v) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
const towards = (value: number, target: number, step: number) => (value < target ? Math.min(value + step, target) : Math.max(value - step, target))

/** Se o que um raio achou é só um degrau que a roda sobe: no pé de uma rampa, o bico chega a ele antes dela. */
function stepped(terrain: Terrain, [x, y, z]: readonly [number, number, number], n: Vec): boolean {
  const top = terrain.floor(x - n[0] * 0.08, y - n[1] * 0.08, z + CLIMB)
  if (top === undefined || top.z < z) return false
  const foot = terrain.floor(x + n[0] * 0.08, y + n[1] * 0.08, z)
  return foot !== undefined && top.z - foot.z <= CLIMB
}

/**
 * A física de um veículo de rodas: um corpo rígido sobre quatro molas, com motor, marchas, freios e pneus que seguem os
 * campos do handling.meta. Só ela sabe onde ele está enquanto anda; quem a usa lê `at` e `rotation` a cada frame.
 */
export class Driving {
  /** A origem do modelo, que é onde a entidade está. */
  at: Vec
  rotation: Matrix
  velocity: Vec = [0, 0, 0]
  /** Em radianos por segundo, nos eixos do mundo. */
  spin: Vec = [0, 0, 0]
  gear = 1
  rpm = 0.2
  /** O ângulo das rodas da frente, em radianos: positivo para a esquerda. */
  steer = 0
  /** O chão embaixo dele: vale também onde não há mapa. */
  plane: number
  /** A batida mais forte do último frame, em m/s, e se ela foi na frente. */
  impact = 0
  frontal = false
  touching = false
  asleep = false
  readonly wheels: Wheel[]
  readonly #bike: boolean
  readonly #box: Box
  readonly #base: number
  #handling!: Handling
  #still = 0
  #shifting = 0
  #lean = 0
  /** Quanto girar para seguir a parede em que o bico encostou no último frame, em radianos; positivo para a esquerda. */
  #follow = 0

  constructor(at: Vec, rotation: Matrix, box: Box, { front, rear, side, base }: Axles, handling: Handling, bike: boolean) {
    this.at = [...at]
    this.rotation = rotation
    this.plane = at[2] + base
    this.#box = box
    this.#base = base
    this.#bike = bike
    const wheel = (x: number, y: number, isFront: boolean): Wheel => ({ x, y, front: isFront, ground: this.plane, normal: [0, 0, 1], px: at[0], py: at[1], squeeze: 0, load: 0, sliding: false })
    this.wheels = bike ? [wheel(0, front, true), wheel(0, rear, false)] : [wheel(-side, front, true), wheel(side, front, true), wheel(-side, rear, false), wheel(side, rear, false)]
    this.tune(handling)
    if (bike) this.#lean = Math.atan2(rotation[6]!, rotation[8]!)
  }

  /** Troca o handling: um script o mudou com ele andando. */
  tune(handling: Handling): void {
    this.#handling = handling
    this.wake()
  }

  wake(): void {
    this.asleep = false
    this.#still = 0
  }

  #number(name: string, low = -Infinity, high = Infinity): number {
    const value = this.#handling.get(name)
    return clamp(typeof value === 'number' ? value : 0, low, high)
  }

  #vector(name: string, otherwise: number): Vec {
    const value = this.#handling.get(name)
    return Array.isArray(value) ? [value[0], value[1], value[2]] : [otherwise, otherwise, otherwise]
  }

  get mass(): number {
    return this.#number('fMass', 1, 1e6)
  }

  /** Para a frente, em m/s; de ré, negativa. */
  get forward(): number {
    return dot(this.velocity, [this.rotation[1]!, this.rotation[4]!, this.rotation[7]!])
  }

  /** Quantas rodas tocam o chão. */
  get grounded(): number {
    return this.wheels.filter(({ load }) => load > 0).length
  }

  /** Alguém de fora o pôs noutro lugar: a velocidade fica. */
  place(at: Vec, rotation: Matrix): void {
    this.plane += at[2] - this.at[2]
    // O chão de onde ele estava não diz nada do de onde está agora.
    for (const wheel of this.wheels) wheel.ground = -Infinity
    this.at = [...at]
    this.rotation = rotation
    if (this.#bike) this.#lean = Math.atan2(rotation[6]!, rotation[8]!)
    this.wake()
  }

  /** Um empurrão, em kg.m/s, num ponto dele a partir da origem, nos eixos do mundo. */
  push(impulse: Vec, offset?: Vec): void {
    const { mass } = this
    this.velocity = this.velocity.map((v, i) => v + impulse[i]! / mass) as Vec
    if (offset !== undefined) this.#twist(cross(this.#arm(offset), impulse))
    this.wake()
  }

  /** O centro de massa, a partir da origem do modelo: entre os eixos, a uma altura de carro comum, mais o que o handling o desloca. */
  get #centre(): Vec {
    const [x, y, z] = this.#vector('vecCentreOfMassOffset', 0)
    return [x, (this.wheels[0]!.y + this.wheels[this.wheels.length - 1]!.y) / 2 + y, this.#base + (this.#box[5] - this.#base) * HEAVY + z]
  }

  /** De um ponto a partir da origem para um a partir do centro de massa. */
  #arm(offset: Vec): Vec {
    const c = apply(this.rotation, ...this.#centre)
    return [offset[0] - c[0], offset[1] - c[1], offset[2] - c[2]]
  }

  /** O momento de inércia em cada eixo do modelo. */
  #inertia(): Vec {
    const [x0, y0, z0, x1, y1, z1] = this.#box
    const [w, l, h] = [x1 - x0, y1 - y0, z1 - z0]
    const by = this.#vector('vecInertiaMultiplier', 1).map((value) => clamp(value, 0.1, 20))
    const m = this.mass / 12
    return [Math.max(m * (l * l + h * h) * by[0]!, 1), Math.max(m * (w * w + h * h) * by[1]!, 1), Math.max(m * (w * w + l * l) * by[2]!, 1)]
  }

  /** Muda o giro por um impulso angular, nos eixos do mundo. */
  #twist(by: Vec, inertia = this.#inertia()): void {
    const m = this.rotation
    for (let axis = 0; axis < 3; axis++) {
      const along: Vec = [m[axis]!, m[axis + 3]!, m[axis + 6]!]
      const change = dot(by, along) / inertia[axis]!
      for (let i = 0; i < 3; i++) this.spin[i]! += along[i]! * change
    }
  }

  /** A velocidade de um ponto dele, a partir do centro de massa. */
  #speedAt(arm: Vec): Vec {
    const turned = cross(this.spin, arm)
    return [this.velocity[0] + turned[0], this.velocity[1] + turned[1], this.velocity[2] + turned[2]]
  }

  /** Um frame de `seconds`. */
  turn(seconds: number, pedals: Pedals, tune: Tune, terrain: Terrain, near: readonly Obstacle[]): void {
    this.impact = 0
    this.frontal = false
    this.touching = false
    if (pedals.gas > 0 || pedals.brake > 0 || (pedals.steer !== 0 && Math.abs(this.forward) > 0.1)) this.wake()
    if (this.asleep || seconds <= 0) return
    this.#look(terrain)
    const steps = Math.ceil(seconds / STEP - 1e-6)
    for (let i = 0; i < steps; i++) this.#step(seconds / steps, pedals, tune)
    this.#follow = 0
    this.#walls(terrain, seconds)
    for (const obstacle of near) this.#against(obstacle)
    const speed = Math.hypot(...this.velocity)
    const quiet = speed < 0.12 && Math.hypot(...this.spin) < 0.08 && (this.grounded === this.wheels.length || this.rotation[8]! < 0.5)
    this.#still = quiet && pedals.gas === 0 && pedals.brake === 0 ? this.#still + seconds : 0
    if (this.#still < TIRED) return
    this.asleep = true
    this.velocity = [0, 0, 0]
    this.spin = [0, 0, 0]
  }

  /** O chão embaixo de cada roda. Dentro do frame ele vale como um plano. */
  #look(terrain: Terrain): void {
    let lowest: number | undefined
    for (const wheel of this.wheels) {
      const [x, y, z] = apply(this.rotation, wheel.x, wheel.y, this.#base)
      const [px, py, foot] = [this.at[0] + x, this.at[1] + y, this.at[2] + z]
      // Numa queda alta a roda entra no chão num frame só: ele vale de onde o chão dela já estava.
      const n = wheel.normal
      const known = wheel.ground - ((px - wheel.px) * n[0] + (py - wheel.py) * n[1]) / n[2]
      const found = terrain.empty ? undefined : terrain.floor(px, py, Math.max(foot, known) + CLIMB)
      Object.assign(wheel, { px, py, ground: found?.z ?? this.plane, normal: found === undefined ? [0, 0, 1] : [...found.normal] })
      if (found !== undefined) lowest = Math.min(lowest ?? Infinity, found.z)
    }
    if (lowest !== undefined) this.plane = lowest
  }

  #step(dt: number, { gas, brake, steer, handbrake }: Pedals, tune: Tune): void {
    const { mass, wheels, rotation } = this
    const count = wheels.length
    const weight = mass * G
    const inertia = this.#inertia()
    const com = this.#centre
    const up: Vec = [rotation[2]!, rotation[5]!, rotation[8]!]
    const ahead: Vec = [rotation[1]!, rotation[4]!, rotation[7]!]
    const forward = this.forward
    const { drive, stop } = this.#engine(dt, gas, brake, handbrake, forward, tune)
    this.#turnWheels(dt, steer, forward, com)

    // Molas: a força de cada uma vem do quanto ela está apertada, em g por metro.
    const spring = this.#number('fSuspensionForce', 0.1, 30)
    const [low, high] = [this.#number('fSuspensionLowerLimit', -1, 0), this.#number('fSuspensionUpperLimit', 0, 1)]
    const raise = this.#number('fSuspensionRaise', -0.5, 0.5)
    const stiff = this.#number('fSuspensionBiasFront', 0.05, 0.95)
    const [squash, rebound] = [this.#number('fSuspensionCompDamp', 0, 12), this.#number('fSuspensionReboundDamp', 0, 12)]
    const [frontY, rearY] = [wheels[0]!.y, wheels[count - 1]!.y]
    // O jogo divide as molas pelo peso em cada eixo: o carro parado fica nivelado.
    const onFront = clamp((com[1] - rearY) / (frontY - rearY || 1), 0.15, 0.85)
    const contacts = wheels.map((wheel) => {
      const offset = apply(rotation, wheel.x, wheel.y, this.#base)
      const point: Vec = [this.at[0] + offset[0], this.at[1] + offset[1], this.at[2] + offset[2]]
      const tilt = dot(wheel.normal, up)
      const over = (point[0] - wheel.px) * wheel.normal[0] + (point[1] - wheel.py) * wheel.normal[1] + (point[2] - wheel.ground) * wheel.normal[2]
      const lift = tilt > 0.3 ? over / tilt : Infinity
      const press = raise - lift - low
      const arm = this.#arm(offset)
      // A força entra onde a roda toca, não onde ela estaria.
      if (press > 0) for (let i = 0; i < 3; i++) arm[i]! -= up[i]! * lift
      return { wheel, press, arm, speed: this.#speedAt(arm) }
    })
    const travel = Math.max(0.02, high - low)
    contacts.forEach(({ wheel, press, speed }) => {
      wheel.squeeze = clamp(press / travel, 0, 1)
      wheel.load = 0
      if (press <= 0) return
      const share = (wheel.front ? onFront * stiff : (1 - onFront) * (1 - stiff)) * 4
      const closing = -dot(speed, wheel.normal)
      let force = spring * press * share * weight + (closing > 0 ? squash : rebound) * DAMP * closing * mass * (4 / count) * share
      // No fim do curso ela bate no batente.
      if (press > travel) force += (press - travel) * BUMP * mass + Math.max(0, closing) * 6 * mass
      wheel.load = clamp(force, 0, 12 * weight)
    })
    // A barra estabilizadora puxa a roda apertada para a altura da outra.
    if (count === 4) {
      const bar = this.#number('fAntiRollBarForce', 0, 20)
      const bias = this.#number('fAntiRollBarBiasFront', 0, 1)
      for (const [left, share] of [[0, bias], [2, 1 - bias]] as const) {
        const [a, b] = [contacts[left]!, contacts[left + 1]!]
        const more = clamp(a.press, 0, travel) - clamp(b.press, 0, travel)
        const by = more * bar * share * spring * weight
        if (a.wheel.load > 0) a.wheel.load = Math.max(0, a.wheel.load + by)
        if (b.wheel.load > 0) b.wheel.load = Math.max(0, b.wheel.load - by)
      }
    }

    // O ar e a gravidade.
    const speed = Math.hypot(...this.velocity)
    const drag = (this.#number('fInitialDragCoeff', 0) / 1e4) * speed
    for (let i = 0; i < 3; i++) this.velocity[i]! -= this.velocity[i]! * Math.min(1, drag * dt)
    this.velocity[2] -= G * tune.gravity * dt

    const twist: Vec = [0, 0, 0]
    const add = (force: Vec, arm: Vec) => {
      for (let i = 0; i < 3; i++) this.velocity[i]! += (force[i]! * dt) / mass
      const turned = cross(arm, force)
      for (let i = 0; i < 3; i++) twist[i]! += turned[i]! * dt
    }
    const [most, least] = [this.#number('fTractionCurveMax', 0.05, 20), this.#number('fTractionCurveMin', 0.05, 20)]
    const peak = (this.#number('fTractionCurveLateral', 2, 60) * Math.PI) / 180
    const bias = this.#number('fTractionBiasFront', 0.05, 0.95)
    const stopFront = this.#number('fBrakeBiasFront', 0, 1)
    const driveFront = this.#number('fDriveBiasFront', 0, 1)
    const pressed = DOWNFORCE * weight * this.#downforce(speed)
    const driven = (front: boolean) => (driveFront <= 0 ? !front : driveFront >= 1 ? front : true)
    contacts.forEach(({ wheel, arm, speed: at }, index) => {
      wheel.sliding = false
      if (wheel.load <= 0) return
      const n = wheel.normal
      add([n[0] * wheel.load, n[1] * wheel.load, n[2] * wheel.load], arm)
      // A roda e o lado dela, no plano do chão.
      const angle = wheel.front ? this.steer : 0
      const [c, s] = [Math.cos(angle), Math.sin(angle)]
      const right: Vec = [rotation[0]!, rotation[3]!, rotation[6]!]
      const pointing: Vec = [ahead[0] * c - right[0] * s, ahead[1] * c - right[1] * s, ahead[2] * c - right[2] * s]
      const side = unit(cross(pointing, n))
      const along = cross(n, side)
      const [goes, slips] = [dot(at, along), dot(at, side)]
      const slip = Math.atan2(Math.abs(slips), Math.abs(goes) + 0.5) / peak
      const flat = tune.flat[index] ? 0.55 : 1
      const load = wheel.load + pressed
      const share = (wheel.front ? bias : 1 - bias) * 2 * tune.grip * flat
      const [best, worst] = [most * share * load, Math.min(most, least) * share * load]
      const carried = wheel.load / G
      /** A força que o para, de lado e de frente, neste passo: mais que isso o faria voltar. */
      const [holdSide, holdAhead] = [(Math.abs(slips) * carried * 0.6) / dt, (Math.abs(goes) * carried * 0.6) / dt]
      const curve = slip <= 1 ? slip * (2 - slip) : 1 - (1 - worst / best) * Math.min(1, (slip - 1) / 1.5)
      let sideways = -Math.sign(slips) * Math.min(best * curve, holdSide)
      let lengthwise = 0
      const mine = driven(wheel.front) ? ((wheel.front ? (driveFront >= 1 ? 1 : driveFront) : driveFront <= 0 ? 1 : 1 - driveFront) * drive * weight) / (count / 2) : 0
      const locked = handbrake && !wheel.front
      if (locked) {
        // Travada, ela só arrasta, contra para onde vai.
        const drag = Math.hypot(goes, slips) || 1
        const pull = Math.min(worst * 0.8, Math.max(this.#number('fHandBrakeForce', 0, 20), 0.05) * weight, (drag * carried * 0.6) / dt)
        sideways = (-slips / drag) * pull
        lengthwise = (-goes / drag) * pull
      } else {
        const braking = stop * this.#number('fBrakeForce', 0, 50) * (wheel.front ? stopFront : 1 - stopFront) * 2 * BRAKES * wheel.load
        lengthwise = mine - Math.sign(goes) * Math.min(braking, holdAhead)
      }
      // Na arrancada o pneu da tração patina mais.
      const launch = mine !== 0 && speed < 9 ? 1 / (1 + this.#number('fLowSpeedTractionLossMult', 0, 10) * 0.2 * (1 - speed / 9)) : 1
      const wanted = Math.hypot(lengthwise, sideways)
      const limit = Math.abs(lengthwise) > best * launch ? worst * launch : best
      if (wanted > limit) {
        const cut = limit / wanted
        lengthwise *= cut
        sideways *= cut
        wheel.sliding = true
      }
      const force: Vec = [along[0] * lengthwise + side[0] * sideways, along[1] * lengthwise + side[1] * sideways, along[2] * lengthwise + side[2] * sideways]
      // O corpo tomba em torno do centro de rolagem, não do chão.
      const centre = this.#bike ? Infinity : this.#number(wheel.front ? 'fRollCentreHeightFront' : 'fRollCentreHeightRear', -2, 2)
      const height = Math.min(0, dot(arm, up) + centre)
      const flatArm: Vec = [arm[0], arm[1], arm[2]]
      const drop = height - dot(arm, up)
      for (let i = 0; i < 3; i++) flatArm[i]! += up[i]! * drop
      add(force, flatArm)
    })
    this.#twist(twist, inertia)
    if (tune.fastest > 0) {
      const now = Math.hypot(this.velocity[0], this.velocity[1])
      if (now > tune.fastest) for (let i = 0; i < 2; i++) this.velocity[i]! *= tune.fastest / now
    }
    this.#scrape(inertia)
    this.#move(dt, com)
  }

  /** Um spoiler ativo e afins não são lidos: só o fDownforceModifier. */
  #downforce(speed: number): number {
    const by = this.#handling.get('fDownforceModifier')
    if (typeof by !== 'number' || by <= 1) return 1
    return by < 100 ? by * Math.min(1, speed / Math.max(1, this.#number('fInitialDriveMaxFlatVel') / 3.6)) : by / 100
  }

  /** O motor e o câmbio: a força nas rodas, em g do veículo, com o sinal do sentido, e quanto do freio está apertado. */
  #engine(dt: number, gas: number, brake: number, handbrake: boolean, forward: number, { running, power }: Tune): { drive: number; stop: number } {
    const gears = Math.round(this.#number('nInitialDriveGears', 1, 10))
    const limit = Math.max(1, limitOf(this.#number('fInitialDriveMaxFlatVel', 1)))
    // O pedal que vai contra o movimento é o freio.
    const back = brake > gas && forward < 0.6
    const throttle = running ? (back ? brake : forward > -0.6 ? gas : 0) : 0
    let stop = back ? 0 : Math.max(brake, forward < -0.6 ? gas : 0)
    // Solto e quase parado, ele se segura, como no jogo.
    if (gas === 0 && brake === 0 && Math.abs(forward) < 1.5) stop = Math.max(stop, 0.5)
    if (back) this.gear = 0
    else if (this.gear === 0 && (gas > 0 || forward > 0.6)) this.gear = 1
    const turns = (gear: number) => (Math.abs(forward) * ratioOf(gear, gears)) / limit
    this.gear = Math.min(this.gear, gears)
    this.#shifting = Math.max(0, this.#shifting - dt)
    if (this.gear > 0 && this.#shifting === 0) {
      const shift = (to: number, rate: string) => {
        this.gear = to
        this.#shifting = SHIFT / this.#number(rate, 0.1, 100)
      }
      if (this.gear < gears && turns(this.gear) > UP) shift(this.gear + 1, 'fClutchChangeRateScaleUpShift')
      else if (this.gear > 1 && turns(this.gear - 1) < DOWN) shift(this.gear - 1, 'fClutchChangeRateScaleDownShift')
    }
    const rpm = turns(this.gear)
    const idle = running ? 0.2 : 0
    const slipping = throttle > 0 && this.wheels.some(({ sliding }) => sliding) ? 0.25 : 0
    this.rpm = towards(this.rpm, clamp(Math.max(idle, rpm + slipping), 0, 1), 4 * this.#number('fDriveInertia', 0.1, 5) * dt)
    // Com o freio de mão e parado, o motor só gira.
    if (throttle === 0 || this.#shifting > 0 || (handbrake && Math.abs(forward) < 3)) {
      // Sem pé no acelerador, o motor e os pneus o seguram um pouco.
      return { drive: throttle === 0 && Math.abs(forward) > 0.5 && this.gear > 0 ? -Math.sign(forward) * 0.06 : 0, stop }
    }
    const force = this.#number('fInitialDriveForce', 0, 50) * power * torqueAt(rpm) * ratioOf(this.gear, gears) * throttle
    return { drive: back ? -force : force, stop }
  }

  /** As rodas da frente não viram mais do que o pneu aproveita: em velocidade, o limite é o da aderência. */
  #turnWheels(dt: number, steer: number, forward: number, com: Vec): void {
    const lock = (this.#number('fSteeringLock', 1, 80) * Math.PI) / 180
    const peak = (this.#number('fTractionCurveLateral', 2, 60) * Math.PI) / 180
    // Com a direção solta, a parede em que o bico encosta vira as rodas para o lado dela: sem isso ele prenderia ali.
    let target = steer === 0 ? clamp(this.#follow, -lock, lock) : -steer * lock
    if (forward > 4 && steer !== 0) {
      const m = this.rotation
      const sideways = dot(this.velocity, [m[0]!, m[3]!, m[6]!])
      const yaw = dot(this.spin, [m[2]!, m[5]!, m[8]!])
      const goes = Math.atan2(-(sideways - yaw * (this.wheels[0]!.y - com[1])), forward)
      const room = peak * 0.9 + (lock * 4) / forward / 4
      target = target > 0 ? clamp(target, 0, Math.max(0, goes + room)) : clamp(target, Math.min(0, goes - room), 0)
    }
    this.steer = towards(this.steer, target, (forward > 12 ? 2 : 3) * lock * dt)
  }

  /** A lataria contra o chão: de lado, capotado ou caindo de bico. */
  #scrape(inertia: Vec): void {
    if (this.#bike) return
    const [x0, y0, , x1, y1, z1] = this.#box
    const low = this.#base + 0.22
    const { rotation, wheels } = this
    // Em pé e perto do chão, só as rodas o tocam.
    if (rotation[8]! > 0.97 && this.grounded === 4) return
    for (const [x, y, z] of [[x0, y0 + 0.2, low], [x1, y0 + 0.2, low], [x0, y1 - 0.2, low], [x1, y1 - 0.2, low], [x0 + 0.2, y0 * 0.5, z1], [x1 - 0.2, y0 * 0.5, z1], [x0 + 0.2, y1 * 0.4, z1], [x1 - 0.2, y1 * 0.4, z1]] as const) {
      const wheel = wheels[(y > 0 ? 0 : 2) + (x > 0 ? 1 : 0)]!
      const offset = apply(rotation, x, y, z)
      const [px, py, pz] = [this.at[0] + offset[0], this.at[1] + offset[1], this.at[2] + offset[2]]
      const n = wheel.normal
      const depth = -((px - wheel.px) * n[0] + (py - wheel.py) * n[1] + (pz - wheel.ground) * n[2])
      if (depth <= 0) continue
      this.#bounce(this.#arm(offset), n, 0.1, 0.45, inertia)
      const out = Math.min(depth, 0.5) * 0.25
      for (let i = 0; i < 3; i++) this.at[i]! += n[i]! * out
    }
  }

  /** O impulso que tira do ponto `arm` a velocidade contra `n`; devolve quanto era ela, em m/s. */
  #bounce(arm: Vec, n: Vec, bouncy: number, rub: number, inertia: Vec, other: Vec = [0, 0, 0], otherMass = Infinity): { speed: number; impulse: Vec } {
    const at = this.#speedAt(arm).map((v, i) => v - other[i]!) as Vec
    const closing = -dot(at, n)
    if (closing <= 0) return { speed: 0, impulse: [0, 0, 0] }
    const against = (axis: Vec) => {
      const c = cross(arm, axis)
      const m = this.rotation
      let sum = 1 / this.mass + 1 / otherMass
      for (let i = 0; i < 3; i++) sum += dot(c, [m[i]!, m[i + 3]!, m[i + 6]!]) ** 2 / inertia[i]!
      return sum
    }
    // Devagar ele encosta e fica: quicando, tremeria.
    const push = ((1 + (closing > 1 ? bouncy : 0)) * closing) / against(n)
    const slide: Vec = [at[0] + n[0] * closing, at[1] + n[1] * closing, at[2] + n[2] * closing]
    const slid = Math.hypot(...slide)
    const drag = slid < 1e-4 ? 0 : Math.min(rub * push, slid / against(unit(slide))) / slid
    const impulse: Vec = [n[0] * push - slide[0] * drag, n[1] * push - slide[1] * drag, n[2] * push - slide[2] * drag]
    for (let i = 0; i < 3; i++) this.velocity[i]! += impulse[i]! / this.mass
    this.#twist(cross(arm, impulse), inertia)
    return { speed: closing, impulse }
  }

  #move(dt: number, com: Vec): void {
    const before = apply(this.rotation, ...com)
    if (this.#bike) this.#balance(dt)
    else {
      const slow = Math.max(0, 1 - 0.15 * dt)
      for (let i = 0; i < 3; i++) this.spin[i]! *= slow
      const [wx, wy, wz] = this.spin
      const m = this.rotation
      const next: number[] = []
      for (let column = 0; column < 3; column++) {
        const v: Vec = [m[column]!, m[column + 3]!, m[column + 6]!]
        const turned = cross([wx, wy, wz], v)
        next[column] = v[0] + turned[0] * dt
        next[column + 3] = v[1] + turned[1] * dt
        next[column + 6] = v[2] + turned[2] * dt
      }
      this.rotation = straight(next)
    }
    // Gira em torno do centro de massa: a origem anda com ele.
    const after = apply(this.rotation, ...com)
    for (let i = 0; i < 3; i++) this.at[i]! += this.velocity[i]! * dt + before[i]! - after[i]!
  }

  /** Uma moto não tomba: ela se inclina o bastante para a curva que faz. */
  #balance(dt: number): void {
    const m = this.rotation
    const heading = (headingOf(m) * Math.PI) / 180
    const flat: Vec = [-Math.sin(heading), Math.cos(heading), 0]
    const right: Vec = [Math.cos(heading), Math.sin(heading), 0]
    const pitching = dot(this.spin, right)
    const yawing = this.spin[2]
    let pitch = Math.asin(clamp(m[7]!, -1, 1)) + pitching * dt
    pitch = clamp(pitch, -1.3, 1.3)
    const pulls = this.grounded > 0 ? yawing * dot(this.velocity, flat) : 0
    // Virando para a esquerda ela cai para a esquerda.
    const target = -clamp(Math.atan2(pulls, G), -LEAN, LEAN)
    this.#lean += (target - this.#lean) * Math.min(1, 6 * dt)
    const turned = heading + yawing * dt
    const [ch, sh, cp, sp, cl, sl] = [Math.cos(turned), Math.sin(turned), Math.cos(pitch), Math.sin(pitch), Math.cos(this.#lean), Math.sin(this.#lean)]
    const ahead: Vec = [-sh * cp, ch * cp, sp]
    const level: Vec = [ch, sh, 0]
    const top = cross(level, ahead)
    const side: Vec = [level[0] * cl - top[0] * sl, level[1] * cl - top[1] * sl, level[2] * cl - top[2] * sl]
    const over = cross(side, ahead)
    this.rotation = [side[0], ahead[0], over[0], side[1], ahead[1], over[1], side[2], ahead[2], over[2]]
    this.spin = [right[0] * pitching, right[1] * pitching, yawing * Math.max(0, 1 - 0.5 * dt)]
  }

  /** As paredes do mapa: raios do meio da lataria até a borda dela, em duas alturas, e do meio de cada para-choque até os cantos. */
  #walls(terrain: Terrain, seconds: number): void {
    const speed = Math.hypot(...this.velocity)
    if (terrain.empty || speed < 0.05) return
    /** Neste frame ele não entrou mais do que andou: o resto, de quem nasceu dentro de uma parede, sai aos poucos. */
    const most = speed * seconds + 0.1
    const [x0, y0, z0, x1, y1, z1] = this.#box
    const heights = [this.#base + CLIMB - 0.02, Math.max(this.#base + 0.55, (z0 + z1) / 2 + 0.1)]
    const middle = (y0 + y1) / 2
    const inertia = this.#inertia()
    /** Quanto ele já saiu de dentro das paredes neste frame: dois raios na mesma parede não o tiram duas vezes. */
    const out: Vec = [0, 0, 0]
    const see = (from: readonly [number, number], to: readonly [number, number], bumper = 0) => {
      for (const z of heights) {
        const [a, b] = [from, to].map(([x, y]) => {
          const offset = apply(this.rotation, x, y, z)
          return [this.at[0] + offset[0], this.at[1] + offset[1], this.at[2] + offset[2]] as Vec
        }) as [Vec, Vec]
        const hit = terrain.ray(a, b)
        // Uma rampa é das rodas.
        if (hit === undefined || Math.abs(hit.normal[2]) > 0.6) continue
        let n = unit([hit.normal[0], hit.normal[1], 0])
        if (stepped(terrain, hit.point, n)) continue
        let depth = -((b[0] - hit.point[0]) * n[0] + (b[1] - hit.point[1]) * n[1])
        if (bumper !== 0 && depth > POST) {
          // Um poste no meio do para-choque: sair de lado seria longe demais.
          n = unit([-this.rotation[1]! * bumper, -this.rotation[4]! * bumper, 0])
          depth = 0.05
        }
        const left = Math.max(0, Math.min(depth, most) - dot(out, n))
        for (let i = 0; i < 2; i++) out[i]! += n[i]! * left
        this.#touch([hit.point[0], hit.point[1], hit.point[2]], n, left, inertia)
      }
    }
    for (const x of [0, x0, x1]) {
      see([x, middle], [x, y1])
      see([x, middle], [x, y0])
    }
    for (const y of [y1 * 0.6, y0 * 0.6]) {
      see([0, y], [x0, y])
      see([0, y], [x1, y])
    }
    for (const x of [x0, x1]) {
      see([0, y1], [x, y1], 1)
      see([0, y0], [x, y0], -1)
    }
  }

  /** Encostou em algo em `point`: perde a velocidade contra ele e sai de dentro. */
  #touch(point: Vec, n: Vec, depth: number, inertia: Vec, other?: Vec, otherMass?: number): Vec {
    // Na altura do centro de massa: uma parede não o levanta.
    const arm = this.#arm([point[0] - this.at[0], point[1] - this.at[1], 0])
    arm[2] = 0
    const { speed, impulse } = this.#bounce(arm, n, 0.15, 0.3, inertia, other, otherMass)
    this.touching = true
    const [aheadX, aheadY] = [this.rotation[1]!, this.rotation[4]!]
    const facing = n[0] * aheadX + n[1] * aheadY
    if (this.forward >= 0 && facing < -0.03 && facing > -0.7) this.#follow = Math.sign(aheadX * n[1] - aheadY * n[0]) * Math.asin(-facing)
    if (speed > this.impact) {
      this.impact = speed
      this.frontal = n[0] * this.rotation[1]! + n[1] * this.rotation[4]! < -0.5
    }
    for (let i = 0; i < 2; i++) this.at[i]! += n[i]! * depth
    return impulse
  }

  #against({ at, rotation, box, velocity, mass, hit }: Obstacle): void {
    const [mine, its] = [spanOf(this.at, this.rotation, this.#box), spanOf(at, rotation, box)]
    if (mine.low + 0.15 > its.high || its.low > mine.high - 0.1) return
    const found = overlap(mine.corners, its.corners)
    if (found === undefined) return
    // O que é bem mais leve sai do caminho, e o que não se move empurra por inteiro.
    const share = mass === Infinity ? 1 : mass / (mass + this.mass)
    const impulse = this.#touch([...found.point, at[2]], [...found.normal, 0], found.depth * share, this.#inertia(), velocity, mass)
    if (mass !== Infinity) hit([-impulse[0], -impulse[1], 0])
    this.wake()
  }
}

/** Uma matriz de rotação de novo exata, com a frente mantida. */
function straight(m: readonly number[]): Matrix {
  const ahead = unit([m[1]!, m[4]!, m[7]!])
  const right = unit(cross(ahead, [m[2]!, m[5]!, m[8]!]))
  const up = cross(right, ahead)
  return [right[0], ahead[0], up[0], right[1], ahead[1], up[1], right[2], ahead[2], up[2]]
}

type Point = readonly [x: number, y: number]

/** Os cantos de uma caixa vista de cima, em volta dela, e entre que alturas ela está. */
function spanOf(at: Vec, rotation: Matrix, [x0, y0, z0, x1, y1, z1]: Box): { corners: Point[]; low: number; high: number } {
  const corners = ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => {
    const [dx, dy] = apply(rotation, x, y, (z0 + z1) / 2)
    return [at[0] + dx, at[1] + dy] as const
  })
  const heights = [z0, z1].map((z) => at[2] + apply(rotation, 0, 0, z)[2])
  return { corners, low: Math.min(...heights), high: Math.max(...heights) }
}

/** Por onde `a` sai de dentro de `b`, dois retângulos vistos de cima, quanto, e onde eles se tocam. */
export function overlap(a: readonly Point[], b: readonly Point[]): { normal: [number, number]; depth: number; point: [number, number] } | undefined {
  const centre = (corners: readonly Point[]): Point => [corners.reduce((sum, [x]) => sum + x, 0) / 4, corners.reduce((sum, [, y]) => sum + y, 0) / 4]
  const [ca, cb] = [centre(a), centre(b)]
  let best: { normal: [number, number]; depth: number } | undefined
  for (const corners of [a, b]) {
    for (const i of [0, 1]) {
      const [p, q] = [corners[i]!, corners[i + 1]!]
      const length = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (length < 1e-6) return undefined
      const axis: Point = [(q[1] - p[1]) / length, -(q[0] - p[0]) / length]
      const [ra, rb] = [a, b].map((all) => all.map(([x, y]) => x * axis[0] + y * axis[1])) as [number[], number[]]
      const depth = Math.min(Math.max(...ra) - Math.min(...rb), Math.max(...rb) - Math.min(...ra))
      if (depth <= 0) return undefined
      if (best !== undefined && depth >= best.depth) continue
      const sign = (ca[0] - cb[0]) * axis[0] + (ca[1] - cb[1]) * axis[1] < 0 ? -1 : 1
      best = { normal: [axis[0] * sign, axis[1] * sign], depth }
    }
  }
  const within = (corners: readonly Point[], [x, y]: Point) => {
    const sides = corners.map(([px, py], i) => {
      const [qx, qy] = corners[(i + 1) % 4]!
      return (qx - px) * (y - py) - (qy - py) * (x - px)
    })
    return sides.every((side) => side >= -1e-9) || sides.every((side) => side <= 1e-9)
  }
  const touching = [...a.filter((point) => within(b, point)), ...b.filter((point) => within(a, point))]
  const points = touching.length > 0 ? touching : [ca, cb]
  return { ...best!, point: [points.reduce((sum, [x]) => sum + x, 0) / points.length, points.reduce((sum, [, y]) => sum + y, 0) / points.length] }
}
