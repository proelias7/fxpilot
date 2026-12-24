// Os quadros do mapa desenhado de Los Santos, que o fxpilot baixa no primeiro uso e guarda no disco. Offline não há
// quadro nenhum, e quem desenha usa o fundo liso.

/** Pedidos ao mesmo tempo. */
const PARALLEL = 4
/** Quadro que falhou tenta de novo depois deste tempo, que dobra até o máximo. */
const RETRY = 1_000
const RETRY_MAX = 30_000

const tiles = new Map()
let wanted = []
let loading = 0

/** Quem espera não haver mais quadro a caminho. */
let settled = []

/** Quando tudo o que o último desenho pediu chegou, ou falhou. */
export function tilesSettled() {
  return new Promise((done) => {
    settled.push(done)
    queueMicrotask(next)
  })
}

/** O que o desenho anterior pediu e ainda não começou sai da fila: depois de um zoom, seriam quadros fora da tela. */
export function forgetWanted() {
  wanted = []
}

function entry(zoom, x, y, onLoad) {
  const key = `${zoom}/${x}/${y}`
  let tile = tiles.get(key)
  if (!tile) tiles.set(key, (tile = { failures: 0, retryAt: 0 }))
  if (!tile.image && !tile.loading && performance.now() >= tile.retryAt && !wanted.some((w) => w.tile === tile)) {
    wanted.push({ tile, key, onLoad })
    // Só depois de o desenho terminar de pedir.
    queueMicrotask(next)
  }
  return tile
}

/** O quadro, se já chegou. Senão entra na fila, e `onLoad` avisa quando vale desenhar de novo. */
export function cityTile(zoom, x, y, onLoad) {
  return entry(zoom, x, y, onLoad).image
}

const reader = new OffscreenCanvas(256, 256).getContext('2d', { willReadFrequently: true })

/** As cores do quadro, uma por ponto (ABGR), para quem o põe em perspectiva. */
export function cityPixels(zoom, x, y, onLoad) {
  const tile = entry(zoom, x, y, onLoad)
  if (!tile.image) return undefined
  if (!tile.pixels) {
    reader.drawImage(tile.image, 0, 0)
    tile.pixels = new Uint32Array(reader.getImageData(0, 0, 256, 256).data.buffer)
  }
  return tile.pixels
}

function next() {
  while (loading < PARALLEL && wanted.length) {
    const { tile, key, onLoad } = wanted.shift()
    tile.loading = true
    loading++
    fetch(`map/${key}`)
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status))
        tile.image = await createImageBitmap(await response.blob())
        onLoad()
      })
      .catch(() => {
        // Só este quadro espera: um que falhou não pode deixar o resto do mapa desfocado.
        const delay = Math.min(RETRY_MAX, RETRY * 2 ** tile.failures++)
        tile.retryAt = performance.now() + delay
        setTimeout(onLoad, delay + 10)
      })
      .finally(() => {
        tile.loading = false
        loading--
        next()
      })
  }
  if (loading === 0) for (const done of settled.splice(0)) done()
}
