import { joaat } from './meta.ts'
import { apply, compose, fromQuaternion, IDENTITY, type Rsc, type Transform, type Vec3 } from './rsc.ts'

/** Acima disto, um modelo com versões mais simples vai numa delas. */
const MANY = 60_000
/** Uma versão com menos faces que esta parte da anterior não serve no lugar dela. */
const FEWEST = 0.05
/** O lado maior que uma textura leva para a tela, em pontos: as maiores vão por uma versão menor, que o arquivo já traz. */
const LARGEST = 512

/** Um pedaço de um modelo com a mesma aparência. */
export interface Part {
  /** Posição (3 floats), textura (2 floats) e normal (3 bytes com sinal e um de folga) por ponto: 24 bytes. */
  readonly points: Uint8Array
  readonly indices: Uint8Array
  /** Nome da textura de cor. */
  readonly texture: string | undefined
  /** Como a transparência da textura vale: nada, um furo onde ela falta, ou um vidro. */
  readonly blend: 'opaque' | 'cutout' | 'glass'
  /** Num veículo, o que a cor da textura multiplica: uma cor fixa, ou a que o veículo tem no lugar de número `coat`. */
  readonly tint?: Vec3 | undefined
  readonly coat?: number | undefined
  /** A cor de uma parte de veículo sem textura, com a transparência: as do jogo base não estão nas resources. */
  readonly bare?: readonly [number, number, number, number] | undefined
  /** Se ela brilha como lataria ou vidro. */
  readonly gloss?: boolean | undefined
  /** Numa peça de roupa, por ponto, os 4 ossos que o levam, pelo número que `Skin` dá a eles, e quanto cada um leva: 8 bytes. */
  readonly bones?: Uint8Array | undefined
  /** Uma peça que se repete, como uma roda: a rotação, por linhas, e o lugar de cada uma. */
  readonly places?: readonly (readonly number[])[] | undefined
}

/** De um osso do esqueleto do arquivo para o que leva os pontos dele na tela. */
export type Skin = (bone: number) => number

/** Uma textura no formato em que a placa de vídeo já a lê. */
export interface Texture {
  readonly name: string
  readonly format: 'dxt1' | 'dxt3' | 'dxt5' | 'bc7' | 'bgra'
  readonly width: number
  readonly height: number
  /** Quantas versões vão em `data`, uma depois da outra, cada uma com metade do lado da anterior. */
  readonly levels: number
  readonly data: Uint8Array
}

/** Onde está o modelo num arquivo: o único de um .ydr ou de um .yft, ou o de nome `name` num .ydd; 0 é o primeiro dele. */
export function drawableIn(rsc: Rsc, extension: 'ydr' | 'ydd' | 'yft', name: number): number | undefined {
  if (extension === 'ydr') return 0
  if (extension === 'yft') return rsc.pointer(0x30)
  const [hashes, list] = [rsc.pointer(0x20), rsc.pointer(0x30)]
  if (hashes === undefined || list === undefined) return undefined
  for (let i = 0; i < rsc.u16(0x28); i++) if (name === 0 || rsc.u32(hashes + i * 4) === name) return rsc.pointer(list + i * 8)
  return undefined
}

/** Os cantos da caixa do modelo em `at`. */
export const cornersOf = (rsc: Rsc, at: number): [min: Vec3, max: Vec3] => [rsc.vec3(at + 0x30), rsc.vec3(at + 0x40)]

/** As partes do modelo em `at`, na versão mais detalhada que não pesa demais. */
export function partsOf(rsc: Rsc, at: number, shaders = shadersOf(rsc, at), skin?: Skin): Part[] {
  let best: Part[] = []
  // Alta, média, baixa e muito baixa.
  for (const level of [0x50, 0x58, 0x60, 0x68]) {
    const parts = levelOf(rsc, at, rsc.pointer(at + level), shaders, skin)
    if (parts.length === 0) continue
    const [size, before] = [parts, best].map((some) => some.reduce((sum, { indices }) => sum + indices.length / 6, 0)) as [number, number]
    // Muitos mods só fazem a versão alta, e nas outras põem um vulto de poucas faces.
    if (size < before * FEWEST) break
    best = parts
    if (size <= MANY) break
  }
  return best
}

/** `fins` é a camada dos fios da beirada do cabelo, que o jogo só mostra de lado para a câmera. */
type Shader = Pick<Part, 'texture' | 'blend' | 'tint' | 'coat' | 'bare' | 'gloss'> & { readonly fins?: boolean }

export function shadersOf(rsc: Rsc, at: number): Shader[] {
  const group = rsc.pointer(at + 0x10)
  const list = group === undefined ? undefined : rsc.pointer(group + 0x10)
  if (list === undefined) return []
  return Array.from({ length: rsc.u16(group! + 0x18) }, (_, i) => {
    const shader = rsc.pointer(list + i * 8)
    const parameters = shader === undefined ? undefined : rsc.pointer(shader)
    if (parameters === undefined) return { texture: undefined, blend: 'opaque' }
    const bucket = rsc.u8(shader! + 0x11)
    const count = rsc.u8(shader! + 0x10)
    const texture = diffuseOf(rsc, parameters, count)
    const order = rsc.u32(shader! + 8) === SPIKED ? valueOf(rsc, parameters, count, ORDER) : undefined
    if (order !== undefined && rsc.f32(order) > 0) return { texture, blend: 'cutout', fins: true }
    return { texture, blend: bucket === 1 || bucket === 2 ? 'glass' : bucket === 3 ? 'cutout' : 'opaque', ...paintOf(rsc, parameters, count, rsc.u32(shader! + 8), texture) }
  })
}

const [MATERIAL, ORDER, SPIKED] = [joaat('matDiffuseColor'), joaat('orderNumber'), joaat('ped_hair_spiked')]
/** Os shaders de veículo cuja cor sem textura se sabe, e se eles brilham. */
const BARE = new Map<number, readonly [bare: NonNullable<Part['bare']>, gloss: boolean]>()
const bare = (names: string, color: NonNullable<Part['bare']>, gloss = false) => {
  for (const name of names.split(' ')) BARE.set(joaat(`vehicle_${name}`), [color, gloss])
}
// A pintura é branca, e quem lhe dá a cor é o veículo.
bare('paint1 paint1_enveff paint2 paint2_enveff paint3 paint3_enveff paint3_lvr paint4 paint4_emissive paint4_enveff paint5_enveff paint6 paint6_enveff paint7 paint7_enveff paint8 paint9', [1, 1, 1, 1], true)
bare('shuts', [0.7, 0.7, 0.7, 1])
bare('vehglass vehglass_inner', [0.05, 0.07, 0.08, 0.6], true)
bare('tire tire_emissive track track2 track_emissive track_ammo track_siren', [0.06, 0.06, 0.065, 1])
bare('lightsemissive', [0.75, 0.72, 0.7, 0.5], true)
bare('licenseplate', [0.82, 0.82, 0.8, 1])
// Um adesivo sem a textura seria um remendo na lataria.
bare('badges decal decal2 dash_emissive blurredrotor blurredrotor_emissive', [0, 0, 0, 0])
/** O resto: plástico, borracha e metal, quase sempre escuros. */
const PLASTIC = [0.13, 0.13, 0.14, 1] as const

/** Como um shader de veículo, que se conhece por este parâmetro, pinta uma parte; nada para os outros. */
function paintOf(rsc: Rsc, at: number, count: number, name: number, texture = ''): Pick<Part, 'tint' | 'coat' | 'bare' | 'gloss'> {
  const value = valueOf(rsc, at, count, MATERIAL)
  if (value === undefined) return {}
  const [x, y, z] = rsc.vec3(value)
  const [color, gloss] = BARE.get(name) ?? [/chrome/.test(texture) ? ([0.62, 0.63, 0.65, 1] as const) : PLASTIC]
  // Com 2 na frente, o segundo número diz de que lugar do veículo vem a cor; 5 é nenhum.
  return { bare: color, gloss, ...(x === 2 ? (y === 5 ? {} : { coat: y }) : { tint: [x, y, z] }) }
}

/** Onde está o valor de um parâmetro de um shader, pelo hash do nome (a ordem deles está em diffuseOf). */
function valueOf(rsc: Rsc, at: number, count: number, name: number): number | undefined {
  let names = at + count * 16
  for (let i = 0; i < count; i++) names += rsc.u8(at + i * 16) * 16
  for (let i = 0; i < count; i++) {
    const value = rsc.u32(names + i * 4) === name ? rsc.pointer(at + i * 16 + 8) : undefined
    if (value !== undefined) return value
  }
  return undefined
}

const DIFFUSE = joaat('DiffuseSampler')

/** O nome da textura de cor nos parâmetros de um shader: primeiro os valores, depois os vetores e, no fim, o hash do nome de cada um. */
function diffuseOf(rsc: Rsc, at: number, count: number): string | undefined {
  let names = at + count * 16
  for (let i = 0; i < count; i++) names += rsc.u8(at + i * 16) * 16
  let first: string | undefined
  for (let i = 0; i < count; i++) {
    // Tipo 0 é textura; os outros dizem quantos vetores o valor tem.
    const texture = rsc.u8(at + i * 16) === 0 ? rsc.pointer(at + i * 16 + 8) : undefined
    const name = texture === undefined ? undefined : rsc.pointer(texture + 0x28)
    if (name === undefined) continue
    const text = rsc.text(name).toLowerCase()
    if (rsc.u32(names + i * 4) === DIFFUSE) return text
    first ??= text
  }
  return first
}

function levelOf(rsc: Rsc, drawable: number, list: number | undefined, shaders: readonly Shader[], skin?: Skin): Part[] {
  const models = list === undefined ? undefined : rsc.pointer(list)
  if (models === undefined) return []
  const parts: Part[] = []
  for (let i = 0; i < rsc.u16(list! + 8); i++) {
    const model = rsc.pointer(models + i * 8)
    const geometries = model === undefined ? undefined : rsc.pointer(model + 8)
    if (geometries === undefined) continue
    const mapping = rsc.pointer(model! + 0x20)
    const skinned = rsc.u8(model! + 0x29) !== 0
    const transform = skinned ? IDENTITY : boneOf(rsc, rsc.pointer(drawable + 0x18), rsc.u8(model! + 0x2b))
    for (let k = 0; k < rsc.u16(model! + 0x10); k++) {
      const geometry = rsc.pointer(geometries + k * 8)
      const shader = shaders[mapping === undefined ? 0 : rsc.u16(mapping + k * 2)] ?? { texture: undefined, blend: 'opaque' as const }
      const part = geometry === undefined || shader.fins ? undefined : partOf(rsc, geometry, transform, shader, skin)
      if (part !== undefined) parts.push(part)
    }
  }
  return parts
}

/** O nome de um osso e o número por que as peças o conhecem. */
const boneAt = (rsc: Rsc, bones: number, index: number) => {
  const name = rsc.pointer(bones + index * 80 + 0x38)
  return { name: name === undefined ? '' : rsc.text(name).toLowerCase(), tag: rsc.u16(bones + index * 80 + 0x44) }
}

/** As rodas do modelo de um .yft: o arquivo traz uma ou duas, e o jogo as repete nos outros eixos e, viradas, no outro lado. */
export function wheelsOf(rsc: Rsc): Part[] {
  const drawable = rsc.pointer(0x30)
  const skeleton = drawable === undefined ? undefined : rsc.pointer(drawable + 0x18)
  const bones = skeleton === undefined ? undefined : rsc.pointer(skeleton + 0x20)
  const physics = rsc.pointer(0xf0)
  const level = physics === undefined ? undefined : rsc.pointer(physics + 0x10)
  const children = level === undefined ? undefined : rsc.pointer(level + 0xd0)
  if (bones === undefined || children === undefined) return []
  const wheels = Array.from({ length: rsc.u16(skeleton! + 0x5e) }, (_, index) => ({ index, ...boneAt(rsc, bones, index) })).filter(({ name }) => /^wheel_[lr][fmr]\d*$/.test(name))
  if (wheels.length === 0) return []
  const meshes = new Map<string, number>()
  for (let i = 0; i < rsc.u8(level! + 0x11e); i++) {
    const child = rsc.pointer(children + i * 8)
    const mesh = child === undefined ? undefined : rsc.pointer(child + 0xa0)
    const wheel = mesh === undefined || rsc.pointer(mesh + 0x50) === undefined ? undefined : wheels.find(({ tag }) => tag === rsc.u16(child! + 0x12))
    if (wheel !== undefined && !meshes.has(wheel.name)) meshes.set(wheel.name, mesh!)
  }
  const front = ['wheel_lf', 'wheel_rf'].find((name) => meshes.has(name)) ?? [...meshes.keys()][0]
  const back = ['wheel_lr', 'wheel_rr'].find((name) => meshes.has(name)) ?? front
  const places = new Map<string, number[][]>()
  for (const { index, name } of wheels) {
    const from = meshes.has(name) ? name : name.endsWith('f') ? front : back
    if (from === undefined) return []
    const transform = boneOf(rsc, skeleton, index)
    // Do outro lado, meia volta em torno do eixo de cima: o que ficava para fora continua para fora.
    const turned = from[6] === name[6] ? transform : compose(transform, [-1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0])
    places.set(from, [...(places.get(from) ?? []), [...turned]])
  }
  // As texturas delas estão no modelo inteiro.
  const shaders = shadersOf(rsc, drawable!)
  return [...places].flatMap(([name, places]) => partsOf(rsc, meshes.get(name)!, shaders).map((part) => ({ ...part, places })))
}

/** A altura em que as rodas de `wheelsOf` tocam o chão. */
export function bottomOf(wheels: readonly Part[]): number | undefined {
  let lowest: number | undefined
  for (const { points, places = [] } of wheels) {
    const data = new DataView(points.buffer, points.byteOffset, points.length)
    for (const place of places) for (let at = 0; at < points.length; at += 24) lowest = Math.min(lowest ?? Infinity, apply(place as Transform, data.getFloat32(at, true), data.getFloat32(at + 4, true), data.getFloat32(at + 8, true))[2])
  }
  return lowest
}

/** Os eixos da frente e de trás de um veículo, e a que distância do meio as rodas ficam. */
export interface Axles {
  readonly front: number
  readonly rear: number
  readonly side: number
}

/** Os eixos das rodas de `wheelsOf`; undefined se não há dois. */
export function axlesOf(wheels: readonly Part[]): Axles | undefined {
  const places = wheels.flatMap(({ places = [] }) => places)
  const along = places.map((place) => place[10]!)
  const [front, rear] = [Math.max(...along), Math.min(...along)]
  return front - rear < 0.5 ? undefined : { front, rear, side: Math.max(...places.map((place) => Math.abs(place[9]!))) }
}

/** Onde um osso está com o modelo em repouso: as peças que não dobram são gravadas a partir do osso delas. */
function boneOf(rsc: Rsc, skeleton: number | undefined, index: number): Transform {
  const bones = skeleton === undefined ? undefined : rsc.pointer(skeleton + 0x20)
  const count = skeleton === undefined ? 0 : rsc.u16(skeleton + 0x5e)
  let transform = IDENTITY
  // O pai vem sempre antes: a conta acaba mesmo num arquivo torto.
  for (let i = index, before = count; bones !== undefined && i >= 0 && i < before; ) {
    const at = bones + i * 80
    const turn = [0, 4, 8, 12].map((k) => rsc.f32(at + k))
    transform = compose(fromQuaternion(turn, rsc.vec3(at + 0x10), rsc.vec3(at + 0x20)), transform)
    before = i
    i = rsc.i16(at + 0x32)
  }
  return transform
}

/** Bytes de cada tipo de dado de um ponto: meio, float, cor... */
const SIZES = [2, 4, 4, 8, 0, 8, 12, 16, 4, 4, 4]
const [POSITION, WEIGHTS, BONES, NORMAL, TEXTURE] = [0, 1, 2, 3, 6]
const [HALF2, FLOAT2, FLOAT3, FLOAT4, SIGNED] = [1, 5, 6, 7, 10]

function partOf(rsc: Rsc, geometry: number, transform: Transform, shader: Shader, skin?: Skin): Part | undefined {
  const [vertices, triangles] = [rsc.pointer(geometry + 0x18), rsc.pointer(geometry + 0x38)]
  if (vertices === undefined || triangles === undefined) return undefined
  // Há dois lugares para os pontos, e muitos dos modelos feitos pela comunidade só preenchem o segundo.
  const [data, layout, list] = [rsc.pointer(vertices + 0x10) ?? rsc.pointer(vertices + 0x20), rsc.pointer(vertices + 0x30), rsc.pointer(triangles + 0x10)]
  if (data === undefined || layout === undefined || list === undefined) return undefined
  const [stride, count] = [rsc.u16(vertices + 8), rsc.u32(vertices + 0x18)]
  const indices = rsc.bytes(list, rsc.u32(triangles + 8) * 2)
  if (indices === undefined || indices.length === 0 || count > 0x10000 || data + count * stride > rsc.view.byteLength) return undefined
  // Quais dados cada ponto tem, um por bit, e o tipo de cada um, em 4 bits.
  const flags = rsc.u32(layout)
  const typeOf = (semantic: number) => (rsc.u32(layout + (semantic < 8 ? 8 : 12)) >>> ((semantic % 8) * 4)) & 15
  const placeOf = (semantic: number) => {
    if ((flags & (1 << semantic)) === 0) return undefined
    let at = 0
    for (let i = 0; i < semantic; i++) if (flags & (1 << i)) at += SIZES[typeOf(i)] ?? 0
    return at
  }
  const [position, normal, uv] = [placeOf(POSITION), placeOf(NORMAL), placeOf(TEXTURE)]
  if (position === undefined || ![FLOAT3, FLOAT4].includes(typeOf(POSITION))) return undefined
  const [normalType, uvType] = [typeOf(NORMAL), typeOf(TEXTURE)]
  const out = new DataView(new ArrayBuffer(count * 24))
  const turned = [...transform.slice(0, 9), 0, 0, 0]
  for (let i = 0; i < count; i++) {
    const [from, to] = [data + i * stride, i * 24]
    apply(transform, ...rsc.vec3(from + position)).forEach((value, k) => out.setFloat32(to + k * 4, value, true))
    if (uv !== undefined) {
      const at = from + uv
      const [u, v] = uvType === FLOAT2 ? [rsc.f32(at), rsc.f32(at + 4)] : uvType === HALF2 ? [half(rsc.u16(at)), half(rsc.u16(at + 2))] : [0, 0]
      out.setFloat32(to + 12, u, true)
      out.setFloat32(to + 16, v, true)
    }
    if (normal === undefined) continue
    const at = from + normal
    const facing = normalType === FLOAT3 || normalType === FLOAT4 ? rsc.vec3(at) : normalType === SIGNED ? ([0, 1, 2].map((k) => rsc.view.getInt8(at + k) / 127) as Vec3) : ([0, 0, 0] as Vec3)
    const [x, y, z] = apply(turned, ...facing)
    const length = Math.hypot(x, y, z) || 1
    ;[x, y, z].forEach((value, k) => out.setInt8(to + 20 + k, Math.round((value / length) * 127)))
  }
  const bones = skin && bonesOf(rsc, geometry, { data, stride, count, weights: placeOf(WEIGHTS), indices: placeOf(BONES) }, skin)
  return { points: new Uint8Array(out.buffer), indices: indices.slice(), ...shader, ...(bones ? { bones } : {}) }
}

/** Quais ossos levam cada ponto de uma peça de roupa, com os pesos somando 255. */
function bonesOf(rsc: Rsc, geometry: number, from: { data: number; stride: number; count: number; weights: number | undefined; indices: number | undefined }, skin: Skin): Uint8Array {
  // Os números dos pontos contam nesta lista, que diz os ossos do esqueleto.
  const [list, known] = [rsc.pointer(geometry + 0x68), rsc.u16(geometry + 0x72)]
  const boneOf = (index: number) => skin(list !== undefined && index < known ? rsc.u16(list + index * 2) : index)
  const out = new Uint8Array(from.count * 8)
  for (let i = 0; i < from.count; i++) {
    const [at, to] = [from.data + i * from.stride, i * 8]
    if (from.weights === undefined || from.indices === undefined) {
      out.set([boneOf(0), 0, 0, 0, 255], to)
      continue
    }
    const weights = [0, 1, 2, 3].map((k) => rsc.u8(at + from.weights! + k))
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    if (total === 0) weights[0] = 1
    for (let k = 0; k < 4; k++) {
      out[to + k] = weights[k] === 0 ? 0 : boneOf(rsc.u8(at + from.indices + k))
      out[to + 4 + k] = Math.round((weights[k]! * 255) / (total || 1))
    }
  }
  return out
}

/** Um float de 16 bits. */
function half(bits: number): number {
  const [sign, power, rest] = [bits & 0x8000 ? -1 : 1, (bits >> 10) & 31, bits & 1023]
  return power === 0 ? sign * 2 ** -24 * rest : sign * 2 ** (power - 15) * (1 + rest / 1024)
}

/** As texturas que vêm dentro do modelo em `at`. */
export function embeddedIn(rsc: Rsc, at: number): number | undefined {
  const group = rsc.pointer(at + 0x10)
  return group === undefined ? undefined : rsc.pointer(group + 8)
}

const FORMATS: Record<number, readonly [Texture['format'] | 'ati1' | 'a8', bytesPerBlock: number]> = {
  0x31545844: ['dxt1', 8], 0x33545844: ['dxt3', 16], 0x35545844: ['dxt5', 16], 0x20374342: ['bc7', 16], 0x31495441: ['ati1', 8], 21: ['bgra', 4], 28: ['a8', 1],
}

/** Uma versão de uma textura ATI1, que só tem claro e escuro, em BGRA: a placa não a lê comprimida. */
function gray(blocks: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  const across = Math.max(1, Math.ceil(width / 4))
  for (let at = 0; at + 8 <= blocks.length; at += 8) {
    const [first, last] = [blocks[at]!, blocks[at + 1]!]
    const steps = first > last ? 7 : 5
    const tones = Array.from({ length: 8 }, (_, i) => (i === 0 ? first : i === 1 ? last : i > steps ? (i === 6 ? 0 : 255) : ((steps + 1 - i) * first + (i - 1) * last) / steps))
    const [left, top] = [((at / 8) % across) * 4, Math.floor(at / 8 / across) * 4]
    for (let i = 0; i < 16; i++) {
      const [x, y] = [left + (i % 4), top + (i >> 2)]
      if (x >= width || y >= height) continue
      const bit = 16 + i * 3
      const pair = blocks[at + (bit >> 3)]! | ((at + (bit >> 3) + 1 < at + 8 ? blocks[at + (bit >> 3) + 1]! : 0) << 8)
      out.fill(Math.round(tones[(pair >> (bit & 7)) & 7]!), (y * width + x) * 4, (y * width + x) * 4 + 3)
      out[(y * width + x) * 4 + 3] = 255
    }
  }
  return out
}

/** Uma versão de uma textura A8, que só diz quanto cada ponto cobre, em BGRA: a cor é preta, como a placa a lê no jogo. */
function cover(alphas: Uint8Array): Uint8Array {
  const out = new Uint8Array(alphas.length * 4)
  for (let i = 0; i < alphas.length; i++) out[i * 4 + 3] = alphas[i]!
  return out
}

/** Os nomes das texturas de um .ytd. */
export function textureNamesIn(rsc: Rsc): string[] {
  const list = rsc.pointer(0x30)
  return Array.from({ length: list === undefined ? 0 : rsc.u16(0x38) }, (_, i) => {
    const texture = rsc.pointer(list! + i * 8)
    const name = texture === undefined ? undefined : rsc.pointer(texture + 0x28)
    return name === undefined ? '' : rsc.text(name).toLowerCase()
  })
}

/** As texturas de nomes `wanted` de um .ytd, ou do dicionário de um modelo, que começa em `at`, com no máximo `largest` pontos de lado e, com `smaller`, as versões menores também. */
export function texturesOf(rsc: Rsc, at: number, wanted: ReadonlySet<string>, largest = LARGEST, smaller = false): Texture[] {
  const list = rsc.pointer(at + 0x30)
  if (list === undefined) return []
  const found: Texture[] = []
  for (let i = 0; i < rsc.u16(at + 0x38); i++) {
    const texture = rsc.pointer(list + i * 8)
    const named = texture === undefined ? undefined : rsc.pointer(texture + 0x28)
    const name = named === undefined ? '' : rsc.text(named).toLowerCase()
    if (!wanted.has(name)) continue
    const format = FORMATS[rsc.u32(texture! + 0x58)]
    let data = rsc.pointer(texture! + 0x70)
    if (format === undefined || data === undefined) continue
    let [width, height] = [rsc.u16(texture! + 0x50), rsc.u16(texture! + 0x52)]
    const size = (width: number, height: number) => (format[0] === 'bgra' || format[0] === 'a8' ? width * height * format[1] : Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4)) * format[1])
    // Cada versão tem metade do lado da anterior e vem logo depois dela.
    let left = rsc.u8(texture! + 0x5d)
    for (; left > 1 && Math.max(width, height) > largest; left--) {
      data += size(width, height)
      ;[width, height] = [Math.max(1, width >> 1), Math.max(1, height >> 1)]
    }
    let bytes = rsc.bytes(data, size(width, height))
    if (bytes === undefined) continue
    // As menores servem a quem está longe.
    let levels = 1
    if (smaller) {
      for (let [w, h] = [width, height]; levels < left && Math.max(w, h) > 1; levels++) {
        ;[w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)]
        const longer = rsc.bytes(data, bytes.length + size(w, h))
        if (longer === undefined) break
        bytes = longer
      }
    }
    if (format[0] !== 'ati1' && format[0] !== 'a8') {
      found.push({ name, format: format[0], width, height, levels, data: bytes })
      continue
    }
    const shades: Uint8Array[] = []
    for (let [level, from, w, h] = [0, 0, width, height]; level < levels; level++, from += size(w, h), [w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)]) {
      const one = bytes.subarray(from, from + size(w, h))
      shades.push(format[0] === 'a8' ? cover(one) : gray(one, w, h))
    }
    found.push({ name, format: 'bgra', width, height, levels, data: Buffer.concat(shades) })
  }
  return found
}
