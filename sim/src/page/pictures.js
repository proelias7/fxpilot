// As texturas que os scripts criam (sim/src/game/pictures.ts), para DrawSprite, DrawMarker e afins, e como esticá-las na cena.

import { onSort, stored, unseen } from './unseen.js'

/** Quantas imagens, e quantas cores de cada uma, ficam guardadas, e por quantos ms depois de saírem de vista. */
const [KEPT, TINTS, HOLD] = [64, 8, 60_000]

/** @type {Map<string, { version?: string, image?: ImageBitmap, loading?: Promise<void>, used: number }>} */
const pictures = new Map()
/** As imagens já coloridas, pela cor. */
const tints = new WeakMap()

/** A imagem `id` ("textura.versão"), se já chegou; enquanto uma versão nova não chega, a anterior. `arrived` avisa que há o que desenhar de novo. */
export function pictureOf(id, arrived) {
  if (id === undefined) return undefined
  const cut = id.lastIndexOf('.')
  const [key, version] = [id.slice(0, cut), id.slice(cut + 1)]
  let picture = pictures.get(key)
  if (picture === undefined) {
    pictures.set(key, (picture = { used: 0 }))
    clean()
    stored()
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
  const response = await fetch(`picture/${encodeURIComponent(id)}`)
  if (!response.ok) return undefined
  const size = response.headers.get('x-size')?.split('x').map(Number)
  if (size === undefined) return createImageBitmap(await response.blob())
  const [bytes, format] = [new Uint8Array(await response.arrayBuffer()), response.headers.get('x-format')]
  if (format !== 'rgba' && format !== 'bgra') return unpacked(bytes, format, ...size)
  if (format === 'bgra') for (let i = 0; i < bytes.length; i += 4) [bytes[i], bytes[i + 2]] = [bytes[i + 2], bytes[i]]
  return createImageBitmap(new ImageData(new Uint8ClampedArray(bytes.buffer), ...size))
}

/** A placa de vídeo, que é quem sabe ler as texturas comprimidas do jogo. */
let gl
function start() {
  const context = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false, premultipliedAlpha: true })
  if (context === null) return null
  const program = context.createProgram()
  for (const [type, source] of [
    // Um triângulo que cobre a tela toda; a primeira linha da textura é a de cima.
    [context.VERTEX_SHADER, `#version 300 es
out vec2 at;
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  at = vec2(corner.x * 0.5 + 0.5, 0.5 - corner.y * 0.5);
  gl_Position = vec4(corner, 0.0, 1.0);
}`],
    [context.FRAGMENT_SHADER, `#version 300 es
precision highp float;
in vec2 at;
uniform sampler2D image;
out vec4 color;
void main() {
  color = texture(image, at);
  color.rgb *= color.a;
}`],
  ]) {
    const shader = context.createShader(type)
    context.shaderSource(shader, source)
    context.compileShader(shader)
    context.attachShader(program, shader)
  }
  context.linkProgram(program)
  context.useProgram(program)
  context.canvas.addEventListener('webglcontextlost', () => (gl = undefined))
  const [s3tc, bptc] = ['WEBGL_compressed_texture_s3tc', 'EXT_texture_compression_bptc'].map((name) => context.getExtension(name))
  const formats = { dxt1: s3tc?.COMPRESSED_RGBA_S3TC_DXT1_EXT, dxt3: s3tc?.COMPRESSED_RGBA_S3TC_DXT3_EXT, dxt5: s3tc?.COMPRESSED_RGBA_S3TC_DXT5_EXT, bc7: bptc?.COMPRESSED_RGBA_BPTC_UNORM_EXT }
  return { context, formats }
}

function unpacked(bytes, format, width, height) {
  gl ??= start()
  const kind = gl?.formats[format]
  if (kind === undefined) return undefined
  const { context } = gl
  Object.assign(context.canvas, { width, height })
  context.viewport(0, 0, width, height)
  const texture = context.createTexture()
  context.bindTexture(context.TEXTURE_2D, texture)
  context.compressedTexImage2D(context.TEXTURE_2D, 0, kind, width, height, 0, bytes)
  for (const filter of [context.TEXTURE_MIN_FILTER, context.TEXTURE_MAG_FILTER]) context.texParameteri(context.TEXTURE_2D, filter, context.NEAREST)
  for (const side of [context.TEXTURE_WRAP_S, context.TEXTURE_WRAP_T]) context.texParameteri(context.TEXTURE_2D, side, context.CLAMP_TO_EDGE)
  context.drawArrays(context.TRIANGLES, 0, 3)
  context.deleteTexture(texture)
  return context.canvas.transferToImageBitmap()
}

function clean() {
  if (pictures.size <= KEPT) return
  const [[key, oldest]] = [...pictures].filter(([, { loading }]) => loading === undefined).sort(([, a], [, b]) => a.used - b.used)
  oldest.image?.close()
  pictures.delete(key)
}

onSort(() => {
  for (const [key, { used, loading, image }] of pictures) {
    if (loading !== undefined || !unseen(used, HOLD)) continue
    image?.close()
    pictures.delete(key)
  }
  return pictures.size > 0
})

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
