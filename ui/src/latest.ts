const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Para o que acompanha um arraste e custa caro, como mudar o tamanho da janela encaixada: um `run` por vez, com folga
 * entre eles. O que for pedido no meio vira um só, no fim. Sem isso, os pedidos de um arraste rápido se enfileiram na
 * thread da janela, e as telas seguem mudando de tamanho depois de soltar o mouse. `run` lê o estado na hora em que roda.
 * `gap` é a folga mínima, em ms.
 */
export function latest(run: () => Promise<unknown> | void, gap = 30): () => void {
  let busy = false;
  let again = false;
  return async () => {
    again = true;
    if (busy) return;
    busy = true;
    while (again) {
      again = false;
      const start = performance.now();
      await Promise.resolve(run()).catch(() => {});
      // Quanto mais a janela demora, mais folga ela ganha para o resto.
      await wait(Math.max(gap, 2 * (performance.now() - start)));
    }
    busy = false;
  };
}
