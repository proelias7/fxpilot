import { deflateRawSync } from 'node:zlib'

import { joaat } from '../src/geometry/meta.ts'

const [VIRTUAL, PHYSICAL] = [0x5000_0000, 0x6000_0000]

/**
 * Um .ydr mínimo, como o jogo os grava: uma caixa de `min` a `max` com uma textura DXT1 de 4 x 4 só de uma cor (565), nela
 * mesma, na seção física. Com `second`, os pontos vão no segundo lugar que um .ydr tem para eles.
 */
export function boxYdr(min: readonly number[], max: readonly number[], color: number, second = false): Uint8Array {
  return file(4, color, (data, at) => void drawable(data, at, 0, min, max, second))
}

/**
 * Um .yft mínimo de um veículo: a carroceria, uma caixa de `min` a `max` com a pintura primária, e uma roda dianteira
 * esquerda, um cubo de `radius`, para os ossos de `wheels`.
 */
export function carYft(min: readonly number[], max: readonly number[], color: number, radius: number, wheels: Readonly<Record<string, readonly number[]>>): Uint8Array {
  return file(5, color, (data, at) => {
    const body = at(0x30, 0xd0)
    drawable(data, at, body, min, max, false, true)
    const skeleton = at(body + 0x18, 0x60)
    const names = Object.keys(wheels)
    data.writeUInt16LE(names.length, skeleton + 0x5e)
    const bones = at(skeleton + 0x20, names.length * 80)
    names.forEach((name, i) => {
      const bone = bones + i * 80
      data.writeFloatLE(1, bone + 12)
      ;[...wheels[name]!, 0, 1, 1, 1].forEach((value, k) => data.writeFloatLE(value, bone + 16 + k * 4))
      data.writeInt16LE(-1, bone + 0x32)
      data.write(`${name}\0`, at(bone + 0x38, name.length + 1), 'latin1')
      data.writeUInt16LE(100 + i, bone + 0x44)
    })
    const level = at(at(0xf0, 0x20) + 0x10, 0x130)
    data.writeUInt8(1, level + 0x11e)
    const child = at(at(level + 0xd0, 8), 0xb0)
    data.writeUInt16LE(100 + names.indexOf('wheel_lf'), child + 0x12)
    drawable(data, at, at(child + 0xa0, 0xd0), [-radius / 2, -radius, -radius], [0, radius, radius], false)
  })
}

/** Um .ydd mínimo com uma peça de roupa de nome `name`: uma caixa que o osso `bone` do esqueleto leva inteira. */
export function clothYdd(name: string, min: readonly number[], max: readonly number[], color: number, bone: number): Uint8Array {
  return file(4, color, (data, at) => {
    data.writeUInt32LE(joaat(name), at(0x20, 4))
    data.writeUInt16LE(1, 0x28)
    drawable(data, at, at(at(0x30, 8), 0xd0), min, max, false, false, bone)
  })
}

type At = (pointer: number, size: number) => number

function file(power: number, color: number, fill: (data: Buffer, at: At) => void): Uint8Array {
  const data = Buffer.alloc(0x200 << power)
  let end = 0x100
  /** Reserva um lugar e grava em `at` o ponteiro para ele. */
  const at = (pointer: number, size: number) => {
    const from = end
    end += (size + 15) & ~15
    data.writeUInt32LE(VIRTUAL + from, pointer)
    return from
  }
  fill(data, at)

  // A seção física, depois da virtual: um bloco de uma cor só.
  const physical = Buffer.alloc(0x200)
  physical.writeUInt16LE(color, 0)
  physical.writeUInt16LE(color, 2)
  const head = Buffer.alloc(16)
  head.write('RSC7', 0, 'latin1')
  head.writeUInt32LE(165, 4)
  // Uma página do tamanho de `data`, e outra de 0x200.
  head.writeUInt32LE((1 << 27) | power, 8)
  head.writeUInt32LE(1 << 27, 12)
  return Buffer.concat([head, deflateRawSync(Buffer.concat([data, physical]))])
}

/** Põe em `base` um modelo que é uma caixa; com `bone`, cada ponto diz que é ele que o leva. */
function drawable(data: Buffer, at: At, base: number, [x0, y0, z0]: readonly number[], [x1, y1, z1]: readonly number[], second: boolean, painted = false, bone?: number): void {
  const floats = (from: number, ...values: number[]) => values.forEach((value, i) => data.writeFloatLE(value, from + i * 4))
  floats(base + 0x30, x0!, y0!, z0!)
  floats(base + 0x40, x1!, y1!, z1!)

  const group = at(base + 0x10, 0x30)
  const dictionary = at(group + 8, 0x40)
  const texture = at(at(dictionary + 0x30, 8), 0x80)
  data.writeUInt16LE(1, dictionary + 0x38)
  data.write('Pintura\0', at(texture + 0x28, 8), 'latin1')
  data.writeUInt16LE(4, texture + 0x50)
  data.writeUInt16LE(4, texture + 0x52)
  data.write('DXT1', texture + 0x58, 'latin1')
  data.writeUInt8(1, texture + 0x5d)
  data.writeUInt32LE(PHYSICAL, texture + 0x70)
  const shader = at(at(group + 0x10, 8), 0x30)
  data.writeUInt16LE(1, group + 0x18)
  // Os parâmetros, os valores dos que não são texturas e os nomes de todos.
  const parameters = at(shader, 0x60)
  data.writeUInt8(painted ? 2 : 1, shader + 0x10)
  data.writeUInt32LE(VIRTUAL + texture, parameters + 8)
  if (painted) {
    data.writeUInt32LE(joaat('vehicle_paint1'), shader + 8)
    data.writeUInt8(1, parameters + 16)
    data.writeUInt32LE(VIRTUAL + parameters + 32, parameters + 24)
    floats(parameters + 32, 2, 1, 1, 0)
  }
  const names = parameters + (painted ? 48 : 16)
  data.writeUInt32LE(joaat('DiffuseSampler'), names)
  data.writeUInt32LE(joaat('matDiffuseColor'), names + 4)

  const list = at(base + 0x50, 16)
  data.writeUInt16LE(1, list + 8)
  const model = at(at(list, 8), 0x30)
  data.writeUInt16LE(1, model + 0x10)
  const geometry = at(at(model + 8, 8), 0x98)
  at(model + 0x20, 2)
  const [vertices, indices] = [at(geometry + 0x18, 0x40), at(geometry + 0x38, 0x18)]
  // Posição, normal e textura: 32 bytes por ponto. Os pesos e os ossos, se há, são mais 8 depois da posição.
  const stride = bone === undefined ? 32 : 40
  const layout = at(vertices + 0x30, 16)
  data.writeUInt32LE(bone === undefined ? 0b1001001 : 0b1001111, layout)
  data.writeUInt32LE(0x55996996, layout + 8)
  data.writeUInt32LE(0x77555555, layout + 12)
  const corners: number[][] = []
  const triangles: number[] = []
  for (const axis of [0, 1, 2]) {
    for (const side of [0, 1]) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3]
      const first = corners.length
      for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
        const spot = [0, 0, 0]
        ;[spot[axis], spot[u], spot[v]] = [side, a, b]
        const normal = [0, 0, 0]
        normal[axis] = side * 2 - 1
        corners.push([spot[0] ? x1! : x0!, spot[1] ? y1! : y0!, spot[2] ? z1! : z0!, ...normal, a, b])
      }
      triangles.push(first, first + 1, first + 2, first, first + 2, first + 3)
    }
  }
  data.writeUInt16LE(stride, vertices + 8)
  data.writeUInt32LE(corners.length, vertices + 0x18)
  const points = at(vertices + (second ? 0x20 : 0x10), corners.length * stride)
  corners.forEach((corner, i) => {
    floats(points + i * stride, ...corner.slice(0, 3))
    floats(points + (i + 1) * stride - 20, ...corner.slice(3))
    if (bone !== undefined) data.set([255, 0, 0, 0, bone, 0, 0, 0], points + i * stride + 12)
  })
  data.writeUInt32LE(triangles.length, indices + 8)
  const list16 = at(indices + 0x10, triangles.length * 2)
  triangles.forEach((index, i) => data.writeUInt16LE(index, list16 + i * 2))
}
