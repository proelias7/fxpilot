// O chão e o céu que a câmera de um script vê: o mapa desenhado de Los Santos deitado na altura do jogador, em
// perspectiva. Não há relevo nem prédios, mas dá para saber onde a câmera está, para onde olha e se ela se mexe.

const TILE = 256

const mix = (a, b, k) => a + (b - a) * k
/** Cores em [r, g, b]: do horizonte ao alto do céu, a névoa ao longe e o chão sem mapa. */
const [HORIZON, ZENITH, BARE] = [[200, 214, 224], [84, 128, 176], [104, 116, 92]]

function sheetOf(width, height) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  const image = context.createImageData(width, height)
  return { width, height, canvas, context, image, pixels: new Uint32Array(image.data.buffer) }
}

// O fundo é pintado menor que a tela e esticado: o mapa já é borrado de perto. Com a câmera em movimento vai o
// menor, para não tirar tempo das NUIs, que dividem o processo com ele; parada, o outro.
const [MOVING, STILL] = [sheetOf(320, 180), sheetOf(800, 450)]
let last = ''
let sheet = MOVING

/**
 * @param {{ x: number, y: number, z: number, m: readonly number[], fov: number }} camera
 * @param {number} floor altura do chão
 * @param {{ x: number, y: number, perX: number, perY: number, maxZoom: number }} city onde o mundo cai no mapa (plan.js)
 * @param {(zoom: number, x: number, y: number) => Uint32Array | undefined} tile cores de um quadro do mapa
 * @param {number} version muda quando chega um quadro novo
 */
export function paintGround(camera, floor, city, tile, version) {
  const { x: cx, y: cy, z: cz, m, fov } = camera
  const key = [cx, cy, cz, floor, fov, version, ...m].join()
  if (key === last && sheet === STILL) return sheet.canvas
  sheet = key === last ? STILL : MOVING
  last = key
  const { width: WIDTH, height: HEIGHT, pixels } = sheet
  const half = Math.tan((fov * Math.PI) / 360)
  const wide = half * (WIDTH / HEIGHT)
  // Uma câmera embaixo do chão conhecido (um porão) ainda vê algum chão.
  const drop = Math.min(floor, cz - 0.4) - cz
  const found = new Map()
  /** O quadro mais detalhado que já chegou para o lugar, até o nível pedido. */
  const at = (zoom, tx, ty) => {
    const id = (zoom << 12) | (tx << 6) | ty
    let hit = found.get(id)
    if (hit !== undefined) return hit
    hit = null
    for (let up = 0; up <= zoom && hit === null; up++) {
      const data = tile(zoom - up, tx >> up, ty >> up)
      if (data) hit = { data, zoom: zoom - up }
    }
    found.set(id, hit)
    return hit
  }
  for (let row = 0; row < HEIGHT; row++) {
    const v = (0.5 - (row + 0.5) / HEIGHT) * 2 * half
    for (let column = 0; column < WIDTH; column++) {
      const u = ((column + 0.5) / WIDTH - 0.5) * 2 * wide
      const dx = m[1] + m[0] * u + m[2] * v
      const dy = m[4] + m[3] * u + m[5] * v
      const dz = m[7] + m[6] * u + m[8] * v
      const length = Math.hypot(dx, dy, dz)
      let r, g, b
      if (dz > -1e-4) {
        const rise = Math.min(1, (dz / length) * 1.8) ** 0.7
        r = mix(HORIZON[0], ZENITH[0], rise)
        g = mix(HORIZON[1], ZENITH[1], rise)
        b = mix(HORIZON[2], ZENITH[2], rise)
      } else {
        const t = drop / dz
        ;[r, g, b] = BARE
        const px = (city.x + (cx + t * dx) * city.perX) / TILE
        const py = (city.y - (cy + t * dy) * city.perY) / TILE
        if (px >= 0 && py >= 0 && px < 1 && py < 1) {
          // O nível em que um ponto do mapa tem mais ou menos um ponto da tela.
          const metre = (t * 2 * half) / HEIGHT
          const zoom = Math.max(0, Math.min(city.maxZoom, Math.ceil(-Math.log2(metre * city.perX))))
          const count = 1 << zoom
          const hit = at(zoom, (px * count) | 0, (py * count) | 0)
          if (hit !== null) {
            const size = TILE * (1 << hit.zoom)
            const [fx, fy] = [px * size - 0.5, py * size - 0.5]
            const [x0, y0] = [Math.floor(fx), Math.floor(fy)]
            const [kx, ky] = [fx - x0, fy - y0]
            // Na beirada do quadro o vizinho é ele mesmo: a emenda não aparece.
            const [left, top] = [Math.floor((px * size) / TILE) * TILE, Math.floor((py * size) / TILE) * TILE]
            const lx = Math.max(0, Math.min(TILE - 1, x0 - left))
            const ly = Math.max(0, Math.min(TILE - 1, y0 - top))
            const rx = Math.min(TILE - 1, Math.max(0, x0 + 1 - left))
            const ry = Math.min(TILE - 1, Math.max(0, y0 + 1 - top))
            const [p, q, s, w] = [hit.data[ly * TILE + lx], hit.data[ly * TILE + rx], hit.data[ry * TILE + lx], hit.data[ry * TILE + rx]]
            const blend = (shift) =>
              mix(mix((p >> shift) & 255, (q >> shift) & 255, kx), mix((s >> shift) & 255, (w >> shift) & 255, kx), ky)
            r = blend(0)
            g = blend(8)
            b = blend(16)
          }
        }
        const haze = 1 - Math.exp((-t * length) / 1800)
        r = mix(r * 0.86, HORIZON[0], haze)
        g = mix(g * 0.86, HORIZON[1], haze)
        b = mix(b * 0.86, HORIZON[2], haze)
      }
      pixels[row * WIDTH + column] = 0xff000000 | (b << 16) | (g << 8) | r
    }
  }
  sheet.context.putImageData(sheet.image, 0, 0)
  return sheet.canvas
}
