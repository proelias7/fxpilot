import type { Input } from '../engine/src/core/engine/world/input.ts'

/**
 * Os controles do GTA V que cada tecla aperta, com as teclas de fábrica dele (docs.fivem.net/docs/game-references/controls).
 * O motor só conhece parte deles, e um que falta nunca responde ao script que o lê. As do mouse têm os nomes que o
 * RegisterKeyMapping usa.
 */
const KEYS: Record<string, readonly number[]> = {
  W: [32, 71, 77, 87, 129, 136, 150, 232, 268],
  S: [33, 72, 78, 88, 130, 139, 151, 233, 269, 302],
  A: [34, 63, 89, 133, 147, 234, 266, 278, 338],
  D: [35, 64, 90, 134, 148, 235, 267, 279, 339],
  Q: [44, 52, 85, 138, 141, 152, 205, 264],
  E: [38, 46, 51, 54, 86, 103, 119, 153, 184, 206, 350, 351, 355, 356],
  R: [45, 80, 140, 250, 263, 310],
  T: [245, 309],
  Y: [246],
  U: [303],
  P: [199],
  F: [23, 49, 75, 144, 145, 185, 251],
  G: [47, 58, 113, 183],
  H: [74, 101, 104, 304],
  K: [311],
  L: [182],
  Z: [20, 48],
  X: [73, 105, 120, 154, 186, 252, 323, 337, 345, 354, 357],
  C: [26, 79, 253, 319, 324],
  V: [0, 236, 320, 325],
  B: [29, 305],
  N: [249, 306],
  M: [244, 301],
  1: [157],
  2: [158],
  3: [160],
  4: [164],
  5: [165],
  6: [159],
  7: [161],
  8: [162],
  9: [163],
  SPACE: [18, 22, 55, 76, 102, 143, 179, 203, 216, 255, 298, 321, 328, 353],
  LSHIFT: [21, 61, 131, 155, 209, 254, 280, 340, 352],
  LCONTROL: [36, 62, 132, 210, 224, 281, 326, 341],
  LMENU: [19],
  TAB: [37, 192, 204, 211, 349],
  CAPITAL: [137, 171, 217],
  RETURN: [18, 176, 191, 201, 215],
  BACK: [177, 194, 202],
  ESCAPE: [177, 200, 202, 322],
  DELETE: [178, 214, 256, 296, 297],
  INSERT: [121],
  HOME: [212, 213],
  PAGEUP: [10, 208, 316],
  PAGEDOWN: [11, 207, 317],
  UP: [27, 172, 188, 300],
  DOWN: [173, 187, 299],
  LEFT: [174, 189, 308],
  RIGHT: [175, 190, 307],
  F1: [288],
  F2: [289],
  F3: [170],
  F5: [166, 318, 327],
  F6: [167],
  F7: [168],
  F9: [56],
  F10: [57],
  F11: [344],
  LBRACKET: [39, 41, 43, 100, 116, 274, 275, 276, 277, 312],
  RBRACKET: [40, 42, 197, 313],
  COMMA: [82],
  PERIOD: [81],
  MINUS: [84],
  EQUALS: [83],
  GRAVE: [243],
  ADD: [97, 314],
  SUBTRACT: [96, 315],
  NUMPAD4: [108, 124],
  NUMPAD5: [112, 128],
  NUMPAD6: [109, 125],
  NUMPAD7: [117],
  NUMPAD8: [111, 127],
  NUMPAD9: [118],
  MOUSE_LEFT: [18, 24, 69, 92, 106, 122, 135, 142, 144, 176, 223, 229, 237, 257, 329, 346],
  MOUSE_RIGHT: [25, 68, 70, 91, 114, 177, 222, 225, 238, 330, 331, 347],
  MOUSE_MIDDLE: [27, 348],
  IOM_WHEEL_UP: [15, 17, 96, 99, 115, 181, 241, 261, 335],
  IOM_WHEEL_DOWN: [14, 16, 50, 97, 180, 198, 242, 262, 334, 336],
}

/** Os que vão de -1 a 1, com a tecla de cada lado. Os `_ONLY` do jogo são só meio eixo: ficam com as teclas. */
const AXES: readonly (readonly [negative: string, positive: string, controls: readonly number[]])[] = [
  ['A', 'D', [9, 30, 59, 146, 195, 218, 342]],
  ['W', 'S', [8, 31, 149, 196, 219]],
  ['LSHIFT', 'LCONTROL', [60, 343]],
  ['NUMPAD4', 'NUMPAD6', [107, 123]],
  ['NUMPAD8', 'NUMPAD5', [110, 126]],
]

const keys = new Map<number, string[]>()
for (const [key, controls] of Object.entries(KEYS)) for (const control of controls) keys.set(control, [...(keys.get(control) ?? []), key])
const axes = new Map(AXES.flatMap(([negative, positive, controls]) => controls.map((control) => [control, [negative, positive] as const] as const)))

/** Troca as teclas que o motor conhece por todas as do jogo. O motor as lê de `keys` e `axes` por uma das correções de build.mjs. */
export function learnControls(input: Input): void {
  Object.assign(input, { keys, axes })
}
