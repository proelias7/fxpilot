import { getMapTile } from "./api";

/** Pedidos ao mesmo tempo: o navegador abre 6 conexões por servidor, e o mundo, a tela das NUIs e o teclado do simulador precisam das deles. */
const PARALLEL = 2;
/** Quadro que falhou tenta de novo depois deste tempo, que dobra até o máximo. */
const RETRY = 1_000;
const RETRY_MAX = 30_000;

type Tile = { image?: ImageBitmap; loading?: boolean; failures: number; retryAt: number };
type Wanted = { tile: Tile; zoom: number; x: number; y: number; onLoad: () => void };

const tiles = new Map<string, Tile>();
let wanted: Wanted[] = [];
let loading = 0;

/** O que o desenho anterior pediu e ainda não começou sai da fila: depois de um zoom, seriam quadros fora da tela. */
export function forgetWanted() {
  wanted = [];
}

/** O quadro, se já chegou. Senão entra na fila, e `onLoad` avisa quando vale desenhar de novo. */
export function cityTile(zoom: number, x: number, y: number, onLoad: () => void): ImageBitmap | undefined {
  const key = `${zoom}/${x}/${y}`;
  let tile = tiles.get(key);
  if (!tile) tiles.set(key, (tile = { failures: 0, retryAt: 0 }));
  if (!tile.image && !tile.loading && performance.now() >= tile.retryAt && !wanted.some((w) => w.tile === tile)) {
    wanted.push({ tile, zoom, x, y, onLoad });
    // Só depois de o desenho terminar de pedir.
    queueMicrotask(next);
  }
  return tile.image;
}

function next() {
  while (loading < PARALLEL && wanted.length) {
    const { tile, zoom, x, y, onLoad } = wanted.shift()!;
    tile.loading = true;
    loading++;
    getMapTile(zoom, x, y)
      .then(
        (image) => {
          tile.image = image;
          onLoad();
        },
        () => {
          // Só este quadro espera: um que falhou não pode deixar o resto do mapa desfocado.
          const delay = Math.min(RETRY_MAX, RETRY * 2 ** tile.failures++);
          tile.retryAt = performance.now() + delay;
          setTimeout(onLoad, delay + 10);
        },
      )
      .finally(() => {
        tile.loading = false;
        loading--;
        next();
      });
  }
}
