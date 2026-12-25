/**
 * Adiantar o relógio a pedido do agente (salário, fome, cooldown, prisão): todos os Wait e SetTimeout rodam de verdade, o mais
 * rápido que a máquina deixa, e o relógio de parede dos scripts (os.time, NOW() do banco) anda junto. A aceleração automática
 * das esperas não mexe nele.
 */

/** Maior pedido, em segundos. */
const LONGEST = 7200
/** Prazo real de um pedido: depois disso, diz quanto andou. */
const DEADLINE = 60_000
/** Quanto o relógio do jogo anda por passo: entre um e outro dá para parar. */
const STEP = 100

interface Current {
  /** Onde o relógio do jogo estava e aonde vai. */
  readonly from: number
  readonly until: number
  readonly started: number
  readonly done: () => void
}

export class Skip {
  /** O que já foi adiantado, em ms. */
  #skipped = 0
  #current: Current | undefined
  readonly #clock: () => number

  constructor(clock: () => number) {
    this.#clock = clock
  }

  /** O relógio de parede dos scripts. */
  readonly now = (): number => Date.now() + this.#skipped + (this.#current === undefined ? 0 : this.#clock() - this.#current.from)

  get active(): boolean {
    return this.#current !== undefined
  }

  /** Começa; `wake` acorda o laço do relógio. */
  async run(seconds: number, wake: () => void): Promise<{ skipped_s: number; real_ms: number; stopped?: string }> {
    if (!(seconds > 0 && seconds <= LONGEST)) throw new Error(`skip: seconds vai de 1 a ${LONGEST}`)
    if (this.#current !== undefined) throw new Error('já há um skip em andamento: espere ele terminar')
    const from = this.#clock()
    const started = performance.now()
    const until = from + seconds * 1000
    await new Promise<void>((done) => {
      this.#current = { from, until, started, done }
      wake()
    })
    const skipped = Math.round((this.#clock() - from) / 100) / 10
    const short = this.#clock() < until - 1
    return {
      skipped_s: skipped,
      real_ms: Math.round(performance.now() - started),
      ...(short ? { stopped: `parou antes do pedido (${seconds} s): o prazo real é de 60 s; chame skip de novo para o resto` } : {}),
    }
  }

  /** Uma rajada de até `budget` ms de máquina; `ready` diz se o relógio pode andar agora. */
  burst(budget: number, ready: () => boolean, advance: (ms: number) => void): void {
    const current = this.#current
    if (current === undefined) return
    const begin = performance.now()
    while (this.#clock() < current.until && performance.now() - begin < budget && ready()) advance(Math.min(STEP, current.until - this.#clock()))
    if (this.#clock() >= current.until || performance.now() - current.started > DEADLINE) this.stop()
  }

  stop(): void {
    const current = this.#current
    if (current === undefined) return
    this.#current = undefined
    this.#skipped += this.#clock() - current.from
    current.done()
  }
}
