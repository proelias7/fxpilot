import { getMapTile } from "./api";

/** Sem internet, tenta de novo só depois deste tempo. */
const RETRY = 30_000;

const tiles = new Map<string, ImageBitmap | null>();
let blockedUntil = 0;

/** O quadro, se já chegou. Senão pede uma vez e chama `onLoad` quando chegar. */
export function cityTile(zoom: number, x: number, y: number, onLoad: () => void): ImageBitmap | undefined {
  const key = `${zoom}/${x}/${y}`;
  const known = tiles.get(key);
  if (known !== undefined || performance.now() < blockedUntil) return known ?? undefined;
  tiles.set(key, null);
  getMapTile(zoom, x, y).then(
    (image) => {
      tiles.set(key, image);
      onLoad();
    },
    () => {
      tiles.delete(key);
      blockedUntil = performance.now() + RETRY;
    },
  );
}
