import type { VehicleKind } from './models.ts'

type Vec = readonly [x: number, y: number, z: number]

/** Os campos de um handling.meta, pelo nome que eles têm lá. */
export type Handling = ReadonlyMap<string, number | Vec>

/** O que se sabe de um veículo do jogo sem o handling.meta dele. */
export interface Known {
  readonly kind: VehicleKind
  /** A classe, como GetVehicleClass a dá. */
  readonly type: number
  /** A velocidade máxima estimada, em m/s, a força do motor, a do freio e a aderência; negativas se ninguém as mediu. */
  readonly speed: number
  readonly acceleration: number
  readonly braking: number
  readonly traction: number
  /** A altura do centro de massa e a distância de cada roda ao meio, em metros. */
  readonly heavy: number
  readonly side: number
}

export const G = 9.81
/** A que fração da altura do veículo fica o centro de massa: o modelo o diz só ao jogo. */
export const HEAVY = 0.36
/** A relação da primeira marcha, que é também a da ré, e a da última: são as mesmas em todo veículo do jogo. */
const [FIRST, LAST] = [3.33, 0.9]
/** O giro, de 0 a 1, em que o motor chega a fInitialDriveMaxFlatVel, e a partir do qual ele perde força. */
const [FLAT, FADES] = [1 / 1.2, 0.8]

/** Os handlings de um handling.meta, pelo nome de cada um em minúsculas. */
export function readHandlings(text: string): Map<string, Handling> {
  const found = new Map<string, Handling>()
  for (const item of text.replace(/<!--[^]*?-->/g, '').split(/<handlingName>/i).slice(1)) {
    const name = /^\s*([^<\s]+)/.exec(item)?.[1]?.toLowerCase()
    if (name === undefined) continue
    const fields = new Map<string, number | Vec>()
    const put = (field: string, value: number | Vec) => {
      if ([value].flat().every(Number.isFinite) && !fields.has(field)) fields.set(field, value)
    }
    for (const [, field, value] of item.matchAll(/<([fn]\w+)\s+value\s*=\s*"\s*([^"\s]+)/g)) put(field!, Number(value))
    for (const [, field, attributes] of item.matchAll(/<(vec\w+)\s+([^>]*)>/g)) {
      const axis = (key: string) => Number(new RegExp(`\\b${key}\\s*=\\s*"\\s*([^"\\s]+)`).exec(attributes!)?.[1] ?? NaN)
      put(field!, [axis('x'), axis('y'), axis('z')])
    }
    // Como no jogo, do que se repete vale o primeiro.
    if (!found.has(name)) found.set(name, fields)
  }
  return found
}

/** A relação de uma marcha: 0 é a ré. As do meio dividem por igual a velocidade em que o motor chega ao limite. */
export function ratioOf(gear: number, gears: number): number {
  if (gear <= 0) return FIRST
  if (gears <= 1) return LAST
  const at = (Math.min(gear, gears) - 1) / (gears - 1)
  return 1 / (1 / FIRST + (1 / LAST - 1 / FIRST) * at)
}

/** Os giros em que o câmbio sobe e desce de marcha. */
export const [UP, DOWN] = [0.97, 0.68]

/** Quanto da força do motor há num giro, de 0 a 1. */
export const torqueAt = (rpm: number): number => (rpm <= FADES ? 1 : rpm >= 1.02 ? 0 : 1 - (rpm - FADES) * (1 / 3 / (1 - FADES)))

/** A velocidade, em m/s, em que o motor chega ao limite numa marcha de relação 1. */
export const limitOf = (flat: number): number => flat / 3.6 / FLAT

/** A velocidade máxima no plano: a da primeira marcha em que o ar o segura antes de o câmbio subir, ou a da última. */
export function topSpeedOf(handling: Handling): number {
  const get = (name: string) => handling.get(name) as number
  const limit = limitOf(get('fInitialDriveMaxFlatVel'))
  const drag = get('fInitialDragCoeff') / 1e4
  const gears = Math.max(1, Math.min(10, Math.round(get('nInitialDriveGears'))))
  let low = 0
  for (let gear = 1; gear <= gears; gear++) {
    const ratio = ratioOf(gear, gears)
    const force = get('fInitialDriveForce') * ratio * G
    let high = (limit * 1.02) / ratio
    low = 0
    for (let i = 0; i < 30; i++) {
      const middle = (low + high) / 2
      if (force * torqueAt((middle * ratio) / limit) > drag * middle * middle) low = middle
      else high = middle
    }
    if ((low * ratio) / limit <= UP) break
  }
  return low
}

interface Typical {
  readonly mass: number
  /** Quanto da força vai para a frente. */
  readonly front: number
  readonly steer: number
  readonly spring: number
  readonly shift: number
}
/** O que é comum em cada classe, na ordem dos números delas: os handling.meta do jogo não vêm com o fxpilot. */
const CLASSES: readonly Typical[] = [
  { mass: 1100, front: 1, steer: 40, spring: 2.2, shift: 2 }, { mass: 1500, front: 0.2, steer: 38, spring: 2, shift: 2 }, { mass: 2200, front: 0.4, steer: 36, spring: 2, shift: 1.8 },
  { mass: 1400, front: 0, steer: 38, spring: 2.2, shift: 2.5 }, { mass: 1500, front: 0, steer: 38, spring: 2, shift: 2 }, { mass: 1200, front: 0, steer: 38, spring: 2.2, shift: 2.5 },
  { mass: 1400, front: 0.2, steer: 40, spring: 2.5, shift: 4 }, { mass: 1400, front: 0.2, steer: 40, spring: 2.8, shift: 6 }, { mass: 220, front: 0, steer: 35, spring: 2.5, shift: 3 },
  { mass: 2200, front: 0.4, steer: 36, spring: 1.8, shift: 1.8 }, { mass: 12000, front: 0, steer: 35, spring: 2, shift: 1.3 }, { mass: 3500, front: 0, steer: 38, spring: 2, shift: 1.5 },
  { mass: 2500, front: 0, steer: 37, spring: 2, shift: 1.5 }, { mass: 100, front: 0, steer: 40, spring: 2.5, shift: 3 }, { mass: 2000, front: 0, steer: 35, spring: 2, shift: 2 },
  { mass: 4000, front: 0, steer: 35, spring: 2, shift: 2 }, { mass: 6000, front: 0, steer: 35, spring: 2, shift: 2 }, { mass: 6000, front: 0, steer: 38, spring: 2, shift: 1.5 },
  { mass: 2000, front: 0.1, steer: 38, spring: 2.2, shift: 2.5 }, { mass: 9000, front: 0.4, steer: 35, spring: 2, shift: 1.5 }, { mass: 9000, front: 0, steer: 35, spring: 2, shift: 1.3 },
  { mass: 9000, front: 0, steer: 35, spring: 2, shift: 1.5 }, { mass: 800, front: 0, steer: 32, spring: 3.5, shift: 9 },
]

/** Um handling completo com o que se sabe do veículo e, no resto, o comum na classe dele. */
export function guessed({ kind, type, speed, acceleration, braking, traction, heavy, side }: Known): Handling {
  const { mass, front, steer, spring, shift } = CLASSES[type] ?? CLASSES[1]!
  const bike = kind === 'BIKE' || kind === 'BICYCLE'
  const top = speed > 0 ? speed : 42
  const force = acceleration > 0 ? acceleration : 0.22
  const grip = traction > 0 ? traction : 2
  const wheels = bike ? 2 : 4
  // Com isto o motor chega ao limite pouco depois da velocidade máxima: quem a segura é o ar.
  const flat = (top * 3.6) / 1.165
  const rpm = (top * LAST) / limitOf(flat)
  // Alto o bastante para ele não tombar só de virar no plano, como os do jogo.
  const centre = Math.max(0.3, heavy - (0.6 * side) / grip)
  return new Map<string, number | Vec>([
    ['fMass', mass], ['fInitialDragCoeff', (1e4 * force * LAST * G * torqueAt(rpm)) / (top * top)], ['fPercentSubmerged', 85],
    ['vecCentreOfMassOffset', [0, 0, 0]], ['vecInertiaMultiplier', [1.2, 1.3, 1.6]],
    ['fDriveBiasFront', front], ['nInitialDriveGears', bike || force > 0.24 ? 6 : 5], ['fInitialDriveForce', force], ['fDriveInertia', 1],
    ['fClutchChangeRateScaleUpShift', shift], ['fClutchChangeRateScaleDownShift', shift], ['fInitialDriveMaxFlatVel', flat],
    ['fBrakeForce', braking > 0 ? braking : 0.6], ['fBrakeBiasFront', bike ? 0.6 : 0.55], ['fHandBrakeForce', 0.7], ['fSteeringLock', steer],
    ['fTractionCurveMax', grip], ['fTractionCurveMin', grip * 0.9], ['fTractionCurveLateral', 22.5], ['fTractionSpringDeltaMax', 0.15],
    ['fLowSpeedTractionLossMult', 1], ['fCamberStiffnesss', 0], ['fTractionBiasFront', 0.485], ['fTractionLossMult', 1],
    ['fSuspensionForce', spring], ['fSuspensionCompDamp', 1.2], ['fSuspensionReboundDamp', 1.8], ['fSuspensionUpperLimit', 0.1],
    // Onde a mola não faz força: o carro em repouso fica na altura do modelo.
    ['fSuspensionLowerLimit', -1 / (spring * wheels)], ['fSuspensionRaise', 0], ['fSuspensionBiasFront', 0.5],
    ['fAntiRollBarForce', 0.8], ['fAntiRollBarBiasFront', 0.55], ['fRollCentreHeightFront', centre], ['fRollCentreHeightRear', centre],
    ['fCollisionDamageMult', 1], ['fWeaponDamageMult', 1], ['fDeformationDamageMult', 0.8], ['fEngineDamageMult', 1.5], ['fPetrolTankVolume', 65], ['fOilVolume', 5],
  ])
}

/** O handling de um veículo: o que o handling.meta dele diz e, no que falta, o comum. */
export function completed(own: Handling | undefined, known: Known): Handling {
  const base = guessed(known)
  if (own === undefined) return base
  const all = new Map([...base, ...own])
  // O limite de baixo sai da mola: com a de um e o limite do outro, o carro não ficaria na altura dele.
  if (!own.has('fSuspensionLowerLimit')) all.set('fSuspensionLowerLimit', -1 / ((all.get('fSuspensionForce') as number) * (known.kind === 'BIKE' || known.kind === 'BICYCLE' ? 2 : 4)))
  return all
}
