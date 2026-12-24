/** O que a página raiz tem de seu nos quadros: `__pace` são os ms entre um e outro. */
interface Root {
  __pace: number
  readonly performance: { now(): number }
  setTimeout(run: () => void, ms: number): unknown
}

/**
 * Abre a vez de quem pediu um quadro, no ritmo de `__pace`, e devolve como pedir. O quadro em si continua sendo o do
 * navegador, na próxima vez que o monitor atualiza. O que passa de um intervalo é descontado do seguinte: em 200 Hz, 60 por
 * segundo são quadros de 15, 15 e 20 ms, e contar cada um a partir do anterior daria 66.
 *
 * Vai como texto para dentro das páginas (browser.ts): não pode usar nada daqui de fora.
 */
export function turns(root: Root, native: (run: (now: number) => void) => unknown): (go: () => void) => void {
  /** Quanto antes da hora, em ms, um quadro é pedido. */
  const EARLY = 4
  const waiting = new Set<() => void>()
  let due = 0
  let last = 0
  let coming = false
  let timer = false
  const open = () => {
    timer = false
    if (!coming) {
      coming = true
      native((now) => {
        coming = false
        // Num monitor de 59,94 Hz o ritmo é o dele: descontar essa sobra faria um quadro sair cedo de vez em quando. E depois
        // de uma demora de um intervalo ou mais, os quadros perdidos não voltam numa rajada.
        const even = Math.abs(now - last - root.__pace) < root.__pace * 0.005
        due = (even || now - due > root.__pace ? now : due) + root.__pace
        last = now
      })
    }
    const all = [...waiting]
    waiting.clear()
    for (const go of all) go()
  }
  return (go) => {
    waiting.add(go)
    if (timer) return
    timer = true
    root.setTimeout(open, due - EARLY - root.performance.now())
  }
}
