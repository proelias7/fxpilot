// Os objetos dos scripts com a forma e as texturas do modelo que a resource traz (sim/src/props.ts), pela placa de vídeo.
// Ela desenha numa tela à parte, que scene.js põe por cima do que está mais longe.

/** Quantos bytes de modelos ficam na placa: passando disto, saem os que não aparecem há mais tempo. */
const BUDGET = 48 * 1024 * 1024
/** Sem nenhum objeto à vista por este tempo, em ms, a tela à parte encolhe e devolve a memória. */
const IDLE = 10_000
/** A distância do que está mais perto e mais longe que ela desenha, em metros. */
const [NEAREST, FARTHEST] = [0.08, 400]

const VERTEX = `#version 300 es
layout(location = 0) in vec3 point;
layout(location = 1) in vec2 uv;
layout(location = 2) in vec3 facing;
uniform mat3 turn;
uniform mat3 camera;
uniform vec3 place;
uniform vec4 lens;
out vec2 at;
out vec3 normal;
out vec3 ray;
void main() {
  // Direita, cima e frente da câmera.
  ray = turn * point + place;
  vec3 seen = ray * camera;
  gl_Position = vec4(seen.xy * lens.xy, seen.z * lens.z + lens.w, seen.z);
  normal = turn * facing;
  at = uv;
}`
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
in vec3 normal;
in vec3 ray;
uniform sampler2D image;
uniform float textured;
uniform float cut;
uniform float alpha;
out vec4 color;
void main() {
  vec4 base = textured > 0.0 ? texture(image, at) : vec4(0.66, 0.6, 0.52, 1.0);
  if (cut >= 0.0 && base.a < cut) discard;
  // Sem normal no arquivo vale a da própria face. As duas faces de cada triângulo aparecem.
  vec3 n = dot(normal, normal) > 0.01 ? normalize(normal) : normalize(cross(dFdx(ray), dFdy(ray)));
  if (dot(n, ray) > 0.0) n = -n;
  float light = 0.62 + 0.3 * max(0.0, dot(n, normalize(vec3(0.45, -0.35, 0.8)))) + 0.12 * n.z;
  float a = (cut >= 0.0 ? 1.0 : base.a) * alpha;
  color = vec4(min(base.rgb * light, 1.0) * a, a);
}`

/** @typedef {{ state: 'loading' | 'ready' | 'missing', parts: any[], textures: WebGLTexture[], bytes: number, used: number }} Shape */
/** @type {Map<number, Shape>} */
const shapes = new Map()
/** @type {WebGL2RenderingContext | null | undefined} */
let gl
let uniforms
let formats
let sheet
let busy = 0
let shrinking

/** Prepara a placa na primeira vez; null se o navegador não a tem. */
function start() {
  sheet = new OffscreenCanvas(1, 1)
  // A placa pode sumir (driver que reinicia): tudo é pedido de novo.
  sheet.addEventListener('webglcontextlost', () => {
    gl = undefined
    shapes.clear()
  })
  const context = sheet.getContext('webgl2', { antialias: true, alpha: true })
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
  uniforms = Object.fromEntries(['turn', 'camera', 'place', 'lens', 'textured', 'cut', 'alpha'].map((name) => [name, context.getUniformLocation(program, name)]))
  const s3tc = context.getExtension('WEBGL_compressed_texture_s3tc')
  const bptc = context.getExtension('EXT_texture_compression_bptc')
  formats = { dxt1: s3tc?.COMPRESSED_RGBA_S3TC_DXT1_EXT, dxt3: s3tc?.COMPRESSED_RGBA_S3TC_DXT3_EXT, dxt5: s3tc?.COMPRESSED_RGBA_S3TC_DXT5_EXT, bc7: bptc?.COMPRESSED_RGBA_BPTC_UNORM_EXT }
  context.enable(context.DEPTH_TEST)
  context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA)
  return context
}

/** A forma de um modelo, se já chegou; na primeira vez, pede. `arrived` avisa que há o que desenhar de novo. */
export function shapeOf(model, arrived) {
  if (gl === undefined) gl = start()
  if (gl === null || !model) return undefined
  let shape = shapes.get(model)
  if (shape === undefined) {
    shape = { state: 'loading', parts: [], textures: [], bytes: 0, used: performance.now() }
    shapes.set(model, shape)
    void fetchShape(model, shape).then(arrived)
  }
  shape.used = performance.now()
  return shape.state === 'ready' ? shape : undefined
}

async function fetchShape(model, shape) {
  busy++
  try {
    const response = await fetch(`prop/${model}`)
    const data = response.ok ? await response.arrayBuffer() : undefined
    // Enquanto chegava, a placa pode ter sumido.
    if (shapes.get(model) !== shape || !gl) return
    if (data === undefined) shape.state = 'missing'
    else {
      upload(shape, data)
      shape.state = 'ready'
      clean()
    }
  } catch (error) {
    console.debug(error)
    shape.state = 'missing'
  } finally {
    busy--
  }
}

function upload(shape, data) {
  const length = new DataView(data).getUint32(0, true)
  const { parts, textures } = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)))
  const start = 4 + ((length + 3) & ~3)
  const piece = ([from, size]) => new Uint8Array(data, start + from, size)
  shape.bytes = data.byteLength
  shape.textures = textures.map(({ format, width, height, data }) => {
    const bytes = piece(data)
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    if (format === 'bgra') {
      // O arquivo tem azul, verde e vermelho; a placa espera o contrário.
      const pixels = bytes.slice()
      for (let i = 0; i < pixels.length; i += 4) [pixels[i], pixels[i + 2]] = [pixels[i + 2], pixels[i]]
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      gl.generateMipmap(gl.TEXTURE_2D)
    } else if (formats[format] === undefined) {
      gl.deleteTexture(texture)
      return undefined
    } else {
      gl.compressedTexImage2D(gl.TEXTURE_2D, 0, formats[format], width, height, 0, bytes)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    }
    return texture
  })
  shape.parts = parts.map(({ points, indices, texture, blend }) => {
    const array = gl.createVertexArray()
    gl.bindVertexArray(array)
    const buffers = [gl.createBuffer(), gl.createBuffer()]
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[0])
    gl.bufferData(gl.ARRAY_BUFFER, piece(points), gl.STATIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[1])
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, piece(indices), gl.STATIC_DRAW)
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 12)
    gl.vertexAttribPointer(2, 3, gl.BYTE, true, 24, 20)
    for (const at of [0, 1, 2]) gl.enableVertexAttribArray(at)
    gl.bindVertexArray(null)
    return { array, buffers, count: indices[1] / 2, texture: shape.textures[texture], blend }
  })
}

/** Tira da placa os modelos que não aparecem há mais tempo, até o resto caber. */
function clean() {
  let total = [...shapes.values()].reduce((sum, { bytes }) => sum + bytes, 0)
  const now = performance.now()
  for (const [model, shape] of [...shapes].sort(([, a], [, b]) => a.used - b.used)) {
    if (total <= BUDGET) return
    // O que está na tela fica, mesmo que não caiba: tirá-lo seria pedi-lo de novo no quadro seguinte.
    if (shape.state !== 'ready' || now - shape.used < 1000) continue
    total -= shape.bytes
    for (const { array, buffers } of shape.parts) {
      gl.deleteVertexArray(array)
      for (const buffer of buffers) gl.deleteBuffer(buffer)
    }
    for (const texture of shape.textures) if (texture) gl.deleteTexture(texture)
    shapes.delete(model)
  }
}

/** Espera as formas pedidas, para uma captura. */
export async function shapesSettled() {
  while (busy > 0) await new Promise((done) => setTimeout(done, 10))
}

/**
 * Desenha objetos que já têm forma, os mais perto por cima, e devolve a tela à parte, transparente no resto.
 * @param {{ x: number, y: number, z: number, m: readonly number[], alpha: number, shape: Shape }[]} list
 * @param {{ x: number, y: number, z: number, m: readonly number[] }} camera
 * @param {number} zoom pixels da tela por metro a um metro da câmera
 */
export function drawProps(list, camera, zoom, width, height) {
  if (sheet.width !== width || sheet.height !== height) {
    sheet.width = width
    sheet.height = height
  }
  clearTimeout(shrinking)
  shrinking = setTimeout(() => (sheet.width = sheet.height = 1), IDLE)
  gl.viewport(0, 0, width, height)
  gl.depthMask(true)
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
  const c = camera.m
  // A placa guarda por colunas: direita, cima e frente.
  gl.uniformMatrix3fv(uniforms.camera, false, [c[0], c[3], c[6], c[2], c[5], c[8], c[1], c[4], c[7]])
  const deep = FARTHEST - NEAREST
  gl.uniform4f(uniforms.lens, (2 * zoom) / width, (2 * zoom) / height, (FARTHEST + NEAREST) / deep, (-2 * FARTHEST * NEAREST) / deep)
  // O que é sólido primeiro; o vidro por último, sem esconder o que está atrás dele.
  for (const glass of [false, true]) {
    if (glass) gl.enable(gl.BLEND)
    else gl.disable(gl.BLEND)
    gl.depthMask(!glass)
    for (const { x, y, z, m, alpha, shape } of list) {
      const parts = shape.parts.filter(({ blend }) => (blend === 'glass' || alpha < 1) === glass)
      if (parts.length === 0) continue
      gl.uniformMatrix3fv(uniforms.turn, true, m)
      gl.uniform3f(uniforms.place, x - camera.x, y - camera.y, z - camera.z)
      gl.uniform1f(uniforms.alpha, alpha)
      for (const { array, count, texture, blend } of parts) {
        gl.uniform1f(uniforms.textured, texture ? 1 : 0)
        gl.uniform1f(uniforms.cut, blend === 'glass' ? -1 : blend === 'cutout' ? 0.5 : 0)
        gl.bindTexture(gl.TEXTURE_2D, texture ?? null)
        gl.bindVertexArray(array)
        gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0)
      }
    }
  }
  return sheet
}
