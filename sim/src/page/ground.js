// O chão e o céu que a câmera vê: o mapa desenhado de Los Santos deitado na altura do jogador, em perspectiva, pela placa de
// vídeo. Não há relevo nem prédios, mas dá para saber onde a câmera está, para onde olha e se ela se mexe.

const TILE = 256
/** Quantos quadros do mapa ficam na placa (12 MB): o que a câmera vê e um pouco do que acabou de ver. */
const LAYERS = 48
/** Até quantos metros o chão aparece para quem está nele, e quantos mais a cada metro de altura da câmera. */
const [REACH, HIGHER] = [150, 4]
/** Em que parte do alcance a neblina começa. */
const CLEAR = 0.2

/** Até quantos metros da câmera há o que ver, com ela a `height` metros do chão. Dali em diante é tudo neblina. */
export const reachOf = (height) => REACH + HIGHER * Math.max(0, height)

/** Quanto da cor do horizonte cobre o que está a `far` metros da câmera, de 0 a 1. A conta é a mesma do chão, em FRAGMENT. */
export function hazeAt(far, reach) {
  const k = Math.max(0, Math.min(1, (far / reach - CLEAR) / (1 - CLEAR)))
  return k * k * (3 - 2 * k)
}

/** Quantas linhas a tela teria para escolher o nível de cada quadro: mais que isto só traria mais quadros, sem mais detalhe. */
const LINES = 540
/** De quantos em quantos pontos da tela a câmera pergunta que quadro aparece ali. */
const [COLUMNS, ROWS] = [64, 72]

const VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
precision highp usampler2D;
uniform sampler2DArray tiles;
// Por quadro de cada nível: a camada do mais detalhado que já chegou para aquele lugar, mais um, e o nível dele.
uniform usampler2D table;
uniform mat3 camera;
uniform vec4 screen;
uniform vec4 place;
uniform vec2 lens;
uniform float reach;
uniform int deepest;
out vec4 color;
const vec3 HORIZON = vec3(200.0, 214.0, 224.0) / 255.0;
const vec3 ZENITH = vec3(84.0, 128.0, 176.0) / 255.0;
const vec3 BARE = vec3(104.0, 116.0, 92.0) / 255.0;
void main() {
  // Direita, frente e cima da câmera.
  vec3 ray = camera * vec3((gl_FragCoord.xy / screen.xy * 2.0 - 1.0) * screen.zw, 1.0).xzy;
  float down = min(ray.z, -1e-4);
  float t = lens.x / down;
  // Onde o raio cai no mapa, na conta em que ele inteiro mede 1.
  vec2 at = place.xy + t * ray.xy * place.zw;
  vec2 across = dFdx(at);
  vec2 along = dFdy(at);
  if (ray.z > -1e-4) {
    color = vec4(mix(HORIZON, ZENITH, pow(min(1.0, normalize(ray).z * 1.8), 0.7)), 1.0);
    return;
  }
  float haze = smoothstep(${CLEAR.toFixed(2)}, 1.0, t * length(ray) / reach);
  if (haze >= 1.0) {
    color = vec4(HORIZON, 1.0);
    return;
  }
  vec3 ground = BARE;
  if (all(greaterThanEqual(at, vec2(0.0))) && all(lessThan(at, vec2(1.0)))) {
    int level = clamp(int(ceil(log2(max(1.0, lens.y * down)))), 0, deepest);
    uvec2 found = texelFetch(table, ivec2((1 << level) + int(at.x * float(1 << level)), int(at.y * float(1 << level))), 0).rg;
    if (found.r > 0u) {
      float size = float(1u << found.g);
      ground = textureGrad(tiles, vec3(fract(at * size), float(found.r - 1u)), across * size, along * size).rgb;
    }
  }
  color = vec4(ground * 0.86 * (1.0 - haze) + HORIZON * haze, 1.0);
}`

const canvas = new OffscreenCanvas(1, 1)
/** @type {WebGL2RenderingContext | null | undefined} */
let gl
let uniforms
/** Sem placa de verdade quem desenha é o processador, e o fundo sai menor que a tela. */
let slow = false
/** Os quadros na placa: a camada de cada um e o último desenho que o usou. @type {Map<string, { layer: number, used: number }>} */
const placed = new Map()
let drawings = 0
let painted = ''
// A placa pode sumir (driver que reinicia): tudo é pedido de novo.
canvas.addEventListener('webglcontextlost', () => {
  gl = undefined
  placed.clear()
  painted = ''
})

function start() {
  const context = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true })
  if (context === null) return null
  const program = context.createProgram()
  for (const [type, source] of [[context.VERTEX_SHADER, VERTEX], [context.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = context.createShader(type)
    context.shaderSource(shader, source)
    context.compileShader(shader)
    context.attachShader(program, shader)
  }
  context.linkProgram(program)
  if (!context.getProgramParameter(program, context.LINK_STATUS)) {
    console.error(context.getProgramInfoLog(program))
    return null
  }
  context.useProgram(program)
  uniforms = Object.fromEntries(['tiles', 'table', 'camera', 'screen', 'place', 'lens', 'reach', 'deepest'].map((name) => [name, context.getUniformLocation(program, name)]))
  context.uniform1i(uniforms.table, 1)
  context.activeTexture(context.TEXTURE1)
  context.bindTexture(context.TEXTURE_2D, context.createTexture())
  for (const filter of [context.TEXTURE_MIN_FILTER, context.TEXTURE_MAG_FILTER]) context.texParameteri(context.TEXTURE_2D, filter, context.NEAREST)
  context.activeTexture(context.TEXTURE0)
  context.bindTexture(context.TEXTURE_2D_ARRAY, context.createTexture())
  context.texStorage3D(context.TEXTURE_2D_ARRAY, 9, context.RGBA8, TILE, TILE, LAYERS)
  context.texParameteri(context.TEXTURE_2D_ARRAY, context.TEXTURE_MIN_FILTER, context.LINEAR_MIPMAP_LINEAR)
  // Na beirada do quadro o vizinho é ele mesmo: a emenda não aparece.
  for (const side of [context.TEXTURE_WRAP_S, context.TEXTURE_WRAP_T]) context.texParameteri(context.TEXTURE_2D_ARRAY, side, context.CLAMP_TO_EDGE)
  // Longe, o chão é visto quase de lado: sem isto ele sairia borrado também na direção em que há detalhe.
  const sideways = context.getExtension('EXT_texture_filter_anisotropic')
  if (sideways !== null) context.texParameteri(context.TEXTURE_2D_ARRAY, sideways.TEXTURE_MAX_ANISOTROPY_EXT, 8)
  const about = context.getExtension('WEBGL_debug_renderer_info')
  slow = about !== null && /swiftshader|llvmpipe|basic render/i.test(context.getParameter(about.UNMASKED_RENDERER_WEBGL))
  return context
}

/** Os quadros do mapa que a câmera vê até a neblina, cada um no nível que a distância pede: nada fora da vista, e o longe em quadros maiores. */
function seen(m, [ox, oy, perX, perY], [halfX, halfY], drop, detail, maxZoom, reach) {
  const found = new Map()
  for (let row = 0; row < ROWS; row++) {
    const v = (1 - (2 * row + 1) / ROWS) * halfY
    for (let column = 0; column < COLUMNS; column++) {
      const u = ((2 * column + 1) / COLUMNS - 1) * halfX
      const dz = m[7] + m[6] * u + m[8] * v
      if (dz > -1e-4) continue
      const t = drop / dz
      if (t * Math.hypot(1, u, v) >= reach) continue
      const x = ox + t * (m[1] + m[0] * u + m[2] * v) * perX
      const y = oy + t * (m[4] + m[3] * u + m[5] * v) * perY
      if (!(x >= 0 && y >= 0 && x < 1 && y < 1)) continue
      const zoom = Math.min(maxZoom, Math.max(0, Math.ceil(Math.log2(detail * dz))))
      const [tx, ty] = [(x * (1 << zoom)) | 0, (y * (1 << zoom)) | 0]
      found.set((zoom << 12) | (tx << 6) | ty, [zoom, tx, ty])
    }
  }
  // Os de longe primeiro: são poucos, e servem de reserva para os de perto.
  return [...found.values()].sort(([a], [b]) => a - b)
}

/** Põe um quadro na placa, no lugar do que não aparece há mais tempo; false se todos estão em uso neste desenho. */
function place(key, image) {
  let layer = placed.size
  if (layer === LAYERS) {
    const [oldest, { layer: freed, used }] = [...placed].reduce((a, b) => (b[1].used < a[1].used ? b : a))
    if (used === drawings) return false
    placed.delete(oldest)
    layer = freed
  }
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, TILE, TILE, 1, gl.RGBA, gl.UNSIGNED_BYTE, image)
  placed.set(key, { layer, used: drawings })
  return true
}

/** Diz à placa, para cada lugar de cada nível, qual o quadro mais detalhado que ela tem dali. */
function index(maxZoom) {
  const [width, height] = [2 << maxZoom, 1 << maxZoom]
  const table = new Uint8Array(width * height * 2)
  for (let zoom = 0; zoom <= maxZoom; zoom++) {
    for (let y = 0; y < 1 << zoom; y++) {
      for (let x = 0; x < 1 << zoom; x++) {
        const spot = (y * width + (1 << zoom) + x) * 2
        const own = placed.get(`${zoom}/${x}/${y}`)
        const above = ((y >> 1) * width + (1 << (zoom - 1)) + (x >> 1)) * 2
        table[spot] = own !== undefined ? own.layer + 1 : zoom > 0 ? table[above] : 0
        table[spot + 1] = own !== undefined ? zoom : zoom > 0 ? table[above + 1] : 0
      }
    }
  }
  gl.activeTexture(gl.TEXTURE1)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8UI, width, height, 0, gl.RG_INTEGER, gl.UNSIGNED_BYTE, table)
  gl.activeTexture(gl.TEXTURE0)
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
}

/**
 * @param {{ x: number, y: number, z: number, m: readonly number[], fov: number }} camera
 * @param {number} floor altura do chão
 * @param {{ x: number, y: number, perX: number, perY: number, maxZoom: number }} city onde o mundo cai no mapa (plan.js)
 * @param {(zoom: number, x: number, y: number) => ImageBitmap | undefined} tile um quadro do mapa, se já chegou
 * @param {number} version muda quando chega um quadro novo
 * @param {number} width a largura da tela
 * @param {number} height
 */
export function paintGround(camera, floor, city, tile, version, width, height) {
  if (gl === undefined) gl = start()
  if (gl === null) return canvas
  if (slow) [width, height] = [width >> 2, height >> 2]
  const { x: cx, y: cy, z: cz, m, fov } = camera
  const key = [cx, cy, cz, floor, fov, version, width, height, ...m].join()
  if (key === painted) return canvas
  painted = key
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const half = Math.tan((fov * Math.PI) / 360)
  const wide = half * (width / height)
  // Uma câmera embaixo do chão conhecido (um porão) ainda vê algum chão.
  const drop = Math.min(floor, cz - 0.4) - cz
  const { maxZoom } = city
  // Onde a câmera está no mapa, e quanto anda nele cada metro, na conta em que ele inteiro mede 1.
  const at = [(city.x + cx * city.perX) / TILE, (city.y - cy * city.perY) / TILE, city.perX / TILE, -city.perY / TILE]
  // O nível em que um ponto do mapa tem mais ou menos um ponto da tela vem de quantos dela cabem num dele.
  const detail = LINES / (2 * half * city.perX * drop)
  const reach = reachOf(-drop)
  drawings++
  let changed = false
  for (const [zoom, x, y] of seen(m, at, [wide, half], drop, detail, maxZoom, reach)) {
    // Enquanto o quadro não chega vale o maior que já chegou para o lugar.
    for (let up = 0; up <= zoom; up++) {
      const name = `${zoom - up}/${x >> up}/${y >> up}`
      const old = placed.get(name)
      if (old !== undefined) old.used = drawings
      else {
        const image = tile(zoom - up, x >> up, y >> up)
        if (!image || !place(name, image)) continue
        changed = true
      }
      break
    }
  }
  if (changed) index(maxZoom)
  gl.viewport(0, 0, width, height)
  gl.uniformMatrix3fv(uniforms.camera, true, m)
  gl.uniform4f(uniforms.screen, width, height, wide, half)
  gl.uniform4f(uniforms.place, ...at)
  gl.uniform2f(uniforms.lens, drop, detail)
  gl.uniform1f(uniforms.reach, reach)
  gl.uniform1i(uniforms.deepest, maxZoom)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  return canvas
}
