import type { ResourceManager } from '../engine/src/core/engine/index.ts'
import type { ClientWorld } from '../engine/src/core/engine/world/client.ts'
import { LuaVector } from '../engine/src/core/lua/index.ts'
import { hashString } from '../engine/src/core/natives/index.ts'
import type { NativePointer, ResultType } from '../engine/src/core/natives/types.ts'
import { Pictures } from './game/pictures.ts'
import { vehicleBox } from './models.ts'
import { setterOf } from './natives.ts'
import { props } from './props.ts'
import type { Scene } from './scene.ts'
import { SCREEN } from './window.ts'

type Color = readonly [number, number, number, number]

type Point = readonly [x: number, y: number, z: number]

/** O que um script pôs na tela, em frações dela (0 a 1). Com `at`, a partir de onde aquele ponto do mundo cai nela. */
export type Hud = { readonly at?: Point; readonly x: number; readonly y: number; readonly color: Color } & (
  | { readonly kind: 'rect'; readonly w: number; readonly h: number }
  /** Uma textura: `image` é como a página a pede (Pictures), e falta para as do jogo. */
  | { readonly kind: 'sprite'; readonly w: number; readonly h: number; readonly turn: number; readonly name: string; readonly image?: string; readonly uv?: readonly number[] }
  | ({ readonly kind: 'text'; readonly text: string; readonly parts?: readonly Part[] } & Omit<Style, 'color' | 'wrap'> & { readonly wrap?: readonly [from: number, to: number]; readonly letter: number })
)
type Align = 'left' | 'center' | 'right'
/** Um pedaço de texto de uma cor só, a dele ou a do texto. */
type Part = readonly [text: string, color?: readonly [number, number, number]]

interface Style {
  color: Color
  scale: number
  align: Align
  font: number
  outline?: true
  shadow?: true
  wrap?: readonly [from: number, to: number]
}
const PLAIN: Style = { color: [255, 255, 255, 255], scale: 0.5, align: 'left', font: 0 }

/** Como em sim/src/page/markers.js: o que não muda nada fica de fora. */
interface Marker {
  readonly type: number
  readonly x: number
  readonly y: number
  readonly z: number
  readonly w: number
  readonly l: number
  readonly h: number
  readonly heading: number
  /** Os giros em torno de x e de y, em graus. */
  readonly tilt?: readonly [number, number]
  /** Para onde ele aponta, no lugar dos giros. */
  readonly aim?: Point
  readonly color: Color
  readonly bob?: true
  readonly face?: true
  readonly spin?: true
  readonly image?: string
}

/** O que os scripts de um client desenharam num frame. */
interface Frame {
  markers: Marker[]
  /** x1, y1, z1, x2, y2, z2 e a cor. */
  lines: [number, number, number, number, number, number, Color][]
  /** Os cantos em x, y, z, a altura até o topo, se é uma caixa, e a cor; ou um triângulo com uma textura, e onde cada canto cai nela. */
  areas: { points: number[]; rise?: number; color: Color; image?: string; uv?: number[] }[]
  hud: Hud[]
}

const blank = (): Frame => ({ markers: [], lines: [], areas: [], hud: [] })
/** Um script que desenha sem parar não pode encher a planta. */
const LIMIT = 500

/** Quanto um aviso do jogo fica na tela, em ms. */
const NOTICE = 6000

/** Nomes de teclas nos textos do jogo, pelos controles que os scripts mais usam. */
const INPUTS: Record<string, string> = {
  CONTEXT: 'E', PICKUP: 'E', CONTEXT_SECONDARY: 'Q', COVER: 'Q', DETONATE: 'G', THROW_GRENADE: 'G', ENTER: 'F', VEH_EXIT: 'F',
  VEH_HEADLIGHT: 'H', VEH_HORN: 'E', RELOAD: 'R', JUMP: 'SPACE', SPRINT: 'SHIFT', DUCK: 'CTRL', VEH_DUCK: 'X', MULTIPLAYER_INFO: 'Z',
  FRONTEND_ACCEPT: 'ENTER', FRONTEND_RDOWN: 'ENTER', CELLPHONE_SELECT: 'ENTER', FRONTEND_CANCEL: 'BACKSPACE', FRONTEND_RRIGHT: 'BACKSPACE',
  CELLPHONE_CANCEL: 'BACKSPACE', CELLPHONE_UP: '↑', CELLPHONE_DOWN: '↓', CELLPHONE_LEFT: '←', CELLPHONE_RIGHT: '→', INTERACTION_MENU: 'M',
  REPLAY_START_STOP_RECORDING: 'F1', ATTACK: 'LMB', AIM: 'RMB', MOVE_UP_ONLY: 'W', MOVE_DOWN_ONLY: 'S', MOVE_LEFT_ONLY: 'A', MOVE_RIGHT_ONLY: 'D',
}

/** As cores dos códigos de texto do jogo; as que faltam voltam para a do texto. */
const COLORS: Record<string, readonly [number, number, number]> = {
  r: [224, 50, 50], g: [114, 204, 114], b: [93, 182, 229], y: [240, 200, 80], p: [132, 102, 226], o: [255, 133, 85], q: [203, 54, 148],
  c: [155, 155, 155], m: [100, 100, 100], u: [0, 0, 0], l: [0, 0, 0], w: [240, 240, 240],
}

/** Os pedaços de um texto do jogo, cada um com a cor que o código antes dele deu; undefined se nenhum a muda. */
function colored(text: string): Part[] | undefined {
  const parts: Part[] = []
  let color: Part[1]
  for (const piece of text.split(/(~[a-z]~)/i)) {
    const code = /^~([a-z])~$/i.exec(piece)?.[1]?.toLowerCase()
    // `~h~` é negrito, e `~n~`, outra linha.
    if (code === undefined || code === 'h' || code === 'n') {
      const written = plain(piece, false)
      if (written !== '') parts.push(color === undefined ? [written] : [written, color])
    } else color = COLORS[code]
  }
  return parts.some(([, color]) => color !== undefined) ? parts : undefined
}

/** Texto do jogo sem os códigos dele: cores somem, `~n~` quebra a linha e `~INPUT_CONTEXT~` vira a tecla. */
export function plain(text: string, trimmed = true): string {
  const written = text
    .replace(/~n~|<br\s*\/?>/gi, '\n')
    .replace(/~INPUT(?:GROUP)?_(\w+)~/gi, (_, name: string) => `[${INPUTS[name.toUpperCase()] ?? name}]`)
    .replace(/~[^~\s]{1,40}~|\^\d|<\/?[a-z][^>]*>/gi, '')
  return trimmed ? written.trim() : written
}

/** A altura de uma linha com escala 1 e a largura média de uma letra de cada fonte do jogo, em frações da tela. A página as desenha assim. */
export const LETTER = { height: 0.055, width: (font: number) => (font === 4 ? 0.0077 : font === 1 ? 0.0095 : 0.0125) }

/**
 * Guarda o que os scripts desenham com as natives do jogo (markers, textos, áreas, avisos), que o motor
 * ignora por não ter tela, e responde onde um ponto do mundo cai nela.
 */
export class Drawn {
  /** O último frame completo. */
  frame = blank()
  /** Pixels por metro do mapa de quem olha: os textos e NUIs presos ao mundo caem no lugar certo nele. */
  scale = 1
  readonly pictures: Pictures
  readonly #client: ResourceManager
  readonly #world: ClientWorld
  readonly #scene: Scene
  #next = blank()
  #origin: Point | undefined
  #style = { ...PLAIN }
  /** Os scripts desenham numa tela do cenário (um telão, uma TV), e não na do player. */
  #elsewhere = false
  #help = { text: '', until: 0, last: -1000 }
  readonly #notices: { text: string; until: number }[] = []

  constructor(client: ResourceManager, scene: Scene) {
    this.#client = client
    this.#scene = scene
    this.#world = client.world!
    this.pictures = new Pictures(client)
    this.#natives()
  }

  /** Começa um frame: o que foi desenhado no anterior é o que se vê. */
  turn(): void {
    this.frame = this.#next
    this.#next = blank()
    this.#origin = undefined
    this.#elsewhere = false
  }

  describe() {
    const now = this.#client.time()
    while (this.#notices[0] !== undefined && this.#notices[0].until <= now) this.#notices.shift()
    return {
      ...this.frame,
      replaced: this.pictures.replaced,
      help: this.#help.until > now ? this.#help.text : '',
      notices: this.#notices.map(({ text }) => text),
    }
  }

  /** Onde um ponto do mundo cai na tela, em frações dela: pela câmera, ou no mapa visto de cima, se é ele que está na janela. */
  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    if (!this.#scene.above) return this.#scene.project(x, y, z)
    const ped = this.#world.playerPed
    const at = { x: 0.5 + ((x - ped.x) * this.scale) / SCREEN.width, y: 0.5 - ((y - ped.y) * this.scale) / SCREEN.height }
    return { ...at, visible: at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= 1 }
  }

  #natives(): void {
    const { text } = this.#world
    const register = setterOf(this.#client)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (name: string, params: string, run: (...args: any[]) => unknown, result: ResultType = 'void') => register(name, result, params, run)
    const push = <T>(list: T[], item: T) => {
      if (list.length < LIMIT) list.push(item)
    }
    const RGBA = 'int r, int g, int b, int a'
    const POINT = (n: number) => `float x${n}, float y${n}, float z${n}`

    const { pictures } = this
    type Look = readonly [r: number, g: number, b: number, a: number, bob?: boolean, face?: boolean, order?: number, spin?: boolean, dict?: string | null, name?: string | null]
    const marker = (type: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, rx: number, ry: number, heading: number, w: number, l: number, h: number, ...look: Look) => {
      const [r, g, b, a, bob, face, , spin, dict, name] = look
      const image = name ? pictures.find(dict ?? '', name) : undefined
      push(this.#next.markers, {
        type, x, y, z, w: Math.abs(w), l: Math.abs(l), h: Math.abs(h), heading, color: [r, g, b, a],
        ...(rx || ry ? { tilt: [rx, ry] as const } : {}),
        ...(dx || dy || dz ? { aim: [dx, dy, dz] as const } : {}),
        ...(bob ? { bob } : {}), ...(face ? { face } : {}), ...(spin ? { spin } : {}), ...(image ? { image } : {}),
      })
    }
    const MARKER = `int type, float x, float y, float z, float dx, float dy, float dz, float rx, float ry, float rz, float w, float l, float h, ${RGBA}, BOOL bob, BOOL face, int order, BOOL rotate, char* dict, char* name, BOOL onEnts`
    set('DrawMarker', MARKER, marker)
    set('DrawMarker_2', `${MARKER}, BOOL p24`, marker)
    set('DrawSphere', 'float x, float y, float z, float radius, int r, int g, int b, float opacity', (x: number, y: number, z: number, radius: number, r: number, g: number, b: number, opacity: number) =>
      marker(28, x, y, z, 0, 0, 0, 0, 0, 0, radius, radius, radius, r, g, b, Math.round(opacity * 255)),
    )
    set('DrawLine', `${POINT(1)}, ${POINT(2)}, ${RGBA}`, (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, ...color: number[]) =>
      push(this.#next.lines, [x1, y1, z1, x2, y2, z2, color as unknown as Color]),
    )
    set('DrawPoly', `${POINT(1)}, ${POINT(2)}, ${POINT(3)}, ${RGBA}`, (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, x3: number, y3: number, z3: number, ...color: number[]) =>
      push(this.#next.areas, { points: [x1, y1, z1, x2, y2, z2, x3, y3, z3], color: color as unknown as Color }),
    )
    set('DrawBox', `${POINT(1)}, ${POINT(2)}, ${RGBA}`, (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, ...color: number[]) => {
      const z = Math.min(z1, z2)
      push(this.#next.areas, { points: [x1, y1, z, x2, y1, z, x2, y2, z, x1, y2, z], rise: Math.abs(z2 - z1), color: color as unknown as Color })
    },
    )
    const UVW = [1, 2, 3].map((n) => `float u${n}, float v${n}, float w${n}`).join(', ')
    const textured = (points: number[], color: Color, dict: string | null, name: string | null, uvw: readonly number[]) => {
      const image = pictures.find(dict, name)
      push(this.#next.areas, { points, color, ...(image ? { image, uv: uvw.filter((_, i) => i % 3 < 2) } : {}) })
    }
    set('DrawTexturedPoly', `${POINT(1)}, ${POINT(2)}, ${POINT(3)}, ${RGBA}, char* dict, char* name, ${UVW}`, (...given: unknown[]) =>
      textured(given.slice(0, 9) as number[], given.slice(9, 13) as unknown as Color, given[13] as string, given[14] as string, given.slice(15) as number[]),
    )
    // Uma cor por canto: vale a média delas.
    set('DrawSpritePoly_2', `${POINT(1)}, ${POINT(2)}, ${POINT(3)}, ${[1, 2, 3].map((n) => `int r${n}, int g${n}, int b${n}, int a${n}`).join(', ')}, char* dict, char* name, ${UVW}`, (...given: unknown[]) => {
      const colors = given.slice(9, 21) as number[]
      const color = [0, 1, 2, 3].map((i) => Math.round((colors[i]! + colors[i + 4]! + colors[i + 8]!) / 3)) as unknown as Color
      textured(given.slice(0, 9) as number[], color, given[21] as string, given[22] as string, given.slice(23) as number[])
    })

    const show = (item: Hud) => {
      if (this.#elsewhere || item.color[3] <= 0) return
      push(this.#next.hud, this.#origin === undefined ? item : { ...item, at: this.#origin })
    }
    set('DrawRect', `float x, float y, float w, float h, ${RGBA}`, (x: number, y: number, w: number, h: number, ...color: number[]) =>
      show({ kind: 'rect', x: x - w / 2, y: y - h / 2, w, h, color: color.slice(0, 4) as unknown as Color }),
    )
    const sprite = (dict: string | null, name: string | null, x: number, y: number, w: number, h: number, turn: number, color: Color, uv?: readonly number[]) => {
      const image = pictures.find(dict, name)
      show({ kind: 'sprite', x: x - w / 2, y: y - h / 2, w, h, turn, color, name: `${dict ?? ''}/${name ?? ''}`, ...(image ? { image } : {}), ...(uv ? { uv } : {}) })
    }
    const SPRITE = `char* dict, char* name, float x, float y, float w, float h`
    for (const name of ['DrawSprite', 'DrawInteractiveSprite']) {
      set(name, `${SPRITE}, float heading, ${RGBA}`, (dict: string | null, name: string | null, x: number, y: number, w: number, h: number, turn: number, ...color: number[]) =>
        sprite(dict, name, x, y, w, h, turn, color.slice(0, 4) as unknown as Color),
      )
    }
    set('DrawSpriteUv', `${SPRITE}, float u1, float v1, float u2, float v2, float heading, ${RGBA}`, (dict: string | null, name: string | null, x: number, y: number, w: number, h: number, u1: number, v1: number, u2: number, v2: number, turn: number, ...color: number[]) =>
      sprite(dict, name, x, y, w, h, turn, color.slice(0, 4) as unknown as Color, [u1, v1, u2, v2]),
    )
    // O que vai para uma tela do cenário não é da tela do player: sem isto, a TV de uma casa cobriria tudo.
    const targets = new Map<string, number>()
    const PLAYER = 1
    const target = (name: string | null) => (name ?? '').toLowerCase()
    set('GetDefaultScriptRendertargetRenderId', '', () => PLAYER, 'int')
    set('RegisterNamedRendertarget', 'char* name, BOOL p1', (name: string | null) => {
      if (!targets.has(target(name))) targets.set(target(name), PLAYER + 1 + targets.size)
      return true
    }, 'BOOL')
    set('IsNamedRendertargetRegistered', 'char* name', (name: string | null) => targets.has(target(name)), 'BOOL')
    set('ReleaseNamedRendertarget', 'char* name', (name: string | null) => targets.delete(target(name)), 'BOOL')
    set('GetNamedRendertargetRenderId', 'char* name', (name: string | null) => targets.get(target(name)) ?? 0, 'int')
    set('LinkNamedRendertarget', 'Hash model', () => {})
    set('IsNamedRendertargetLinked', 'Hash model', () => true, 'BOOL')
    set('SetTextRenderId', 'int target', (id: number) => void (this.#elsewhere = id !== PLAYER))

    set('SetDrawOrigin', 'float x, float y, float z, int p3', (x: number, y: number, z: number) => void (this.#origin = [x, y, z]))
    set('ClearDrawOrigin', '', () => void (this.#origin = undefined))
    const screen = (outX: NativePointer<number>, outY: NativePointer<number>, x: number, y: number, z: number) => {
      const at = this.project(x, y, z)
      outX.set(Math.fround(at.visible ? at.x : -1))
      outY.set(Math.fround(at.visible ? at.y : -1))
      return at.visible
    }
    const PROJECT = 'float x, float y, float z, float* outX, float* outY'
    set('GetScreenCoordFromWorldCoord', PROJECT, (x: number, y: number, z: number, outX: NativePointer<number>, outY: NativePointer<number>) => screen(outX, outY, x, y, z), 'BOOL')
    // Esta devolve 0 quando dá certo.
    set('GetHudScreenPositionFromWorldPosition', PROJECT, (x: number, y: number, z: number, outX: NativePointer<number>, outY: NativePointer<number>) => (screen(outX, outY, x, y, z) ? 0 : 1), 'int')
    set('GetModelDimensions', 'Hash model, Vector3* min, Vector3* max', (model: number, min: NativePointer<LuaVector>, max: NativePointer<LuaVector>) => {
      const box = vehicleBox(model) ?? props.boxOf(model)
      min.set(new LuaVector('vector3', ...(box?.slice(0, 3) as [number, number, number] | undefined ?? [0, 0, 0])))
      max.set(new LuaVector('vector3', ...(box?.slice(3) as [number, number, number] | undefined ?? [0, 0, 0])))
    })

    const style = (change: Partial<Style>) => void Object.assign(this.#style, change)
    set('SetTextFont', 'int font', (font: number) => style({ font }))
    set('SetTextScale', 'float scale, float size', (scale: number, size: number) => style({ scale: size || scale }))
    set('SetTextColour', RGBA, (...color: number[]) => style({ color: color.slice(0, 4) as unknown as Color }))
    set('SetTextCentre', 'BOOL align', (on: boolean) => style({ align: on ? 'center' : 'left' }))
    set('SetTextRightJustify', 'BOOL on', (on: boolean) => style({ align: on ? 'right' : 'left' }))
    set('SetTextJustification', 'int type', (type: number) => style({ align: type === 0 ? 'center' : type === 2 ? 'right' : 'left' }))
    set('SetTextWrap', 'float start, float end', (start: number, end: number) => style({ wrap: [start, end] }))
    set('SetTextOutline', '', () => style({ outline: true }))
    set('SetTextDropShadow', '', () => style({ shadow: true }))
    set('SetTextDropshadow', 'int distance, int r, int g, int b, int a', (distance: number, _r: number, _g: number, _b: number, a: number) => distance > 0 && a > 0 && style({ shadow: true }))
    set('SetTextEdge', 'int width, int r, int g, int b, int a', () => {})
    set('SetTextProportional', 'BOOL on', () => {})
    set('SetTextLeading', 'int lines', () => {})

    // O rótulo do jogo para um aviso longo, em pedaços; o motor não o conhece.
    text.addLabel(hashString('CELL_EMAIL_BCON'), '~a~'.repeat(10))
    for (const name of ['BeginTextCommandDisplayText', 'BeginTextCommandDisplayHelp', 'BeginTextCommandThefeedPost']) {
      set(name, 'char* label', (label: string | null) => text.begin(label ?? ''))
    }
    set('AddTextComponentSubstringKeyboardDisplay', 'char* text', (value: string | null) => text.add(value ?? ''))
    set('AddTextComponentSubstringWebsite', 'char* text', (value: string | null) => text.add(value ?? ''))
    set('EndTextCommandDisplayText', 'float x, float y', (x: number, y: number) => {
      const given = text.end()
      const written = plain(given)
      const { wrap, ...look } = this.#style
      this.#style = { ...PLAIN }
      if (written === '') return
      const parts = colored(given)
      const right = look.align === 'right' ? (wrap?.[1] ?? 1) : x
      show({ kind: 'text', x: right, y, text: written, letter: LETTER.width(look.font), ...look, ...(parts ? { parts } : {}), ...(wrap ? { wrap } : {}) })
    })

    const help = (written: string, duration: number) => {
      const now = this.#client.time()
      // Chamada a cada frame, some logo que o script para; uma vez só, fica como no jogo.
      const repeated = now - this.#help.last < 100
      this.#help = { text: written, last: now, until: now + (duration > 0 ? duration : repeated ? 300 : 5000) }
    }
    set('EndTextCommandDisplayHelp', 'int shape, BOOL loop, BOOL beep, int duration', (_shape: number, _loop: boolean, _beep: boolean, duration: number) => help(plain(text.end()), duration))
    set('DisplayHelpTextThisFrame', 'char* label, BOOL curved', (label: string | null) => help(plain(text.label(label ?? '') ?? ''), 0))

    const notice = (title = '') => {
      const written = [title, plain(text.end())].filter((part) => part !== '').join('\n')
      if (written === '') return 0
      this.#notices.push({ text: written, until: this.#client.time() + NOTICE })
      if (this.#notices.length > 5) this.#notices.shift()
      return this.#notices.length
    }
    for (const name of ['Ticker', 'TickerForced', 'TickerWithTokens', 'Mpticker']) {
      set(`EndTextCommandThefeedPost${name}`, 'BOOL important, BOOL brief', () => notice(), 'int')
    }
    set('EndTextCommandThefeedPostMessagetext', 'char* dict, char* name, BOOL flash, int icon, char* sender, char* subject', (_dict: string, _name: string, _flash: boolean, _icon: number, sender: string | null, subject: string | null) =>
      notice(plain([sender, subject].filter(Boolean).join(' · '))), 'int')
  }
}
