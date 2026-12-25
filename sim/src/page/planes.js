// Onde uma página cai no pedaço de um modelo que ela cobre (AddReplaceTexture com a textura de um CreateDui): uma tela é
// quase sempre um ou dois triângulos planos, e cada plano diz para onde vai qualquer ponto da página.

/** Quantos planos de um pedaço contam, dos maiores. */
const MOST = 8

/** @typedef {{ corners: number[][], uv: number[][], piece: number[][], area: number }} Plane três pontos do modelo, onde cada um cai na página, e o que aparece dela */

/**
 * @param {DataView} points 24 bytes por ponto: posição (3 floats), textura (2 floats) e normal
 * @param {Uint16Array} indices
 * @returns {Plane[]} do maior para o menor
 */
export function planesOf(points, indices) {
  const read = (index) => [0, 4, 8, 12, 16].map((at) => points.getFloat32(index * 24 + at, true))
  /** @type {{ map: number[], corners: number[][], uv: number[][], all: number[][], area: number }[]} */
  const groups = []
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const corners = [0, 1, 2].map((k) => read(indices[i + k]))
    const map = mapOf(corners)
    if (map === undefined) continue
    const [a, b, c] = corners
    const [e, f] = [[0, 1, 2].map((k) => b[k] - a[k]), [0, 1, 2].map((k) => c[k] - a[k])]
    const area = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2
    // Os triângulos de uma mesma face levam a página para o mesmo lugar, a menos de um milésimo do tamanho dela.
    const size = Math.max(...map.slice(0, 6).map(Math.abs))
    const group = groups.find((other) => other.map.every((value, k) => Math.abs(value - map[k]) < size * 2e-3))
    if (group === undefined) groups.push({ map, corners: corners.map((p) => p.slice(0, 3)), uv: corners.map((p) => p.slice(3)), all: corners.map((p) => p.slice(3)), area })
    else {
      group.area += area
      group.all.push(...corners.map((p) => p.slice(3)))
    }
  }
  return groups
    .sort((a, b) => b.area - a.area)
    .slice(0, MOST)
    .map(({ corners, uv, all, area }) => {
      // A textura se repete a cada unidade: vale a volta em que a face está.
      const turn = [0, 1].map((axis) => Math.floor(Math.min(...all.map((p) => p[axis])) + 1e-3))
      const back = (p) => p.map((value, axis) => value - turn[axis])
      return { corners, uv: uv.map(back), piece: hull(all.map(back)), area }
    })
}

/** Para onde os eixos da textura e o zero dela vão no modelo; undefined para um triângulo sem área na textura. */
function mapOf([[x1, y1, z1, u1, v1], [x2, y2, z2, u2, v2], [x3, y3, z3, u3, v3]]) {
  const size = (u2 - u1) * (v3 - v1) - (u3 - u1) * (v2 - v1)
  if (Math.abs(size) < 1e-9) return undefined
  const along = [], up = [], zero = []
  for (const [p1, p2, p3] of [[x1, x2, x3], [y1, y2, y3], [z1, z2, z3]]) {
    const u = ((p2 - p1) * (v3 - v1) - (p3 - p1) * (v2 - v1)) / size
    const v = ((p3 - p1) * (u2 - u1) - (p2 - p1) * (u3 - u1)) / size
    along.push(u)
    up.push(v)
    zero.push(p1 - u * u1 - v * v1)
  }
  return [...along, ...up, ...zero]
}

/** O contorno de pontos num plano, sem os de dentro. */
function hull(points) {
  const sorted = points.map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list) => {
    const out = []
    for (const p of list) {
      while (out.length > 1 && (out.at(-1)[0] - out.at(-2)[0]) * (p[1] - out.at(-2)[1]) - (out.at(-1)[1] - out.at(-2)[1]) * (p[0] - out.at(-2)[0]) <= 1e-9) out.pop()
      out.push(p)
    }
    out.pop()
    return out
  }
  return [...half(sorted), ...half(sorted.reverse())]
}
