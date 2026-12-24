// As texturas que os scripts criam (sim/src/game/pictures.ts), para DrawSprite, DrawMarker e afins, e como esticá-las na cena.

/** Quantas imagens, e quantas cores de cada uma, ficam guardadas. */
const [KEPT, TINTS] = [64, 8]

/** @type {Map<string, { version?: string, image?: ImageBitmap, loading?: Promise<void>, used: number }>} */
const pictures = new Map()
/** As imagens já coloridas, pela cor. */
const tints = new WeakMap()

/** A imagem `id` ("textura.versão"), se já chegou; enquanto uma versão nova não chega, a anterior. `arrived` avisa que há o que desenhar de novo. */
export function pictureOf(id, arrived) {
  if (id === undefined) return undefined
  const [key, version] = id.split('.')
  let picture = pictures.get(key)
  if (picture === undefined) {
    pictures.set(key, (picture = { used: 0 }))
    clean()
  }
  picture.used = performance.now()
  if (picture.version !== version && picture.loading === undefined) {
    picture.loading = load(id)
      .then((image) => {
        picture.image?.close()
        picture.image = image
        arrived()
      })
      .catch((error) => console.debug(error))
      .finally(() => {
        picture.version = version
        picture.loading = undefined
      })
  }
  return picture.image
}

async function load(id) {
  const response = await fetch(`picture/${id}`)
  if (!response.ok) return undefined
  const size = response.headers.get('x-size')?.split('x').map(Number)
  if (size === undefined) return createImageBitmap(await response.blob())
  return createImageBitmap(new ImageData(new Uint8ClampedArray(await response.arrayBuffer()), ...size))
}

function clean() {
  if (pictures.size <= KEPT) return
  const [[key, oldest]] = [...pictures].filter(([, { loading }]) => loading === undefined).sort(([, a], [, b]) => a.used - b.used)
  oldest.image?.close()
  pictures.delete(key)
}

/** Espera as imagens pedidas, para uma captura. */
export async function picturesSettled() {
  for (const { loading } of pictures.values()) await loading
}

/** A imagem multiplicada pela cor, como o jogo faz: branco a deixa como é. */
export function tinted(image, [r, g, b]) {
  if (r === 255 && g === 255 && b === 255) return image
  if (!tints.has(image)) tints.set(image, new Map())
  const colors = tints.get(image)
  const key = (r << 16) | (g << 8) | b
  let sheet = colors.get(key)
  if (sheet === undefined) {
    // Uma cor que muda a cada quadro não enche a memória.
    if (colors.size >= TINTS) colors.delete(colors.keys().next().value)
    sheet = new OffscreenCanvas(image.width, image.height)
    const g2 = sheet.getContext('2d')
    g2.drawImage(image, 0, 0)
    g2.globalCompositeOperation = 'multiply'
    g2.fillStyle = `rgb(${r},${g},${b})`
    g2.fillRect(0, 0, image.width, image.height)
    // O fundo transparente continua transparente.
    g2.globalCompositeOperation = 'destination-in'
    g2.drawImage(image, 0, 0)
    colors.set(key, sheet)
  }
  return sheet
}

/**
 * Estica uma imagem num triângulo da tela.
 * @param {CanvasRenderingContext2D} g
 * @param {CanvasImageSource & { width: number, height: number }} image
 * @param {[number, number][]} corners os cantos na tela
 * @param {[number, number][]} uv onde cada canto cai na imagem, de 0 a 1
 */
export function drawTriangle(g, image, corners, uv) {
  const [[x0, y0], [x1, y1], [x2, y2]] = corners
  const [[u0, v0], [u1, v1], [u2, v2]] = uv.map(([u, v]) => [u * image.width, v * image.height])
  const area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)
  if (area === 0) return
  const across = (p0, p1, p2) => [((p1 - p0) * (v2 - v0) - (p2 - p0) * (v1 - v0)) / area, ((p2 - p0) * (u1 - u0) - (p1 - p0) * (u2 - u0)) / area]
  const [[a, c], [b, d]] = [across(x0, x1, x2), across(y0, y1, y2)]
  // Meio pixel para fora, para não haver fresta entre triângulos vizinhos.
  const [mx, my] = [(x0 + x1 + x2) / 3, (y0 + y1 + y2) / 3]
  g.save()
  g.beginPath()
  for (const [x, y] of corners) {
    const far = Math.hypot(x - mx, y - my) || 1
    g.lineTo(x + ((x - mx) / far) * 0.7, y + ((y - my) / far) * 0.7)
  }
  g.clip()
  g.transform(a, b, c, d, x0 - a * u0 - c * v0, y0 - b * u0 - d * v0)
  g.drawImage(image, 0, 0)
  g.restore()
}
