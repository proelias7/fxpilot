import type { ClientEntity, ClientWorld } from '../../engine/src/core/engine/world/client.ts'
import { NetObjType } from '../../engine/src/core/engine/world/entity.ts'
import { apply } from '../../engine/src/core/engine/world/rotation.ts'
import { PED_HEIGHT } from '../geometry/map.ts'

type Vec = readonly [number, number, number]

interface Track {
  /** Onde o client pôs a entidade por último, onde a janela a mostrava então, e quando foi. */
  at: Vec
  from: Vec
  since: number
  /** Quanto a janela leva para chegar lá: o tempo entre as duas últimas posições. */
  lasts: number
  /** O chão percorrido, em metros, e quanto do passo aparece, de 0 a 1. */
  walked: number
  sway: number
  rush: number
  /** O chão embaixo de quem está no ar, o mais alto que ele subiu dali, e quando pousou. */
  under: number | undefined
  peak: number
  landed: number
}

/** O que só o client dono de um ped sabe do corpo dele, e o jogo conta aos outros. */
export interface Posture {
  /** Onde ele está agora: a cópia da rede chega atrasada, e quem já foi embora ainda pareceria perto. */
  readonly at: readonly [x: number, y: number]
  /** A altura do chão embaixo dele, se ele está no ar. */
  readonly under: number | undefined
  /** A altura do chão dele, pisando nele ou no ar; sem valor para quem não está solto a pé. */
  readonly floor: number | undefined
  /** Se esse chão é de um mapa de verdade: quem está logo fora dele vai até ali. */
  readonly known: boolean
  /** Se não dá para saber se um script o pôs com os pés ou o corpo no chão: ninguém desce até ele. */
  readonly unsure: boolean
  /** Se um script o escondeu, o que o jogo conta aos outros. */
  readonly hidden: boolean
}

/** A postura do ped de um player, pelo net id do client dele. */
export type PostureOf = (netId: number) => Posture | undefined

/** O maior intervalo entre duas posições de quem outro client move, em ms: parado há mais que isso, parou mesmo. */
const GAP = 160
/** Quem vai mais longe que isto entre duas posições, em metros, não andou: um script o pôs lá. */
const JUMP = 12
/** Quanto o passo leva para começar e acabar, em ms. */
const EASE = 140
/** De que velocidade, em m/s, até qual o andar vira corrida. */
const [WALK, RUN] = [1.8, 4.5]
/** Quanto os joelhos levam para se esticar depois de um pouso, em ms, e a altura do pulo que os dobra por inteiro. */
const [ABSORB, HIGH] = [260, 0.6]
/** Perto disto do chão, em metros, quem outro client move já pousou; e o que se espera por ele, em ms. */
const [TOUCH, LATE] = [0.05, 400]

/**
 * O movimento das entidades de um client como se vê nele. Quem outro client move chega do servidor aos saltos e sem a
 * velocidade: aqui ela vira a do caminho feito, para os scripts e para as pernas, e a janela o desenha entre um salto e outro.
 */
export class Motion {
  readonly #world: ClientWorld
  readonly #tracks = new Map<ClientEntity, Track>()
  readonly #postureOf: PostureOf
  #now = 0

  constructor(world: ClientWorld, postureOf: PostureOf) {
    this.#world = world
    this.#postureOf = postureOf
  }

  /** Um frame, com todos já onde ficam nele. `under` é o chão embaixo do player, se ele está no ar. */
  turn(now: number, under: number | undefined): void {
    const passed = now - this.#now
    this.#now = now
    const left = new Set(this.#tracks.keys())
    for (const entity of this.#world.entities) {
      left.delete(entity)
      this.#track(entity, now, passed)
      if (entity === this.#world.playerPed) this.#leap(entity, under)
      else if (entity.type === NetObjType.player && entity.owner !== undefined) this.#leap(entity, this.#postureOf(entity.owner)?.under)
    }
    for (const entity of left) this.#tracks.delete(entity)
  }

  #track(entity: ClientEntity, now: number, passed: number): void {
    const at: Vec = [entity.x, entity.y, entity.z]
    const track = this.#tracks.get(entity)
    if (track === undefined) {
      this.#tracks.set(entity, { at, from: at, since: now, lasts: 0, walked: 0, sway: 0, rush: 0, under: undefined, peak: 0, landed: -Infinity })
      return
    }
    const [dx, dy, dz] = [at[0] - track.at[0], at[1] - track.at[1], at[2] - track.at[2]]
    const flat = Math.hypot(dx, dy)
    const jumped = Math.hypot(flat, dz) > JUMP
    const away = entity.owner !== undefined
    if (flat > 0 || dz !== 0) {
      const lasts = away && !jumped ? Math.max(1, Math.min(GAP, now - track.since)) : 0
      const from = lasts === 0 ? at : this.#shown(track)
      if (away) {
        const speed = jumped || entity.vehicle !== undefined ? 0 : (flat / lasts) * 1000 * Math.sign(this.#ahead(entity, dx, dy) || 1)
        // O intervalo entre duas posições varia: a média o disfarça.
        entity.speed = entity.speed === 0 || speed === 0 ? speed : entity.speed + (speed - entity.speed) * 0.4
      }
      // Quem anda dá passos mais curtos que quem corre.
      if (!jumped) track.walked += flat * (1.6 - 0.6 * track.rush)
      Object.assign(track, { at, from, since: now, lasts })
    } else if (away && now - track.since > GAP) entity.speed = 0
    const walking = Math.abs(entity.speed) > 0.2 && entity.vehicle === undefined
    track.sway = Math.max(0, Math.min(1, track.sway + (walking ? passed : -passed) / EASE))
    const rush = Math.max(0, Math.min(1, (Math.abs(entity.speed) - WALK) / (RUN - WALK)))
    if (walking) track.rush += Math.max(-passed / EASE, Math.min(passed / EASE, rush - track.rush))
  }

  /** Quem outro client move ainda aparece no ar um pouco depois de ele o dizer no chão: pousa quando chega lá. */
  #leap(entity: ClientEntity, under: number | undefined): void {
    const track = this.#tracks.get(entity)!
    if (under !== undefined) {
      if (track.under === undefined) track.peak = 0
      Object.assign(track, { under, landed: this.#now })
      track.peak = Math.max(track.peak, this.air(entity))
      return
    }
    if (track.under === undefined) return
    if (entity.owner !== undefined && entity.vehicle === undefined && this.air(entity) > TOUCH && this.#now - track.landed < LATE) return
    track.landed = track.peak > 2 * TOUCH && entity.vehicle === undefined ? this.#now : -Infinity
    track.under = undefined
  }

  /** Quantos metros os pés de um ped estão acima do chão, onde a janela o desenha. */
  air(entity: ClientEntity): number {
    const under = this.#tracks.get(entity)?.under
    return under === undefined ? 0 : Math.max(0, this.place(entity)[2] - PED_HEIGHT - under)
  }

  /** Quanto um ped dobra os joelhos por ter acabado de pousar, de 0 a 1. */
  landing(entity: ClientEntity): number {
    const track = this.#tracks.get(entity)
    if (track === undefined || track.under !== undefined) return 0
    return Math.max(0, 1 - (this.#now - track.landed) / ABSORB) * Math.min(1, track.peak / HIGH)
  }

  /** Um veículo que anda para trás tem a velocidade negativa; um ped nunca tem. */
  #ahead(entity: ClientEntity, dx: number, dy: number): number {
    if (entity.occupants.size === 0) return 1
    const [x, y] = apply(entity.rotation, 0, 1, 0)
    return dx * x + dy * y
  }

  #shown({ at, from, since, lasts }: Track): Vec {
    const k = lasts === 0 ? 1 : Math.min(1, (this.#now - since) / lasts)
    return [0, 1, 2].map((n) => from[n]! + (at[n]! - from[n]!) * k) as unknown as Vec
  }

  /** Onde a janela desenha a entidade. */
  place(entity: ClientEntity): Vec {
    const track = this.#tracks.get(entity)
    // Um script a moveu depois do último frame.
    if (track === undefined || track.at[0] !== entity.x || track.at[1] !== entity.y || track.at[2] !== entity.z) return [entity.x, entity.y, entity.z]
    return this.#shown(track)
  }

  /** O passo de um ped: o chão percorrido, em metros de quem corre, quanto dele aparece e se é de quem anda (0) ou corre (1). */
  step(entity: ClientEntity): { walked: number; sway: number; rush: number } {
    const { walked = 0, sway = 0, rush = 0 } = this.#tracks.get(entity) ?? {}
    return { walked: sway === 0 ? 0 : Math.round(walked * 1000) / 1000, sway: Math.round(sway * 100) / 100, rush: sway === 0 ? 0 : Math.round(rush * 100) / 100 }
  }
}
