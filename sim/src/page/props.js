// Os objetos dos scripts e as peças dos mapas com a forma e as texturas do modelo que a resource traz (sim/src/props.ts),
// pela placa de vídeo. Ela desenha numa tela à parte, que scene.js põe por cima do que está mais longe.
import { isDui } from './duis.js'
import { pictureOf } from './pictures.js'
import { planesOf } from './planes.js'
import { looked, onSort, stored, unseen } from './unseen.js'

/** Quantos bytes de modelos de objetos ficam na placa: passando disto, saem os que não aparecem há mais tempo. Os dos mapas têm o limite deles (built.js). */
const BUDGET = 48 * 1024 * 1024
/** Quantos bytes a mais ficam do que saiu de vista, e por quantos ms: quem se afasta de um mapa costuma voltar logo. Passado o tempo sai tudo, mesmo que caiba. */
const [SPARE, HOLD] = [96 * 1024 * 1024, 60_000]
/** Sem nenhum objeto à vista por este tempo, em ms, a tela à parte encolhe e devolve a memória. */
const IDLE = 10_000
/** A distância do que está mais perto e mais longe que ela desenha, em metros. */
const [NEAREST, FARTHEST] = [0.08, 400]
/** Onde a neblina começa e onde ela cobre tudo, em metros: o mesmo FARTHEST das peças em sim/src/geometry/map.ts. */
const HAZE = '30.0, 150.0'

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
/** Uma peça de roupa: cada ponto vai com até quatro ossos, uma matriz de 3 linhas por osso (figure.js). */
const CARRIED = 53
const WORN = `#version 300 es
layout(location = 0) in vec3 point;
layout(location = 1) in vec2 uv;
layout(location = 2) in vec3 facing;
layout(location = 3) in uvec4 carriers;
layout(location = 4) in vec4 weights;
uniform vec4 bones[${CARRIED * 3}];
uniform mat3 turn;
uniform mat3 camera;
uniform vec3 place;
uniform vec4 lens;
out vec2 at;
out vec3 normal;
out vec3 ray;
void main() {
  vec4 rows[3] = vec4[3](vec4(0.0), vec4(0.0), vec4(0.0));
  for (int i = 0; i < 4; i++) for (int row = 0; row < 3; row++) rows[row] += bones[int(carriers[i]) * 3 + row] * weights[i];
  vec4 whole = vec4(point, 1.0);
  ray = turn * vec3(dot(rows[0], whole), dot(rows[1], whole), dot(rows[2], whole)) + place;
  vec3 seen = ray * camera;
  gl_Position = vec4(seen.xy * lens.xy, seen.z * lens.z + lens.w, seen.z);
  normal = turn * vec3(dot(rows[0].xyz, facing), dot(rows[1].xyz, facing), dot(rows[2].xyz, facing));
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
uniform vec4 bare;
uniform vec3 tint;
uniform vec3 skin;
uniform float fair;
uniform float gloss;
out vec4 color;
void main() {
  // No lugar de uma página, preto.
  vec4 base = textured > 0.0 ? texture(image, at) : textured < 0.0 ? vec4(0.0, 0.0, 0.0, 1.0) : bare;
  // As imagens dos scripts chegam já multiplicadas pela transparência.
  if (textured > 1.0) base.rgb /= max(base.a, 0.004);
  if (cut >= 0.0 && base.a < cut) discard;
  // O tom da pele muda só o que tem cor de pele: numa bermuda, as pernas e não o pano.
  float red = base.r / max(base.r + base.g + base.b, 0.004);
  base.rgb *= mix(vec3(1.0), skin, smoothstep(fair, fair + 0.03, red) * (1.0 - smoothstep(0.54, 0.6, red)));
  // Uma grade sem a textura seria uma parede: um pixel sim, outro não, ela deixa ver atrás.
  if (textured == 0.0 && cut > 0.0 && mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 2.0) > 0.5) discard;
  // Sem normal no arquivo vale a da própria face. As duas faces de cada triângulo aparecem.
  vec3 n = dot(normal, normal) > 0.01 ? normalize(normal) : normalize(cross(dFdx(ray), dFdy(ray)));
  if (dot(n, ray) > 0.0) n = -n;
  float light = 0.62 + 0.3 * max(0.0, dot(n, normalize(vec3(0.45, -0.35, 0.8)))) + 0.12 * n.z;
  float a = cut >= 0.0 ? 1.0 : base.a;
  vec3 lit = min(base.rgb * tint * light, 1.0);
  if (gloss > 0.0) {
    // A lataria e os vidros espelham o céu, mais ainda de lado, e o sol.
    vec3 to = normalize(ray);
    vec3 back = reflect(to, n);
    float edge = (0.05 + 0.5 * pow(1.0 - abs(dot(n, to)), 4.0)) * smoothstep(-0.15, 0.5, back.z);
    float sun = 0.5 * pow(max(0.0, dot(back, normalize(vec3(0.45, -0.35, 0.8)))), 60.0);
    lit = min(mix(lit, vec3(0.8, 0.86, 0.9), edge) + sun, 1.0);
    a = max(a, min(1.0, edge + sun));
  }
  a *= alpha;
  // A neblina do chão (hazeAt, em ground.js), que fecha onde as peças de mapa acabam.
  float haze = smoothstep(${HAZE}, length(ray));
  color = vec4(mix(lit, vec3(200.0, 214.0, 224.0) / 255.0, haze) * a, a);
}`

/** Só a profundidade: `DEEP` a passa para a tela, e com `limit` pinta o que está mais perto que ele. */
const COVER = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`
const DEEP = `#version 300 es
precision highp float;
uniform highp sampler2D depth;
uniform float limit;
out vec4 color;
void main() {
  float far = texelFetch(depth, ivec2(gl_FragCoord.xy), 0).r;
  if (far >= limit) discard;
  gl_FragDepth = far;
  color = vec4(1.0);
}`

/** Quantos arquivos são pedidos de cada vez. */
const LANES = 4
/** Quanto de um quadro, em ms, vai para pôr na placa o que chegou: tudo de uma vez pararia a tela. */
const SLICE = 3
/** E quantos bytes, que a placa também leva tempo para receber. */
const PORTION = 4 * 1024 * 1024

/** O componente do tronco e dos braços (SLOTS, em sim/src/clothes.ts). */
const ARMS = 3
/** A cor de um objeto sem textura, e a de uma textura como ela é. */
const [CLAY, WHITE] = [[0.66, 0.6, 0.52, 1], [1, 1, 1]]

/** Quantas imagens dos scripts ficam na placa. */
const KEPT = 32

/** Uma textura na placa. As de um .ytd servem a vários modelos, e saem com o último deles. `asked` muda a cada pedido.
 * @typedef {{ key: string, texture?: WebGLTexture, bytes: number, users: number, asked?: symbol }} Paint */
/** `kept` diz que é de uma peça de mapa à vista, e não conta no limite dos objetos; `dressed`, que as texturas já foram pedidas.
 * @typedef {{ model: string, state: 'loading' | 'ready' | 'missing', dicts: number[], parts: any[], paints: Paint[], bytes: number, used: number, kept: boolean, dressed: boolean, planes?: Promise<void> }} Shape */
/** Uma textura que um script trocou (AddReplaceTexture): o .ytd ou o modelo dela, o nome, e a imagem que entrou no lugar.
 * @typedef {{ dict: number, name: string, image: string }} Swap */
/** @type {Map<string, Shape>} */
const shapes = new Map()
/** @type {Map<string, Paint>} */
const paints = new Map()
/** @type {WebGL2RenderingContext | null | undefined} */
let gl
let program
let uniforms
/** Quem desenha as roupas, e os triângulos soltos do boneco de quem as veste, que mudam a cada quadro. */
let dresser
let loose
/** O que a câmera vê, para os dois programas. */
let view
let formats
let anisotropy
/** Quem passa a profundidade das peças de mapa para a tela, e onde ela fica. */
let cover
/** @type {{ texture: WebGLTexture, frame: WebGLFramebuffer, width: number, height: number } | undefined} */
let deep
let sheet
/** As imagens dos scripts que estão na placa. @type {Map<string, { image: ImageBitmap, texture: WebGLTexture, used: number }>} */
const uploaded = new Map()
let busy = 0
let shrinking
let cleaning
/** Quem não aparece desde este instante não fica guardado. */
let stale = 0
let dropping
/** O mesmo que HOLD para a roupa que ninguém veste: quem passa por um menu inteiro não enche a memória. */
const WORN_FOR = 10_000

/** Prepara a placa na primeira vez; null se o navegador não a tem. */
function start() {
  sheet = new OffscreenCanvas(1, 1)
  // A placa pode sumir (driver que reinicia): tudo é pedido de novo.
  sheet.addEventListener('webglcontextlost', () => {
    gl = undefined
    deep = undefined
    shapes.clear()
    paints.clear()
    uploaded.clear()
  })
  const context = sheet.getContext('webgl2', { antialias: true, alpha: true })
  if (context === null) return null
  const linked = (vertex, fragment, names) => {
    const program = context.createProgram()
    for (const [type, source] of [[context.VERTEX_SHADER, vertex], [context.FRAGMENT_SHADER, fragment]]) {
      const shader = context.createShader(type)
      context.shaderSource(shader, source)
      context.compileShader(shader)
      context.attachShader(program, shader)
    }
    context.linkProgram(program)
    if (!context.getProgramParameter(program, context.LINK_STATUS)) throw new Error(context.getProgramInfoLog(program))
    return { program, uniforms: Object.fromEntries(names.map((name) => [name, context.getUniformLocation(program, name)])) }
  }
  try {
    const names = ['turn', 'camera', 'place', 'lens', 'textured', 'cut', 'alpha', 'bare', 'tint', 'skin', 'fair', 'gloss']
    ;({ program, uniforms } = linked(VERTEX, FRAGMENT, names))
    dresser = linked(WORN, FRAGMENT, [...names, 'bones'])
    loose = { array: context.createVertexArray(), buffer: context.createBuffer() }
    context.bindVertexArray(loose.array)
    context.bindBuffer(context.ARRAY_BUFFER, loose.buffer)
    context.vertexAttribPointer(0, 3, context.FLOAT, false, 0, 0)
    context.enableVertexAttribArray(0)
    context.bindVertexArray(null)
    cover = linked(COVER, DEEP, ['limit'])
  } catch (error) {
    console.error(error)
    return null
  }
  context.useProgram(program)
  // Só as peças de roupa trazem pele.
  context.uniform3fv(uniforms.skin, WHITE)
  const s3tc = context.getExtension('WEBGL_compressed_texture_s3tc')
  const bptc = context.getExtension('EXT_texture_compression_bptc')
  formats = { dxt1: s3tc?.COMPRESSED_RGBA_S3TC_DXT1_EXT, dxt3: s3tc?.COMPRESSED_RGBA_S3TC_DXT3_EXT, dxt5: s3tc?.COMPRESSED_RGBA_S3TC_DXT5_EXT, bc7: bptc?.COMPRESSED_RGBA_BPTC_UNORM_EXT }
  anisotropy = context.getExtension('EXT_texture_filter_anisotropic')
  context.enable(context.DEPTH_TEST)
  context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA)
  return context
}

/** A forma de um modelo, se já chegou; na primeira vez, pede. `arrived` avisa que há o que desenhar de novo. Com `plain`, sem as texturas. */
export function shapeOf(model, arrived, plain = false) {
  if (gl === undefined) gl = start()
  if (gl === null || !model) return undefined
  let shape = shapes.get(model)
  if (shape === undefined) {
    shape = { model, state: 'loading', dicts: [], parts: [], paints: [], bytes: 0, used: performance.now(), kept: false, dressed: false }
    shapes.set(model, shape)
    void fetchShape(model, shape, arrived, plain).then(arrived)
    stored()
  }
  shape.used = performance.now()
  if (shape.state !== 'ready') return undefined
  if (!plain && !shape.dressed) dress(shape, arrived)
  return shape
}

/** O que uma forma ocupa na placa, com a parte dela nas texturas, ou undefined enquanto não chegou. */
export function weightOf(model, plain = false) {
  const shape = shapes.get(model)
  return shape === undefined || shape.state === 'loading' ? undefined : shape.bytes + (plain ? [] : shape.paints).reduce((sum, { bytes, users }) => sum + bytes / users, 0)
}

/** Quais formas são de peças de mapa à vista; as que deixam de ser saem quando faltar lugar. */
export function keepShapes(models) {
  for (const [model, shape] of shapes) shape.kept = models.has(model)
  clean()
}

/** O que as resources trazem mudou: o que ninguém mais mostrar daqui em diante sai da memória, mesmo que caiba. */
export function dropUnseen(arrived) {
  const now = performance.now()
  // Com tudo parado, a tela não se desenha de novo: o que continua à vista precisa aparecer uma vez para ficar.
  arrived()
  clearTimeout(dropping)
  dropping = setTimeout(() => {
    stale = now
    clean()
    arrived()
  }, 1000)
}

const isWorn = (model) => typeof model === 'string' && model.startsWith('wear/')

/** Se um modelo já não aparece há tempo que chegue para sair. As peças de mapa em volta de quem olha ficam, mesmo atrás da câmera. */
const isLeft = (model, { used, kept }) => !(kept && looked()) && unseen(used, isWorn(model) ? WORN_FOR : HOLD)

onSort(() => {
  if (gl) {
    clean()
    for (const [key, { texture, used }] of uploaded) {
      if (!unseen(used, HOLD)) continue
      gl.deleteTexture(texture)
      uploaded.delete(key)
    }
  }
  return uploaded.size > 0 || [...shapes.values()].some(({ state }) => state !== 'missing')
})

/** Tira da placa as texturas de tudo; quem ainda as quer pede de novo. */
export function undress() {
  for (const shape of shapes.values()) shape.dressed = false
  for (const paint of paints.values()) {
    if (paint.texture) gl.deleteTexture(paint.texture)
    paint.texture = paint.asked = undefined
  }
}

let lanes = 0
/** Quem espera a vez: as texturas só depois das formas. @type {[(() => void)[], (() => void)[]]} */
const waiting = [[], []]

/** Um arquivo do emulador, poucos de cada vez e na ordem em que foram pedidos. `late` espera por todos os outros, e desiste se na vez dele `late` disser que não. */
export async function load(path, late) {
  busy++
  if (lanes >= LANES) await new Promise((done) => waiting[late ? 1 : 0].push(done))
  else lanes++
  try {
    if (late?.() === false) return undefined
    const response = await fetch(path)
    if (!response.ok) return undefined
    const packed = response.headers.has('X-Packed')
    return await (packed ? new Response(response.body.pipeThrough(new DecompressionStream('deflate-raw'))) : response).arrayBuffer()
  } finally {
    busy--
    // A vez passa direto para o próximo.
    const next = waiting[0].shift() ?? waiting[1].shift()
    if (next) next()
    else lanes--
  }
}

/** Faz `run` daqui a `ms`; até lá, uma captura espera. */
export function later(run, ms) {
  busy++
  setTimeout(() => {
    busy--
    run()
  }, ms)
}

/** O que chegou e ainda não foi para a placa. @type {{ run: () => void, bytes: number }[]} */
const poured = []

/** Põe na placa o que chegou, um pouco em cada quadro. */
function pour(bytes, put) {
  busy++
  return new Promise((done, failed) => {
    const run = () => {
      busy--
      try {
        put()
        done()
      } catch (error) {
        failed(error)
      }
    }
    if (poured.push({ run, bytes }) === 1) nextSlice()
  })
}

function nextSlice() {
  // Com a janela minimizada não há quadros.
  const timer = setTimeout(() => run(), 50)
  const frame = requestAnimationFrame(() => run())
  const run = () => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    const end = performance.now() + SLICE
    let left = PORTION
    while (poured.length > 0 && left > 0 && performance.now() < end) {
      left -= poured[0].bytes
      // Sai da fila só depois: quem entra enquanto ela não está vazia não pede outra vez.
      poured[0].run()
      poured.shift()
    }
    if (poured.length > 0) nextSlice()
  }
}

/** O cabeçalho de uma forma (readShape) e como ler cada pedaço dela. */
function opened(data) {
  const length = new DataView(data).getUint32(0, true)
  const start = 4 + ((length + 3) & ~3)
  return { head: JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length))), piece: ([from, size]) => new Uint8Array(data, start + from, size) }
}

/** Onde as páginas caem nas partes que os scripts cobriram com elas: os pontos já não estão aqui, e a forma é lida de novo. */
async function findPlanes(shape, arrived) {
  const data = await load(`prop/${shape.model}`)
  if (data === undefined) return
  const { head, piece } = opened(data)
  shape.parts.forEach((part, i) => {
    const { points, indices } = head.parts[i]
    // Um modelo inteiro coberto por uma página não é uma tela.
    const { buffer, byteOffset, length } = piece(points)
    part.planes = indices[1] > 12_000 ? [] : planesOf(new DataView(buffer, byteOffset, length), new Uint16Array(piece(indices).slice().buffer))
  })
  arrived()
}

/** A imagem que um script pôs no lugar da textura de uma parte. */
const swapOf = (swaps, shape, { name }) => swaps.find((swap) => swap.name === name && shape.dicts.includes(swap.dict))?.image

/** Uma imagem de script na placa, ou undefined enquanto ela não chega. */
function uploadedOf(id, arrived) {
  const image = pictureOf(id, arrived)
  if (image === undefined) return undefined
  const key = id.slice(0, id.lastIndexOf('.'))
  let kept = uploaded.get(key)
  if (kept?.image !== image) {
    if (kept !== undefined) gl.deleteTexture(kept.texture)
    else if (uploaded.size >= KEPT) {
      const [oldest, { texture }] = uploaded.entries().next().value
      gl.deleteTexture(texture)
      uploaded.delete(oldest)
    }
    kept = { image, texture: gl.createTexture(), used: 0 }
    stored()
    gl.bindTexture(gl.TEXTURE_2D, kept.texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.generateMipmap(gl.TEXTURE_2D)
  } else uploaded.delete(key)
  // A última usada fica no fim da fila.
  kept.used = performance.now()
  uploaded.set(key, kept)
  return kept.texture
}

/**
 * As páginas que cobrem partes de um objeto, e os planos do modelo em que elas estão, se já se sabe.
 * @param {Shape} shape
 * @param {Swap[]} swaps
 */
export function pagesOn(shape, swaps, arrived) {
  const covered = swaps.length === 0 ? [] : shape.parts.map((part) => ({ part, image: swapOf(swaps, shape, part) })).filter(({ image }) => isDui(image))
  if (covered.length > 0) shape.planes ??= findPlanes(shape, arrived).catch((error) => console.debug(error))
  return covered.map(({ part, image }) => ({ image, planes: part.planes ?? [] }))
}

/** Pede as texturas de uma forma, que chegam depois dela. */
function dress(shape, arrived) {
  shape.dressed = true
  for (const paint of shape.paints) if (paint.asked === undefined) void fetchPaint(paint, arrived).catch((error) => console.debug(error))
}

async function fetchShape(model, shape, arrived, plain) {
  // Enquanto chega, a placa pode sumir.
  const wanted = () => shapes.get(model) === shape && gl
  try {
    const data = await load(model.startsWith('wear/') ? model.split('/').map(encodeURIComponent).join('/') : `prop/${model}`)
    if (data === undefined) shape.state = 'missing'
    else await pour(data.byteLength, () => wanted() && upload(shape, data))
    if (!wanted() || data === undefined) return
    shape.state = 'ready'
    if (!plain) dress(shape, arrived)
    clean()
  } catch (error) {
    console.debug(error)
    shape.state = 'missing'
  }
}

async function fetchPaint(paint, arrived) {
  const asked = (paint.asked = Symbol())
  const wanted = () => gl && paint.asked === asked && paints.get(paint.key) === paint
  const data = await load(`paint/${encodeURIComponent(paint.key)}`, wanted)
  if (data === undefined) return
  await pour(data.byteLength, () => {
    if (!wanted()) return
    const { head, piece } = opened(data)
    paint.texture = painted(head, piece(head.data))
    paint.bytes = head.data[1]
  })
  arrived()
}

/** Põe uma textura na placa; undefined se ela não conhece o formato. */
function painted({ format, width, height, levels }, bytes) {
  if (format !== 'rgba' && formats[format] === undefined) return undefined
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  if (format === 'rgba') {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
    gl.generateMipmap(gl.TEXTURE_2D)
  } else {
    let from = 0
    for (let level = 0; level < levels; level++) {
      const [w, h] = [Math.max(1, width >> level), Math.max(1, height >> level)]
      const size = Math.ceil(w / 4) * Math.ceil(h / 4) * (format === 'dxt1' ? 8 : 16)
      gl.compressedTexImage2D(gl.TEXTURE_2D, level, formats[format], w, h, 0, bytes.subarray(from, from + size))
      from += size
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels - 1)
    if (levels === 1) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  }
  // O chão e as paredes se veem quase de lado.
  if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 4)
  return texture
}

function upload(shape, data) {
  const { head: { dicts, parts, ...worn }, piece } = opened(data)
  shape.dicts = dicts
  // De uma peça de roupa: o componente, o corpo para que foi feita, as mangas e a sola.
  Object.assign(shape, worn)
  const used = new Map()
  for (const { paint: key, weight = 0 } of parts) {
    if (key === undefined || used.has(key)) continue
    let paint = paints.get(key)
    if (paint === undefined) paints.set(key, (paint = { key, bytes: weight, users: 0 }))
    paint.users++
    used.set(key, paint)
  }
  shape.paints = [...used.values()]
  shape.faces = parts.reduce((sum, { indices, places }) => sum + (indices[1] / 6) * (places?.length ?? 1), 0)
  shape.bytes = parts.reduce((sum, { points, indices, bones }) => sum + points[1] + indices[1] + (bones?.[1] ?? 0), 0)
  shape.parts = parts.map(({ name, points, indices, bones, paint, ...look }) => {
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
    if (bones !== undefined) {
      buffers.push(gl.createBuffer())
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[2])
      gl.bufferData(gl.ARRAY_BUFFER, piece(bones), gl.STATIC_DRAW)
      gl.vertexAttribIPointer(3, 4, gl.UNSIGNED_BYTE, 8, 0)
      gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, 8, 4)
      for (const at of [3, 4]) gl.enableVertexAttribArray(at)
    }
    gl.bindVertexArray(null)
    return { name, array, buffers, count: indices[1] / 2, paint: used.get(paint), ...look }
  })
}

/** Tira da placa os modelos que não aparecem há mais tempo, até o resto caber. */
function clean() {
  clearTimeout(cleaning)
  if (!gl) return
  const now = performance.now()
  // O que está na tela fica, mesmo que não caiba: tirá-lo seria pedi-lo de novo no quadro seguinte.
  const ready = [...shapes].filter(([, { state }]) => state === 'ready').sort(([, a], [, b]) => a.used - b.used)
  let total = ready.reduce((sum, [model, { kept }]) => sum + (kept ? 0 : weightOf(model)), 0)
  for (const [model, shape] of ready) {
    const left = (!shape.kept && shape.used < stale) || isLeft(model, shape)
    if (shape.kept && !left) continue
    if (!left && total <= BUDGET) continue
    if (!left && now - shape.used < (total > BUDGET + SPARE ? 1000 : HOLD)) continue
    if (!shape.kept) total -= weightOf(model)
    for (const { array, buffers } of shape.parts) {
      gl.deleteVertexArray(array)
      for (const buffer of buffers) gl.deleteBuffer(buffer)
    }
    for (const paint of shape.paints) {
      if (--paint.users > 0) continue
      if (paint.texture) gl.deleteTexture(paint.texture)
      paints.delete(paint.key)
    }
    shapes.delete(model)
  }
  // O resto ainda pode voltar a aparecer.
  if (total > BUDGET) cleaning = setTimeout(clean, 1500)
}

/** Os modelos na memória, para os testes. */
export const holding = () => [...shapes].filter(([, { state }]) => state === 'ready').map(([model]) => model)

/** Espera as formas pedidas, para uma captura. */
export async function shapesSettled() {
  while (busy > 0) await new Promise((done) => setTimeout(done, 10))
}

/** Prepara a tela à parte para o que a câmera vê. */
function aim(camera, zoom, width, height) {
  if (sheet.width !== width || sheet.height !== height) {
    sheet.width = width
    sheet.height = height
  }
  clearTimeout(shrinking)
  shrinking = setTimeout(() => {
    sheet.width = sheet.height = 1
    forgetDepth()
  }, IDLE)
  gl.viewport(0, 0, width, height)
  gl.depthMask(true)
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
  const c = camera.m
  // A placa guarda por colunas: direita, cima e frente.
  const span = FARTHEST - NEAREST
  view = { camera: [c[0], c[3], c[6], c[2], c[5], c[8], c[1], c[4], c[7]], lens: [(2 * zoom) / width, (2 * zoom) / height, (FARTHEST + NEAREST) / span, (-2 * FARTHEST * NEAREST) / span] }
  look(uniforms)
}

/** Diz ao programa em uso o que a câmera vê. */
function look({ camera, lens }) {
  gl.uniformMatrix3fv(camera, false, view.camera)
  gl.uniform4fv(lens, view.lens)
}

function forgetDepth() {
  if (deep === undefined) return
  gl.deleteTexture(deep.texture)
  gl.deleteFramebuffer(deep.frame)
  deep = undefined
}

/** Onde fica no mundo uma peça que está em `place` (a rotação, por linhas, e o lugar) dentro de um objeto. */
function within({ x, y, z, m }, place) {
  const [px, py, pz] = place.slice(9)
  const at = (row) => m[row] * px + m[row + 1] * py + m[row + 2] * pz
  const turn = [0, 3, 6].flatMap((row) => [0, 1, 2].map((column) => m[row] * place[column] + m[row + 1] * place[column + 3] + m[row + 2] * place[column + 6]))
  return { x: x + at(0), y: y + at(3), z: z + at(6), m: turn }
}

/** Desenha as partes sólidas ou as de vidro. Peças seguidas do mesmo modelo aproveitam o que já está na placa. */
function drawParts(list, camera, swaps, arrived, glass) {
  let bound
  for (let i = 0; i < list.length; ) {
    const { shape, alpha, plain, coats } = list[i]
    let end = i + 1
    while (end < list.length && list[end].shape === shape && list[end].alpha === alpha && list[end].coats === coats) end++
    for (const part of shape.parts) {
      const { array, count, blend, bare = CLAY, tint = WHITE, coat, gloss = false, places } = part
      if ((blend === 'glass' || alpha < 1) !== glass) continue
      const swap = swaps.length === 0 ? undefined : swapOf(swaps, shape, part)
      const placed = swap === undefined || isDui(swap) ? undefined : uploadedOf(swap, arrived)
      const texture = isDui(swap) || plain ? undefined : (placed ?? part.paint?.texture)
      if (texture === undefined && bare[3] === 0 && !isDui(swap)) continue
      const color = coats?.[coat - 1]
      gl.uniform4fv(uniforms.bare, bare)
      gl.uniform3fv(uniforms.tint, color?.map((value) => value / 255) ?? tint)
      gl.uniform1f(uniforms.gloss, gloss ? 1 : 0)
      gl.uniform1f(uniforms.alpha, alpha)
      gl.uniform1f(uniforms.textured, isDui(swap) ? -1 : placed ? 2 : texture ? 1 : 0)
      gl.uniform1f(uniforms.cut, blend === 'glass' ? -1 : blend === 'cutout' ? 0.5 : 0)
      // uploadedOf também mexe no que está preso.
      if (placed !== undefined || bound !== texture) gl.bindTexture(gl.TEXTURE_2D, texture ?? null)
      bound = placed === undefined ? texture : undefined
      gl.bindVertexArray(array)
      for (let k = i; k < end; k++) {
        for (const { x, y, z, m } of places?.map((place) => within(list[k], place)) ?? [list[k]]) {
          gl.uniformMatrix3fv(uniforms.turn, true, m)
          gl.uniform3f(uniforms.place, x - camera.x, y - camera.y, z - camera.z)
          gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0)
        }
      }
    }
    i = end
  }
}

/** Os peds com peças de verdade: o que sobra do boneco e o que ele segura, em triângulos soltos, e as peças, que os ossos levam. */
function drawWorn(list, camera, glass) {
  const plain = ({ textured, cut, tint, gloss, alpha }, opacity) => {
    gl.uniform1f(textured, 0)
    gl.uniform1f(cut, 0)
    gl.uniform3fv(tint, WHITE)
    gl.uniform1f(gloss, 0)
    gl.uniform1f(alpha, opacity)
  }
  const stand = ({ turn, place }, { x, y, z, m }) => {
    gl.uniformMatrix3fv(turn, true, m)
    gl.uniform3f(place, x - camera.x, y - camera.y, z - camera.z)
  }
  for (const ped of list) {
    if (ped.alpha < 1 !== glass) continue
    plain(uniforms, ped.alpha)
    stand(uniforms, ped)
    gl.bindVertexArray(loose.array)
    gl.bindBuffer(gl.ARRAY_BUFFER, loose.buffer)
    // Sem a normal no arquivo, vale a da face: o boneco segue de poucas faces lisas.
    gl.vertexAttrib3f(2, 0, 0, 0)
    for (const { color, points } of ped.figure.solids) {
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STREAM_DRAW)
      gl.uniform4f(uniforms.bare, ...color, 1)
      gl.drawArrays(gl.TRIANGLES, 0, points.length / 3)
    }
  }
  gl.useProgram(dresser.program)
  look(dresser.uniforms)
  const dressed = (ped) => {
    plain(dresser.uniforms, ped.alpha)
    stand(dresser.uniforms, ped)
    gl.uniform4fv(dresser.uniforms.bones, ped.figure.bones)
    for (const { array, count, blend, paint, skin, slot, color } of ped.pieces.flatMap(({ parts, skin = WHITE, slot, color }) => (color ? parts.filter(({ blend }) => blend !== 'glass').map((part) => ({ ...part, blend: 'solid' })) : parts).map((part) => ({ ...part, skin, slot, color })))) {
      // O cabelo é de tiras com fios finos: o miolo deles vai com o que é sólido, e as beiras, com o que é de vidro.
      const strands = blend === 'cutout' && ped.alpha === 1
      if (!strands && (blend === 'glass' || ped.alpha < 1) !== glass) continue
      gl.uniform4fv(dresser.uniforms.bare, color ? [...color, 1] : CLAY)
      gl.uniform3fv(dresser.uniforms.skin, color ? WHITE : skin)
      // O tronco e os braços são quase só pele; nas outras peças, um pano bege fica de fora.
      gl.uniform1f(dresser.uniforms.fair, slot === ARMS ? 0.34 : 0.365)
      gl.uniform1f(dresser.uniforms.textured, paint?.texture && !color ? 1 : 0)
      gl.uniform1f(dresser.uniforms.cut, blend === 'glass' || (strands && glass) ? -1 : strands ? 0.75 : blend === 'cutout' ? 0.5 : 0)
      gl.bindTexture(gl.TEXTURE_2D, paint?.texture ?? null)
      gl.bindVertexArray(array)
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0)
    }
  }
  for (const ped of list) {
    if (glass && ped.alpha < 1) {
      // De quem está transparente só se vê o que está na frente: sem isto, apareceria a boca por dentro da cabeça.
      gl.colorMask(false, false, false, false)
      gl.depthMask(true)
      dressed(ped)
      gl.colorMask(true, true, true, true)
      gl.depthMask(false)
      gl.depthFunc(gl.LEQUAL)
    }
    dressed(ped)
    gl.depthFunc(gl.LESS)
  }
  gl.useProgram(program)
}

/** O que é sólido primeiro; o vidro por último, sem esconder o que está atrás dele. */
function drawAll(list, camera, swaps, arrived) {
  const peds = list.filter(({ figure }) => figure)
  const props = peds.length === 0 ? list : list.filter(({ figure }) => !figure)
  for (const glass of [false, true]) {
    if (glass) gl.enable(gl.BLEND)
    else gl.disable(gl.BLEND)
    gl.depthMask(!glass)
    drawParts(props, camera, swaps, arrived, glass)
    if (peds.length > 0) drawWorn(peds, camera, glass)
  }
}

/** Passa a profundidade das peças de mapa para a tela à parte; com `limit`, pinta também o que está mais perto que ele. */
function spread(limit) {
  gl.useProgram(cover.program)
  gl.uniform1f(cover.uniforms.limit, limit ?? 1)
  gl.bindTexture(gl.TEXTURE_2D, deep.texture)
  gl.bindVertexArray(null)
  gl.disable(gl.BLEND)
  gl.depthMask(limit === undefined)
  if (limit === undefined) gl.colorMask(false, false, false, false)
  gl.depthFunc(gl.ALWAYS)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  gl.depthFunc(gl.LESS)
  gl.colorMask(true, true, true, true)
  gl.useProgram(program)
}

/**
 * Desenha objetos que já têm forma, os mais perto por cima, e devolve a tela à parte, transparente no resto.
 * @param {{ x: number, y: number, z: number, m: readonly number[], alpha: number, shape: Shape, coats?: number[][] }[]} list `coats` são as cores de um veículo
 * @param {{ x: number, y: number, z: number, m: readonly number[] }} camera
 * @param {number} zoom pixels da tela por metro a um metro da câmera
 * @param {Swap[]} swaps
 * @param {boolean} behind se as peças de mapa da última `depthOf` podem estar na frente
 */
export function drawProps(list, camera, zoom, width, height, swaps, arrived, behind) {
  aim(camera, zoom, width, height)
  if (behind) spread()
  drawAll(list, camera, swaps, arrived)
  return sheet
}

/** Desenha as peças de mapa: `list` como a de drawProps, das mais perto às mais longe. */
export function drawPieces(list, camera, zoom, width, height, swaps, arrived) {
  aim(camera, zoom, width, height)
  drawAll(list, camera, swaps, arrived)
  return sheet
}

/** Guarda a que distância está o que há de sólido nas peças de `list`, para `drawProps` e `frontOf`. */
export function depthOf(list, camera, zoom, width, height, swaps, arrived) {
  aim(camera, zoom, width, height)
  if (deep?.width !== width || deep.height !== height) {
    forgetDepth()
    deep = { texture: gl.createTexture(), frame: gl.createFramebuffer(), width, height }
    gl.bindTexture(gl.TEXTURE_2D, deep.texture)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height)
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, deep.frame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, deep.texture, 0)
    gl.drawBuffers([gl.NONE])
  } else gl.bindFramebuffer(gl.FRAMEBUFFER, deep.frame)
  gl.disable(gl.BLEND)
  gl.depthMask(true)
  gl.clear(gl.DEPTH_BUFFER_BIT)
  // A textura não pode estar presa enquanto é desenhada.
  gl.bindTexture(gl.TEXTURE_2D, null)
  drawParts(list, camera, swaps, arrived, false)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
}

/** Pinta de branco, na tela à parte, onde há peças de mapa a menos de `far` metros à frente da câmera; `area` é o pedaço da tela que importa. */
export function frontOf(far, [left, top, width, height]) {
  gl.enable(gl.SCISSOR_TEST)
  gl.scissor(left, deep.height - top - height, width, height)
  gl.clear(gl.COLOR_BUFFER_BIT)
  const span = FARTHEST - NEAREST
  spread(((FARTHEST + NEAREST) / span - (2 * FARTHEST * NEAREST) / span / Math.max(NEAREST, far) + 1) / 2)
  gl.disable(gl.SCISSOR_TEST)
  return sheet
}

/**
 * Depois de `drawProps`: só o que se vê das partes cobertas por páginas, que é o furo por onde elas aparecem. undefined se
 * nenhuma está coberta.
 */
export function drawHoles(list, camera, swaps) {
  const covered = list.flatMap((prop) => prop.figure ? [] : prop.shape.parts.filter((part) => isDui(swapOf(swaps, prop.shape, part))).map((part) => ({ ...prop, part })))
  if (covered.length === 0) return undefined
  // A profundidade fica: o que está na frente delas continua na frente.
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.disable(gl.BLEND)
  gl.depthMask(false)
  gl.depthFunc(gl.LEQUAL)
  gl.uniform1f(uniforms.alpha, 1)
  gl.uniform1f(uniforms.textured, -1)
  gl.uniform1f(uniforms.cut, -1)
  gl.uniform1f(uniforms.gloss, 0)
  for (const { x, y, z, m, part } of covered) {
    gl.uniformMatrix3fv(uniforms.turn, true, m)
    gl.uniform3f(uniforms.place, x - camera.x, y - camera.y, z - camera.z)
    gl.bindVertexArray(part.array)
    gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_SHORT, 0)
  }
  gl.depthFunc(gl.LESS)
  return sheet
}
