import { type Clip, TURN } from './geometry/clips.ts'
import { joaat } from './geometry/meta.ts'
import { type Playing, poseOf } from './skeleton.ts'

/** Um .ycd, pelo nome ou pelo hash dele. */
type Dict = string | number

/** De onde vêm os clipes (sim/src/clips.ts): se um dict traz um, e os movimentos dele, quando já foram lidos. */
export interface Source {
  has(dict: Dict, name: string): boolean
  of(dict: Dict, name: string): Clip | undefined
}

/** O que um ped faz com o corpo quando nenhum script o anima. */
export interface Doing {
  /** Onde ele está e para onde olha, em graus. */
  readonly at: readonly [x: number, y: number]
  readonly heading: number
  /** A velocidade, em m/s. */
  readonly speed: number
  /** Quantos metros os pés estão acima do chão. */
  readonly air: number
  readonly crouched: boolean
  readonly female: boolean
  /** O jeito de andar que um script pôs nele. */
  readonly clipset: number | undefined
  /** A arma na mão, para onde ele a aponta, em graus para cima, e há quantos ms foram o último tiro e o último golpe. */
  readonly weapon?: { readonly group: string; readonly model: string }
  readonly aim?: number
  readonly reloading?: boolean
  readonly shot?: number
  readonly struck?: number
  /** O .ycd de quem vai na moto em que ele está. */
  readonly riding?: string
  /** O .ycd do lado do carro por onde ele entra. */
  readonly entering?: string
}

/** Os passos do mais lento para o mais rápido, e quantos metros por segundo cada um cobre num clipe que não o diz. */
const PACES = [['walk', 1.6], ['run', 4], ['sprint', 7]] as const
/** Quanto o corpo leva para passar de um jeito de estar a outro, em ms. */
const SHIFT = 180
/** Quanto o passo leva para aparecer e para sumir, em ms, e a velocidade a partir da qual ele anda. */
const [STARTS, STOPS, MOVES] = [260, 300, 0.2]
/** Quanto o último passo de quem para leva para entrar e para dar lugar ao corpo parado, e quanto dele se vê, em ms. */
const [SETTLES, SETTLED, LASTS] = [220, 450, 1100]
const CROUCHES: readonly Dict[] = ['move_ped_crouched', 'move_crouch_proto']
const STANDS = {
  male: ['move_m@multiplayer', 'move_m@generic'],
  female: ['move_f@multiplayer', 'move_f@generic', 'move_m@generic'],
} as const
const [STRAFE, JUMP, FALL] = ['move_strafe@generic', 'move_jump', 'move_fall']
/** Os passos de quem aponta uma arma, conforme o lado para onde vai, em graus para a direita. */
const SIDEWAYS = [[-180, 'bwd_180'], [-135, 'bwd_-135'], [-90, 'bwd_-90'], [-45, 'fwd_-45'], [0, 'fwd_0'], [45, 'fwd_45'], [90, 'fwd_90'], [135, 'fwd_135'], [180, 'bwd_180']] as const
/** Quanto a arma aponta para baixo e para cima nos clipes de quem mira nos extremos, em graus. */
const [LOW, HIGH] = [-55, 65]
/** Quanto do salto já passou no clipe quando os pés saem do chão, e quando a queda toma o lugar dele, em segundos. */
const [TAKEOFF, FALLING] = [0.2, 0.75]

interface Arms {
  /** Com a arma abaixada, com ela apontada, e o clipe da recarga. */
  readonly carry: readonly string[]
  readonly aim?: string
  readonly reload?: string
}
const armsOf = (kind: string, reload: string, aim = `weapons@${kind}`): Arms => ({ carry: [`weapons@${kind}f`, `weapons@${kind}`], aim, reload: `weapons@${reload}_str` })
const PISTOL = armsOf('pistol@', 'pistol@pistol')
const ARMS: Readonly<Record<string, Arms>> = {
  GROUP_PISTOL: PISTOL,
  GROUP_STUNGUN: PISTOL,
  GROUP_TRANQILIZER: PISTOL,
  GROUP_SMG: armsOf('submg@', 'rifle@lo@smg'),
  GROUP_RIFLE: armsOf('rifle@', 'rifle@lo@carbine', 'weapons@rifle@lo@'),
  GROUP_SHOTGUN: armsOf('rifle@', 'rifle@lo@pump', 'weapons@rifle@lo@'),
  GROUP_SNIPER: armsOf('rifle@', 'rifle@hi@sniper_rifle', 'weapons@rifle@hi@'),
  GROUP_MG: armsOf('machinegun@', 'machinegun@mg'),
  GROUP_HEAVY: { carry: ['weapons@heavy@rpg'], aim: 'weapons@heavy@rpg', reload: 'weapons@heavy@rpg_str' },
  GROUP_THROWN: { carry: ['weapons@projectile@'], aim: 'weapons@projectile@' },
  GROUP_FIREEXTINGUISHER: { carry: ['weapons@misc@fire_ext'], aim: 'weapons@misc@fire_ext' },
}
const [MICRO, MINIGUN] = [armsOf('submg@micro_smg', 'submg@micro_smg'), { carry: ['weapons@heavy@minigun'], aim: 'weapons@heavy@minigun' }]
/** As de bater que se seguram com as duas mãos, e as que são uma lâmina curta. */
const [LARGE, KNIFE] = [/bat|gclub|poolcue|battleaxe|stonehatchet/, /knife|dagger|bottle|switchblade/]
const armsWith = ({ group, model }: { readonly group: string; readonly model: string }): Arms | undefined => {
  if (group === 'GROUP_MELEE') return { carry: [LARGE.test(model) ? 'weapons@melee_2h' : 'weapons@melee_1h'] }
  if (/minigun/.test(model)) return MINIGUN
  return group === 'GROUP_SMG' && /micro|mini/.test(model) ? MICRO : ARMS[group]
}

/** Um golpe: o clipe, de que segundo a que segundo dele, e quantas vezes mais rápido. */
type Blow = readonly [dict: string, name: string, from: number, to: number]
const FASTER = 1.4
const blowOf = (weapon: Doing['weapon']): Blow => {
  if (weapon?.group !== 'GROUP_MELEE') return ['melee@unarmed@streamed_core', 'short_0_punch', 0.3, 1.35]
  if (LARGE.test(weapon.model)) return ['melee@large_wpn@streamed_core', 'short_0_attack', 0.3, 1.3]
  return KNIFE.test(weapon.model) ? ['melee@knife@streamed_core', 'knife_short_range_0', 0.15, 1.1] : ['melee@small_wpn@streamed_core', 'small_melee_wpn_short_range_0', 0.2, 1.1]
}

/** Quantos passos completos um clipe de andar tem, e em que ponto de um deles ele começa. */
interface Cycle {
  readonly count: number
  readonly offset: number
}
const cycles = new WeakMap<Clip, Cycle>()
const THIGH = 58271
/** O ciclo sai do vaivém da coxa esquerda: clipes de tamanhos diferentes tocam juntos com os pés no mesmo ponto. */
function cycleOf(clip: Clip): Cycle {
  let cycle = cycles.get(clip)
  if (cycle !== undefined) return cycle
  cycle = { count: 1, offset: 0 }
  const values = clip.layers.flatMap(({ tracks }) => tracks).find(({ bone, kind }) => bone === THIGH && kind === TURN)?.values
  const frames = (values?.length ?? 0) / 4
  if (values !== undefined && frames > 4) {
    let most = 0
    for (let count = 1; count <= Math.min(8, frames / 4); count++) {
      let [cos, sin] = [0, 0]
      for (let frame = 0; frame < frames - 1; frame++) {
        // O joelho e o quadril dobram em volta do z do osso.
        const bent = values[frame * 4 + 2]! * (values[frame * 4 + 3]! < 0 ? -1 : 1)
        const angle = (2 * Math.PI * count * frame) / (frames - 1)
        cos += bent * Math.cos(angle)
        sin += bent * Math.sin(angle)
      }
      const strength = Math.hypot(cos, sin)
      if (strength > most * 1.05) [most, cycle] = [strength, { count, offset: Math.atan2(sin, cos) / (2 * Math.PI) }]
    }
  }
  cycles.set(clip, cycle)
  return cycle
}

interface State {
  now: number
  /** Quantos passos completos ele já deu: os pés não escorregam, porque isto só anda com o chão. */
  phase: number
  speed: number
  at: readonly [number, number]
  /** O lado para onde ele vai, visto dele, em graus para a direita. */
  way: number
  /** Quanto de cada jeito de estar já aparece, de 0 a 1. */
  readonly levels: Map<string, number>
  /** A última arma, e para onde ele a apontava: somem aos poucos quando ele a guarda. */
  arms: Arms | undefined
  aim: number
  /** Desde quando ele está no ar, se saiu do chão num pulo, e o mais alto que foi. */
  flight: { readonly since: number; readonly jumped: boolean; peak: number } | undefined
  /** Quanto do voo já passou quando ele pousou, em segundos, para o corpo sair dele aos poucos. */
  flown: { readonly at: number; readonly jumped: boolean } | undefined
  landed: { readonly at: number; readonly strength: number; readonly high: boolean } | undefined
  /** Desde quando ele faz o que só começa: recarregar, golpear, atirar, entrar. */
  readonly since: Map<string, number>
  blow: Blow | undefined
  going: boolean
  /** A maior velocidade de há pouco: diz se quem parou vinha correndo. */
  peak: number
  /** O último passo de quem parou, e em que segundo do clipe ele entrou. */
  stop: { readonly clip: Clip; readonly from: number; readonly at: number } | undefined
  /** O que o corpo mostrou por último. */
  shown: readonly Playing[]
  warmed: number
}

const looped = (seconds: number, length: number) => (length > 0 ? seconds % length : 0)
/** Um giro em graus, de -180 a 180. */
const around = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180
const within = (value: number) => Math.max(0, Math.min(1, value))
/** Começa e acaba devagar. */
const eased = (value: number) => value * value * (3 - 2 * value)
/** O quanto duas misturas de clipes deixam o corpo diferente. */
function apart(a: readonly Playing[], b: readonly Playing[]): number {
  const [one, other] = [poseOf(a)?.parts, poseOf(b)?.parts]
  if (one === undefined || other === undefined) return Infinity
  let sum = 0
  for (let i = 0; i < one.length; i += 7) sum += 1 - Math.abs(one[i]! * other[i]! + one[i + 1]! * other[i + 1]! + one[i + 2]! * other[i + 2]! + one[i + 3]! * other[i + 3]!)
  return sum
}

/**
 * Os clipes do jogo para um ped parado, andando, no ar, agachado ou armado, a camada de baixo da pose dele. Vêm dos .ycd que o
 * usuário exportou do GTA dele, ou do pacote de andar de uma resource; sem eles não há clipe nenhum, e a tela inventa o passo.
 */
export class Gait {
  readonly #clips: Source
  readonly #states = new WeakMap<object, State>()

  constructor(clips: Source) {
    this.#clips = clips
  }

  #find(dicts: readonly Dict[], name: string): Clip | undefined {
    const dict = dicts.find((dict) => this.#clips.has(dict, name))
    return dict === undefined ? undefined : this.#clips.of(dict, name)
  }

  of(ped: object, now: number, doing: Doing): Playing[] {
    if (doing.riding !== undefined) {
      this.#states.delete(ped)
      const sit = doing.aim === undefined ? this.#find([doing.riding], 'sit') ?? this.#find([doing.riding], 'cruise_freewheel_char') : undefined
      return sit === undefined ? [] : [{ clip: sit, seconds: looped(now / 1000, sit.seconds), upper: false, weight: 1 }]
    }
    const stands: Dict[] = [...(doing.clipset === undefined ? [] : [doing.clipset]), ...STANDS[doing.female ? 'female' : 'male']]
    const idle = this.#find(stands, 'idle')
    const arms = doing.weapon && armsWith(doing.weapon)
    // Sem os clipes do que ele faz, a tela faz a pose por conta própria.
    if (idle === undefined || (doing.crouched && !CROUCHES.some((dict) => this.#clips.has(dict, 'idle')))) return []
    if (doing.aim !== undefined && (arms?.aim === undefined || !this.#aims(arms.aim, 1))) return []

    const state = this.#follow(ped, now, doing)
    const playing: Playing[] = []
    const add = (clip: Clip | undefined, seconds: number, weight: number, upper = false, facing = false) => {
      if (clip !== undefined && weight > 0) playing.push({ clip, seconds: Math.min(seconds, clip.seconds), upper, weight: Math.min(1, weight), ...(facing && { facing }) })
    }
    const passed = state.now === now ? 0 : now - state.now
    const level = (name: string, on: boolean, lasts = SHIFT, from = 0) => {
      const to = within((state.levels.get(name) ?? from) + (on ? passed : -passed) / lasts)
      state.levels.set(name, to)
      return eased(to)
    }
    const since = (name: string, on: boolean) => {
      if (!on) state.since.delete(name)
      else if (!state.since.has(name)) state.since.set(name, now)
      return (now - (state.since.get(name) ?? now)) / 1000
    }
    const moving = doing.speed > MOVES
    const sway = level('go', moving, moving ? STARTS : STOPS)
    this.#warm(state, now, stands, arms, doing)
    const gone = Math.hypot(doing.at[0] - state.at[0], doing.at[1] - state.at[1])
    const beat = now / 1000

    const crouch = level('crouch', doing.crouched, SHIFT * 2)
    if (crouch < 1) add(idle, looped(beat, idle.seconds), 1)
    if (crouch < 1) this.#step(state, stands, sway, 1, gone, add)
    if (crouch > 0) {
      const low = this.#find(CROUCHES, 'idle')
      add(low, looped(beat, low?.seconds ?? 0), crouch)
      this.#step(state, CROUCHES, sway, crouch, crouch < 1 ? 0 : gone, add)
    }

    const aiming = level('aim', doing.aim !== undefined)
    const steady = aiming * (1 - crouch)
    if (steady > 0) {
      const stance = this.#find([STRAFE], 'idle')
      add(stance, looped(beat, stance?.seconds ?? 0), steady)
      const from = Math.min(7, Math.floor((state.way + 180) / 45))
      const k = (state.way + 180) / 45 - from
      for (const [side, weight] of [[from, 1], [from + 1, k]] as const) {
        const clip = weight > 0 && sway > 0 ? this.#find([STRAFE], `walk_${SIDEWAYS[side]![1]}_loop`) : undefined
        if (clip !== undefined) add(clip, secondsAt(clip, state.phase), weight * sway * steady)
      }
    }
    this.#settle(state, now, moving && doing.air <= 0.05, doing.crouched ? CROUCHES : stands, steady > 0 || doing.air > 0.05, level, add)
    this.#air(state, now, doing, sway, level, add)

    if (doing.entering !== undefined) add(this.#find([doing.entering], 'd_open_out'), since('enter', true), level('enter', true))
    else {
      since('enter', false)
      state.levels.delete('enter')
    }

    const held = level('held', arms !== undefined)
    if (state.arms !== undefined && held > 0) {
      const walk = sway > 0.5 ? (state.speed > 2.8 ? 'run' : 'walk') : 'idle'
      const { carry, aim, reload } = state.arms
      const dicts = doing.female ? carry : carry.filter((dict) => !dict.endsWith('@f'))
      for (const name of ['idle', 'walk', 'run']) {
        const shown = level(`held ${name}`, name === walk, SHIFT, name === walk ? 1 : 0)
        const clip = shown > 0 ? this.#find(dicts, name) : undefined
        if (clip !== undefined) add(clip, name === 'idle' ? looped(beat, clip.seconds) : looped(state.phase / 2, 1) * clip.seconds, name === 'idle' && walk === 'idle' ? held : held * shown, true)
      }
      if (aim !== undefined && aiming > 0) {
        const shot = doing.shot !== undefined && doing.shot < 400
        const pitch = state.aim < 0 ? state.aim / LOW : state.aim / HIGH
        const way = state.aim < 0 ? 0 : 2
        const pose = this.#aims(aim, 1)
        add(pose, 0, aiming, true, true)
        add(this.#aims(aim, way), 0, aiming * within(pitch), true, true)
        if (shot && aim === 'weapons@projectile@') add(this.#find([aim], 'throw_m_fb_stand'), 0.12 + (doing.shot! / 1000) * FASTER, aiming, true, true)
        else if (shot) {
          for (const [name, weight] of [['fire_med', 1], [way === 0 ? 'fire_low' : 'fire_high', within(pitch)]] as const) add(this.#find([aim], name), doing.shot! / 1000, aiming * weight, true, true)
        }
      }
      const loading = level('reload', doing.reloading === true)
      const at = since('reload', loading > 0)
      if (reload !== undefined) add(this.#find([reload], 'reload_aim'), at, loading, true, true)
    }
    if (doing.struck !== undefined && now - doing.struck > (state.since.get('blow') ?? -Infinity) + 50) {
      state.since.set('blow', now - doing.struck)
      state.blow = blowOf(doing.weapon)
    }
    if (state.blow !== undefined) {
      const [dict, name, from, to] = state.blow
      const at = ((now - state.since.get('blow')!) / 1000) * FASTER + from
      if (at > to) state.blow = undefined
      else add(this.#find([dict], name), at, Math.min(1, (at - from) / 0.1, (to - at) / 0.25))
    }
    Object.assign(state, { now, at: doing.at, shown: playing })
    return playing
  }

  /** O que muda em quem anda, de um frame a outro. */
  #follow(ped: object, now: number, doing: Doing): State {
    let state = this.#states.get(ped)
    if (state === undefined || now < state.now) {
      state = { now, phase: 0, speed: doing.speed, at: doing.at, way: 0, levels: new Map(), arms: undefined, aim: 0, flight: undefined, flown: undefined, landed: undefined, since: new Map(), blow: undefined, going: false, peak: 0, stop: undefined, shown: [], warmed: -Infinity }
      // Quem se vê pela primeira vez já está como está.
      for (const [name, on] of [['crouch', doing.crouched], ['aim', doing.aim !== undefined], ['held', doing.weapon !== undefined], ['go', doing.speed > MOVES]] as const) state.levels.set(name, on ? 1 : 0)
      this.#states.set(ped, state)
    }
    const k = 1 - Math.exp((state.now - now) / SHIFT)
    state.speed = state.speed < MOVES ? doing.speed : state.speed + (doing.speed - state.speed) * k
    const [dx, dy] = [doing.at[0] - state.at[0], doing.at[1] - state.at[1]]
    const flat = Math.hypot(dx, dy)
    // Quem vai mais longe que isto num frame não andou: um script o pôs lá.
    if (flat > 2) state.at = doing.at
    else if (flat > 1e-3) {
      const way = around((Math.atan2(dx, dy) * 180) / Math.PI + doing.heading)
      state.way = (state.levels.get('go') ?? 0) < 0.2 ? way : around(state.way + around(way - state.way) * k)
    }
    if (doing.weapon !== undefined) state.arms = armsWith(doing.weapon)
    if (doing.aim !== undefined) state.aim = doing.aim
    return state
  }

  /** Quem para põe o pé no chão e se ajeita, com o fim do clipe de parar que mais se parece com o corpo de agora. */
  #settle(state: State, now: number, moving: boolean, dicts: readonly Dict[], busy: boolean, level: (name: string, on: boolean, lasts?: number) => number, add: (clip: Clip, seconds: number, weight: number) => void): void {
    if (moving) state.peak = Math.max(state.speed, state.peak * 0.97)
    else if (state.going && !busy && state.stop === undefined) {
      const kind = state.peak > 3 && !dicts.includes(CROUCHES[1]!) ? ['rstop_quick_l', 'rstop_quick_r'] : ['wstop_l_0', 'wstop_r_0']
      let least = Infinity
      for (const clip of kind.map((name) => this.#find(dicts, name))) {
        if (clip === undefined) continue
        for (let from = clip.rest; from < Math.min(clip.rest + 0.7, clip.seconds); from += 0.1) {
          const far = apart(state.shown, [{ clip, seconds: from, upper: false, weight: 1 }])
          if (far < least) [least, state.stop] = [far, { clip, from, at: now }]
        }
      }
    }
    if (!moving) state.peak = 0
    state.going = moving
    if (state.stop === undefined) return
    const { clip, from, at } = state.stop
    const on = !moving && !busy && now - at < LASTS
    const shown = level('settle', on, on ? SETTLES : now - at < LASTS ? SETTLES : SETTLED)
    if (shown > 0 || on) add(clip, from + (now - at) / 1000, shown)
    else state.stop = undefined
  }

  /** Pede antes os clipes do que ele pode fazer a seguir: um que chega no meio do movimento entra de uma vez. */
  #warm(state: State, now: number, stands: readonly Dict[], arms: Arms | undefined, { female }: Doing): void {
    if (now - state.warmed < 1000) return
    state.warmed = now
    for (const name of ['walk', 'run', 'sprint', 'wstop_l_0', 'wstop_r_0', 'rstop_quick_l', 'rstop_quick_r']) this.#find(stands, name)
    for (const name of ['idle', 'walk', 'wstop_l_0', 'wstop_r_0']) this.#find(CROUCHES, name)
    this.#find([JUMP], 'jump_launch_l')
    for (const name of ['fall_high', 'low_land_stand', 'low_land_run']) this.#find([FALL], name)
    if (arms === undefined) return
    for (const name of ['idle', 'walk', 'run']) this.#find(female ? arms.carry : arms.carry.filter((dict) => !dict.endsWith('@f')), name)
    this.#find([STRAFE], 'idle')
    if (arms.aim !== undefined) for (const way of [0, 1, 2] as const) this.#aims(arms.aim, way)
  }

  /** O clipe de quem aponta para baixo (0), em frente (1) ou para cima (2). */
  #aims(dict: string, way: 0 | 1 | 2): Clip | undefined {
    const names = dict === 'weapons@projectile@' ? ['aim_l', 'aim_m', 'aim_h'] : ['aim_low_loop', 'aim_med_loop', 'aim_high_loop']
    return this.#find([dict], names[way]!)
  }

  /** Entre dois passos o corpo mistura os dois, com os pés no mesmo ponto do ciclo. */
  #step(state: State, dicts: readonly Dict[], sway: number, weight: number, gone: number, add: (clip: Clip, seconds: number, weight: number) => void): void {
    if (sway === 0) return
    const paces = PACES.flatMap(([name, usual]) => {
      const clip = this.#find(dicts, name)
      if (clip === undefined || clip.seconds === 0) return []
      const covers = clip.travel > 0.2 ? clip.travel : usual * clip.seconds
      return [{ clip, covers: covers / cycleOf(clip).count, speed: covers / clip.seconds }]
    })
    const above = paces.findIndex((pace) => pace.speed >= state.speed)
    const upper = above < 0 ? paces.length - 1 : above
    const [slow, fast] = [paces[Math.max(0, upper - 1)], paces[upper]]
    if (slow === undefined || fast === undefined) return
    const mix = slow === fast ? 1 : within((state.speed - slow.speed) / (fast.speed - slow.speed || 1))
    state.phase += gone / (slow.covers + (fast.covers - slow.covers) * mix)
    if (mix < 1) add(slow.clip, secondsAt(slow.clip, state.phase), sway * weight)
    if (mix > 0) add(fast.clip, secondsAt(fast.clip, state.phase), (mix < 1 ? mix : 1) * sway * weight)
  }

  /** Quem pula, cai e pousa. */
  #air(state: State, now: number, { air }: Doing, sway: number, level: (name: string, on: boolean, lasts?: number) => number, add: (clip: Clip | undefined, seconds: number, weight: number) => void): void {
    if (air > 0.05) {
      // Quem sai da beira de um lugar alto já aparece longe do chão.
      state.flight ??= { since: now, jumped: air < 0.5, peak: 0 }
      state.flight.peak = Math.max(state.flight.peak, air)
      state.landed = undefined
    } else if (state.flight !== undefined) {
      const { peak } = state.flight
      if (peak > 0.15) state.landed = { at: now, strength: within(peak / 0.6), high: peak > 3 }
      state.flight = undefined
    }
    const flying = level('air', state.flight !== undefined, 130)
    if (state.flight !== undefined) state.flown = { at: (now - state.flight.since) / 1000 + (state.flight.jumped ? TAKEOFF : FALLING), jumped: state.flight.jumped }
    if (state.flown !== undefined && flying > 0) {
      const { at, jumped } = state.flown
      if (jumped) add(this.#find([JUMP], 'jump_launch_l'), at, flying)
      const fall = this.#find([FALL], 'fall_high')
      add(fall, looped(at, fall?.seconds ?? 0), flying * within(jumped ? (at - FALLING) / 0.3 : 1))
    }
    if (state.landed !== undefined) {
      const { at, strength, high } = state.landed
      const [passed, moving] = [now - at, sway > 0.3]
      const left = 1 - Math.max(0, passed - (moving ? 120 : 250)) / (moving ? 250 : 450)
      if (left <= 0) state.landed = undefined
      else add(this.#find([FALL], `${high ? 'high' : 'low'}_land_${moving ? 'run' : 'stand'}`), passed / 1000, strength * left * within(passed / 110))
    }
  }
}

/** Em que segundo de um clipe de andar estão os pés de quem deu `phase` passos. */
function secondsAt(clip: Clip, phase: number): number {
  const { count, offset } = cycleOf(clip)
  return looped(((((phase + offset) / count) % 1) + 1) % 1, 1) * clip.seconds
}

const USUAL = new Set(['move_ped_crouched', 'move_m@generic', 'move_f@generic', 'move_m@multiplayer', 'move_f@multiplayer'].map((name) => joaat(name)))
/** O jeito de andar de um script, quando não é o de sempre nem o de agachar, que têm os clipes deles aqui. */
export const styleOf = (clipset: number | undefined): number | undefined => (clipset === undefined || USUAL.has(clipset >>> 0) ? undefined : clipset >>> 0)
