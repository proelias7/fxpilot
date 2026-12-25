/** A câmera livre de quem olha: solta do player, que fica parado. Só contas, para os testes rodarem sem o motor. */
import { type Camera, DEFAULT_FOV } from '../engine/src/core/engine/world/cameras.ts'
import { apply, fromEuler, toEuler } from '../engine/src/core/engine/world/rotation.ts'

/** As teclas com que ela voa, pelo nome no FiveM (keys.ts). */
const KEYS = new Set(['W', 'A', 'S', 'D', 'E', 'Q', 'SPACE', 'LSHIFT', 'RSHIFT'])
/** Metros por segundo ao soltar do player, e até onde a roda a leva. */
const [SPEED, SLOWEST, FASTEST] = [6, 0.5, 80]
/** Quanto o Shift acelera. */
const SHIFT = 4
/** Quanto a velocidade leva para alcançar a das teclas, em segundos, e abaixo de quanto ela para de vez, em m/s. */
const [EASE, STILL] = [0.08, 0.01]
/** A prumo não dá para saber para onde é a frente. */
const STEEPEST = 89
/** Sem mapa embaixo, o quanto ela fica acima do chão desenhado, em metros. */
const CLEAR = 0.3

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export class FreeCam {
  x: number
  y: number
  z: number
  #heading: number
  #pitch: number
  #speed = SPEED
  #velocity = [0, 0, 0]
  readonly #held = new Set<string>()
  /** O chão do mapa embaixo de onde ela está, se há um, onde ele foi medido e o mais baixo que ela já viu. */
  #under: number | undefined
  #at = ''
  #low = Infinity

  /** Começa onde `from` está e olhando para o mesmo lado, sem o roll. */
  constructor(from: Camera) {
    const [pitch, , yaw] = toEuler(from.rotation, 2)
    ;[this.x, this.y, this.z] = [from.x, from.y, from.z]
    this.#heading = yaw
    this.#pitch = clamp(pitch, -STEEPEST, STEEPEST)
  }

  get camera(): Camera {
    const { x, y, z } = this
    return { handle: 0, script: '', x, y, z, rotation: fromEuler(this.#pitch, 0, this.#heading, 2), fov: DEFAULT_FOV }
  }

  key(name: string, down: boolean): void {
    if (!KEYS.has(name)) return
    if (down) this.#held.add(name)
    else this.#held.delete(name)
  }

  /** Solta as teclas. */
  release(): void {
    this.#held.clear()
  }

  /** O mouse gira, e a roda muda a velocidade: `zoom` acima de 1 é rolar para trás, mais devagar. */
  look(right: number, down: number, zoom: number): void {
    this.#heading -= right
    this.#pitch = clamp(this.#pitch - down, -STEEPEST, STEEPEST)
    this.#speed = clamp(this.#speed / zoom ** 2, SLOWEST, FASTEST)
  }

  /**
   * Voa por `seconds`. `under`: o chão do mapa embaixo de um ponto; `base`: o que se desenharia sem a câmera livre.
   * Devolve o chão a desenhar, que só desce com o que há embaixo dela. Sem mapa ali, ela não passa dele.
   */
  advance(seconds: number, under: (x: number, y: number, z: number) => number | undefined, base: number): number {
    const time = clamp(seconds, 0, 0.1)
    const held = (...keys: string[]) => (keys.some((key) => this.#held.has(key)) ? 1 : 0)
    const rotation = fromEuler(this.#pitch, 0, this.#heading, 2)
    const ahead = apply(rotation, 0, 1, 0)
    const side = apply(rotation, 1, 0, 0)
    const [forward, right, up] = [held('W') - held('S'), held('D') - held('A'), held('E', 'SPACE') - held('Q')]
    const wanted = [0, 1, 2].map((i) => ahead[i]! * forward + side[i]! * right + (i === 2 ? up : 0))
    // Na diagonal ela não vai mais depressa.
    const speed = (this.#speed * (held('LSHIFT', 'RSHIFT') ? SHIFT : 1)) / Math.max(1, Math.hypot(...wanted))
    const ease = 1 - Math.exp(-time / EASE)
    this.#velocity = this.#velocity.map((value, i) => value + (wanted[i]! * speed - value) * ease)
    if (this.#held.size === 0 && Math.hypot(...this.#velocity) < STILL) this.#velocity = [0, 0, 0]
    this.x += this.#velocity[0]! * time
    this.y += this.#velocity[1]! * time
    this.z += this.#velocity[2]! * time

    const at = `${this.x},${this.y},${this.z}`
    if (at !== this.#at) {
      this.#at = at
      this.#under = under(this.x, this.y, this.z)
      if (this.#under !== undefined) this.#low = Math.min(this.#low, this.#under)
    }
    const floor = Math.min(base, this.#low)
    if (this.#under === undefined) this.z = Math.max(this.z, floor + CLEAR)
    return floor
  }
}
