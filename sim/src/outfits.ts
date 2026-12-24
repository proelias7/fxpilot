import type { PedAppearance } from '../engine/src/core/engine/world/appearance.ts'

/** O rosto e o cabelo, os componentes que não são roupa. */
const BODY = new Set([0, 2])
/** Quantas peças de uma vez são uma roupa inteira, que o servidor pôs, e não uma peça que alguém escolheu. */
const WHOLE = 4
/** Milissegundos em que as peças da roupa de entrada ainda chegam. */
const DRESSING = 2000
/** Quantas roupas de um player a cor lembra. */
const KEPT = 500

type Pieces = readonly string[]

/** As peças que um ped veste, sem as que estão como o modelo vem. */
function piecesOf({ components, props }: PedAppearance): Pieces {
  const pieces: string[] = []
  for (const [slot, [drawable, texture]] of components) if (!BODY.has(slot) && (drawable !== 0 || texture !== 0)) pieces.push(`${slot}:${drawable}:${texture}`)
  for (const [slot, [drawable, texture]] of props) if (drawable >= 0) pieces.push(`p${slot}:${drawable}:${texture}`)
  return pieces.sort()
}

/** A roupa de um ped, em texto: duas iguais são a mesma roupa. */
export const outfitOf = (appearance: PedAppearance): string => piecesOf(appearance).join(' ')

interface Worn {
  appearance: PedAppearance
  pieces: Pieces
  look: string
  /** Até quando as peças que chegam ainda são da roupa de entrada; sem valor, ela ainda não veio. */
  dressing: number | undefined
  /** O número de cada roupa que ele já vestiu: 0 é a de entrada. */
  numbers: Map<string, number>
  number: number
}

/**
 * Quantas vezes cada player trocou de roupa, para a cor do boneco. A de entrada, que o servidor põe de uma vez quando o
 * personagem nasce, é a 0; cada roupa nova ganha um número, e quem volta a uma volta ao número dela. Um só para todos
 * os players, para cada um ver os outros com a mesma cor.
 */
export class Outfits {
  readonly #worn = new Map<number, Worn>()

  /** O que o player `player` veste agora: chamado a cada frame dele. */
  wear(player: number, appearance: PedAppearance, now: number): void {
    const worn = this.#worn.get(player)
    // Um modelo novo é outro corpo, que ainda vai ganhar a roupa de entrada.
    if (worn === undefined || worn.appearance !== appearance) {
      const pieces = piecesOf(appearance)
      const look = pieces.join(' ')
      this.#worn.set(player, { appearance, pieces, look, dressing: pieces.length >= WHOLE ? now + DRESSING : undefined, numbers: new Map([[look, 0]]), number: 0 })
      return
    }
    const pieces = piecesOf(appearance)
    const look = pieces.join(' ')
    if (look === worn.look) return
    const changed = new Set([...pieces, ...worn.pieces].filter((piece) => pieces.includes(piece) !== worn.pieces.includes(piece)).map((piece) => piece.split(':')[0])).size
    Object.assign(worn, { pieces, look })
    if (worn.dressing === undefined && changed >= WHOLE) worn.dressing = now + DRESSING
    if (worn.dressing !== undefined && now <= worn.dressing) {
      worn.numbers = new Map([[look, 0]])
      worn.number = 0
      return
    }
    if (!worn.numbers.has(look)) {
      if (worn.numbers.size >= KEPT) worn.numbers.delete([...worn.numbers.keys()][1]!)
      worn.numbers.set(look, Math.max(...worn.numbers.values()) + 1)
    }
    worn.number = worn.numbers.get(look)!
  }

  /** O número da roupa de um player. */
  of(player: number): number {
    return this.#worn.get(player)?.number ?? 0
  }
}
