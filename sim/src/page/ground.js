// O chão e o céu que a câmera vê: o mapa desenhado de Los Santos deitado na altura do jogador, em
// perspectiva. Não há relevo nem prédios, mas dá para saber onde a câmera está, para onde olha e se ela se mexe.

const TILE = 256

/** Cores em [r, g, b]: do horizonte ao alto do céu, a névoa ao longe e o chão sem mapa. */
const [HORIZON, ZENITH, BARE] = [[200, 214, 224], [84, 128, 176], [104, 116, 92]]

const pack = ([r, g, b]) => (b << 16) | (g << 8) | r
/** O vermelho e o azul de uma cor (ABGR), e o verde: separados, dá para misturar os três com duas contas de inteiro. */
const [RED_BLUE, GREEN] = [0xff00ff, 0xff00]

// As contas com exponencial e raiz são feitas aqui uma vez só: por ponto, custariam mais que o resto do desenho.
/** O céu, do horizonte para cima. */
const SKY = Int32Array.from({ length: 257 }, (_, i) => {
  const rise = Math.min(1, (i / 256) * 1.8) ** 0.7
  return pack(HORIZON.map((from, channel) => Math.round(from + (ZENITH[channel] - from) * rise)))
})
/** A névoa a cada 16 m: quanto fica da cor do chão (de 0 a 128) e o que entra da do horizonte. */
const [STEP, FAR] = [16, 600]
const LEFT = new Int32Array(FAR + 1)
const HAZE = new Int32Array(FAR + 1)
for (let i = 0; i <= FAR; i++) {
  const haze = 1 - Math.exp((-i * STEP) / 1800)
  LEFT[i] = Math.round(0.86 * (1 - haze) * 128)
  HAZE[i] = pack(HORIZON.map((channel) => Math.floor(channel * haze)))
}

function sheetOf(width, height) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  const image = context.createImageData(width, height)
  return { width, height, canvas, context, image, pixels: new Uint32Array(image.data.buffer), painted: '' }
}

// O fundo é pintado menor que a tela e esticado: o mapa já é borrado de perto. Com a câmera em movimento vai o
// menor, para não tirar tempo das NUIs, que dividem o processo com ele; parada, o outro.
const [MOVING, STILL] = [sheetOf(480, 270), sheetOf(960, 540)]

/**
 * @param {{ x: number, y: number, z: number, m: readonly number[], fov: number }} camera
 * @param {number} floor altura do chão
 * @param {{ x: number, y: number, perX: number, perY: number, maxZoom: number }} city onde o mundo cai no mapa (plan.js)
 * @param {(zoom: number, x: number, y: number) => Uint32Array | undefined} tile cores de um quadro do mapa
 * @param {number} version muda quando chega um quadro novo
 * @param {boolean} sharp se a câmera está parada
 */
export function paintGround(camera, floor, city, tile, version, sharp) {
  const { x: cx, y: cy, z: cz, m, fov } = camera
  const sheet = sharp ? STILL : MOVING
  const key = [cx, cy, cz, floor, fov, version, ...m].join()
  if (key === sheet.painted) return sheet.canvas
  sheet.painted = key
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
  const bare = pack(BARE)
  const { maxZoom } = city
  // Onde a câmera está no mapa, e quanto anda nele cada metro, na conta em que ele inteiro mede 1.
  const [ox, oy] = [(city.x + cx * city.perX) / TILE, (city.y - cy * city.perY) / TILE]
  const [perX, perY] = [city.perX / TILE, -city.perY / TILE]
  // O nível em que um ponto do mapa tem mais ou menos um ponto da tela vem de quantos dela cabem num dele.
  const detail = HEIGHT / (2 * half * city.perX * drop)
  // Vizinhos quase sempre caem no mesmo quadro.
  let [zoom, tx, ty, hit] = [-1, -1, -1, null]
  const across = (2 * wide) / WIDTH
  const [ax, ay, az] = [m[0] * across, m[3] * across, m[6] * across]
  let spot = 0
  for (let row = 0; row < HEIGHT; row++) {
    const v = (0.5 - (row + 0.5) / HEIGHT) * 2 * half
    const u = across / 2 - wide
    let dx = m[1] + m[0] * u + m[2] * v
    let dy = m[4] + m[3] * u + m[5] * v
    let dz = m[7] + m[6] * u + m[8] * v
    for (let column = 0; column < WIDTH; column++, spot++, dx += ax, dy += ay, dz += az) {
      const length = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (dz > -1e-4) {
        pixels[spot] = 0xff000000 | SKY[(Math.max(0, dz / length) * 256) | 0]
        continue
      }
      const t = drop / dz
      let color = bare
      const px = ox + t * dx * perX
      const py = oy + t * dy * perY
      if (px >= 0 && py >= 0 && px < 1 && py < 1) {
        const level = Math.min(maxZoom, 32 - Math.clz32(Math.ceil(Math.min(detail * dz, 65536)) - 1))
        const count = 1 << level
        const [nx, ny] = [(px * count) | 0, (py * count) | 0]
        if (level !== zoom || nx !== tx || ny !== ty) {
          hit = at(level, nx, ny)
          zoom = level
          tx = nx
          ty = ny
        }
        if (hit !== null) {
          const { data } = hit
          const size = TILE << hit.zoom
          const [fx, fy] = [px * size, py * size]
          // Na beirada do quadro o vizinho é ele mesmo: a emenda não aparece.
          const [left, top] = [fx & -TILE, fy & -TILE]
          const [bx, by] = [Math.max(0, fx - left - 0.5), Math.max(0, fy - top - 0.5)]
          const [x0, y0] = [bx | 0, by | 0]
          const x1 = x0 < TILE - 1 ? x0 + 1 : x0
          const above = y0 * TILE
          const below = y0 < TILE - 1 ? above + TILE : above
          const [kx, ky] = [((bx - x0) * 128) | 0, ((by - y0) * 128) | 0]
          const [p, q, s, w] = [data[above + x0], data[above + x1], data[below + x0], data[below + x1]]
          const redBlue = mix(mix(p & RED_BLUE, q & RED_BLUE, kx) & RED_BLUE, mix(s & RED_BLUE, w & RED_BLUE, kx) & RED_BLUE, ky)
          const green = mix(mix(p & GREEN, q & GREEN, kx) & GREEN, mix(s & GREEN, w & GREEN, kx) & GREEN, ky)
          color = (redBlue & RED_BLUE) | (green & GREEN)
        }
      }
      const far = Math.min(FAR, (t * length) / STEP) | 0
      const left = LEFT[far]
      const redBlue = (Math.imul(color & RED_BLUE, left) >>> 7) & RED_BLUE
      const green = (Math.imul(color & GREEN, left) >>> 7) & GREEN
      pixels[spot] = 0xff000000 | ((redBlue | green) + HAZE[far])
    }
  }
  sheet.context.putImageData(sheet.image, 0, 0)
  return sheet.canvas
}

/** De `a` a `b`, com `k` de 0 a 128. */
const mix = (a, b, k) => (Math.imul(a, 128 - k) + Math.imul(b, k)) >>> 7
