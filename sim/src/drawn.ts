import type { ResourceManager } from '../engine/src/core/engine/index.ts'
import type { ClientWorld } from '../engine/src/core/engine/world/client.ts'
import { LuaVector } from '../engine/src/core/lua/index.ts'
import type { NativePointer, ResultType } from '../engine/src/core/natives/types.ts'
import { vehicleBox } from './models.ts'
import { setterOf } from './natives.ts'
import type { Scene } from './scene.ts'

type Color = readonly [number, number, number, number]

/** Uma parte da tela que um script desenhou, em frações dela (0 a 1). */
export type Hud =
  | { readonly kind: 'rect'; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly color: Color }
  | { readonly kind: 'text'; readonly x: number; readonly y: number; readonly text: string; readonly scale: number; readonly align: Align; readonly color: Color }
type Align = 'left' | 'center' | 'right'

/** O que os scripts de um client desenharam num frame. */
interface Frame {
  markers: { type: number; x: number; y: number; z: number; w: number; l: number; h: number; heading: number; color: Color }[]
  /** x1, y1, z1, x2, y2, z2 e a cor. */
  lines: [number, number, number, number, number, number, Color][]
  /** Os cantos em x, y, z, a altura até o topo, se é uma caixa, e a cor. */
  areas: { points: number[]; rise?: number; color: Color }[]
  /** Texto num lugar do mundo. */
  labels: { x: number; y: number; z: number; text: string; color: Color }[]
  hud: Hud[]
}

const blank = (): Frame => ({ markers: [], lines: [], areas: [], labels: [], hud: [] })
/** Um script que desenha sem parar não pode encher a planta. */
const LIMIT = 500

/** Quanto do mundo a tela mostra: a planta tem 1920 x 1080, com o player no meio. */
export const SCREEN = { width: 1920, height: 1080 }
/** Pixels por metro da planta até a janela pedir outra coisa. */
export const NEAR = 20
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

/** Texto do jogo sem os códigos dele: cores somem, `~n~` quebra a linha e `~INPUT_CONTEXT~` vira a tecla. */
export function plain(text: string): string {
  return text
    .replace(/~n~|<br\s*\/?>/gi, '\n')
    .replace(/~INPUT(?:GROUP)?_(\w+)~/gi, (_, name: string) => `[${INPUTS[name.toUpperCase()] ?? name}]`)
    .replace(/~[^~\s]{1,40}~|\^\d|<\/?[a-z][^>]*>/gi, '')
    .trim()
}

/**
 * Guarda o que os scripts desenham com as natives do jogo (markers, textos, áreas, avisos), que o motor
 * ignora por não ter tela, e responde onde um ponto do mundo cai nela.
 */
export class Drawn {
  /** O último frame completo. */
  frame = blank()
  /** Pixels por metro da vista de quem olha: os textos e NUIs presos ao mundo caem no lugar certo nela. */
  scale = NEAR
  readonly #client: ResourceManager
  readonly #world: ClientWorld
  readonly #scene: Scene
  #next = blank()
  #origin: readonly [number, number, number] | undefined
  #style: { color: Color; scale: number; align: Align } = { color: [255, 255, 255, 255], scale: 0.5, align: 'left' }
  #wrap = 1
  #help = { text: '', until: 0, last: -1000 }
  readonly #notices: { text: string; until: number }[] = []

  constructor(client: ResourceManager, scene: Scene) {
    this.#client = client
    this.#scene = scene
    this.#world = client.world!
    this.#natives()
  }

  /** Começa um frame: o que foi desenhado no anterior é o que se vê. */
  turn(): void {
    this.frame = this.#next
    this.#next = blank()
    this.#origin = undefined
  }

  describe() {
    const now = this.#client.time()
    while (this.#notices[0] !== undefined && this.#notices[0].until <= now) this.#notices.shift()
    return {
      ...this.frame,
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

    const marker = (type: number, x: number, y: number, z: number, _dx: number, _dy: number, _dz: number, _rx: number, _ry: number, heading: number, w: number, l: number, h: number, ...color: number[]) =>
      push(this.#next.markers, { type, x, y, z, w: Math.abs(w), l: Math.abs(l), h: Math.abs(h), heading, color: color.slice(0, 4) as unknown as Color })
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
    set('DrawRect', `float x, float y, float w, float h, ${RGBA}`, (x: number, y: number, w: number, h: number, ...color: number[]) =>
      push(this.#next.hud, { kind: 'rect', x: x - w / 2, y: y - h / 2, w, h, color: color as unknown as Color }),
    )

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
      const box = vehicleBox(model)
      min.set(new LuaVector('vector3', ...(box?.slice(0, 3) as [number, number, number] | undefined ?? [0, 0, 0])))
      max.set(new LuaVector('vector3', ...(box?.slice(3) as [number, number, number] | undefined ?? [0, 0, 0])))
    })

    set('SetTextScale', 'float scale, float size', (scale: number, size: number) => void (this.#style.scale = size || scale))
    set('SetTextColour', RGBA, (...color: number[]) => void (this.#style.color = color as unknown as Color))
    set('SetTextCentre', 'BOOL align', (on: boolean) => void (this.#style.align = on ? 'center' : 'left'))
    set('SetTextRightJustify', 'BOOL on', (on: boolean) => void (this.#style.align = on ? 'right' : 'left'))
    set('SetTextJustification', 'int type', (type: number) => void (this.#style.align = type === 0 ? 'center' : type === 2 ? 'right' : 'left'))
    set('SetTextWrap', 'float start, float end', (_start: number, end: number) => void (this.#wrap = end))

    for (const name of ['BeginTextCommandDisplayText', 'BeginTextCommandDisplayHelp', 'BeginTextCommandThefeedPost']) {
      set(name, 'char* label', (label: string | null) => text.begin(label ?? ''))
    }
    set('AddTextComponentSubstringKeyboardDisplay', 'char* text', (value: string | null) => text.add(value ?? ''))
    set('AddTextComponentSubstringWebsite', 'char* text', (value: string | null) => text.add(value ?? ''))
    set('EndTextCommandDisplayText', 'float x, float y', (x: number, y: number) => {
      const written = plain(text.end())
      const { color, scale, align } = this.#style
      const right = this.#wrap
      this.#style = { color: [255, 255, 255, 255], scale: 0.5, align: 'left' }
      this.#wrap = 1
      if (written === '' || color[3] === 0) return
      if (this.#origin !== undefined) {
        const [wx, wy, wz] = this.#origin
        push(this.#next.labels, { x: wx, y: wy, z: wz, text: written, color })
      } else push(this.#next.hud, { kind: 'text', x: align === 'right' ? right : x, y, text: written, scale, align, color })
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
