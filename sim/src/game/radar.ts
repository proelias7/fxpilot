import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import { Blip } from '../../engine/src/core/engine/world/blips.ts'
import { headingOf } from '../../engine/src/core/engine/world/rotation.ts'
import type { Mask } from '../geometry/textures.ts'
import { quiet, setterOf } from '../natives.ts'
import type { Scene } from '../scene.ts'
import type { Pause } from './pause.ts'

/** O blip do "N" na beirada do radar. */
const NORTH = 7
/** Onde um script pode deixar um blip (SetBlipDisplay): os outros valores aparecem no radar. */
const OFF_RADAR = new Set([0, 1, 3, 4, 7])

/** Onde fica o minimapa, em frações da tela: `x` a partir do lado `alignX`, `y` a partir de `alignY`, para baixo. */
interface Component {
  readonly alignX: string
  readonly alignY: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** O lugar do jogo, de common/data/ui/frontend.xml: o normal e o do mapa grande. */
const COMPONENTS: readonly (readonly [string, Component])[] = [
  ['minimap', { alignX: 'L', alignY: 'B', x: -0.0045, y: 0.002, w: 0.15, h: 0.188888 }],
  ['bigmap', { alignX: 'L', alignY: 'B', x: -0.003975, y: 0.022, w: 0.364, h: 0.460417 }],
]
/** O GetSafeZoneSize de um jogo recém-instalado: a margem que o minimapa e os HUDs deixam até a borda da tela. */
export const SAFE_ZONE = 0.97
const MARGIN = (1 - SAFE_ZONE) / 2
/** A parte do componente em que se vê o mapa, medida numa captura do FiveM. Embaixo ficam as barras de vida e colete. */
const VISIBLE = { x: 0.03125, y: 0.0455, w: 0.9375, h: 0.847 }

/** Metros que cabem na largura do radar: a pé, dirigindo e o que cada m/s acrescenta. Medidas aproximadas, tiradas do jogo a olho. */
const [ON_FOOT, DRIVING, FASTER, WIDEST] = [190, 260, 5, 480]
/** Metros de largura por unidade de SetRadarZoom, em que 0 deixa o jogo escolher. Medido na mesma captura: 220 m com 1100. */
const PER_ZOOM = 0.2
/** O mapa grande mostra mais cidade na mesma escala, e com o segundo argumento de SetBigmapActive, a ilha inteira. */
const [BIGGER, WHOLE] = [2.4, 12_000]

const BLIP_COLORS: Record<number, string> = {
  0: '#fefefe', 1: '#e03232', 2: '#71cb71', 3: '#5db6e5', 4: '#fefefe', 5: '#eec64e', 6: '#c25050', 7: '#9c6eaf', 8: '#fe7ac3', 9: '#f59d79',
  11: '#abedab', 17: '#ff8555', 18: '#a5dcff', 25: '#2a8b4a', 26: '#7ac3fe', 27: '#b36ef7', 29: '#475da5', 30: '#2f5c73', 38: '#2c6db8',
  40: '#4c4c4c', 43: '#b0eeaf', 46: '#ecf029', 47: '#f59629', 48: '#f644a5', 49: '#c93e3e', 50: '#896ce2', 57: '#5db6e5', 59: '#e03232',
  60: '#eec64e', 66: '#eec64e', 69: '#71cb71', 81: '#f59629',
}

/** A cor de um blip: uma das do jogo ou, acima delas, a que o script escreveu em 0xRRGGBBAA. */
export const colorOf = (blip: Blip): string =>
  blip.colour < 0 || blip.colour > 255 ? `#${(blip.colour >>> 8).toString(16).padStart(6, '0')}` : (BLIP_COLORS[blip.colour] ?? '#ffd166')

const cm = (value: number) => Math.round(value * 100) / 100
const lower = (name: string | null) => (name ?? '').toLowerCase()

/** O minimapa do canto da tela, como os scripts deste player o deixaram. */
export class Radar {
  /** O "N": fica fora dos mapas, mas os scripts o recebem, e quase todo HUD o esconde. */
  readonly north: Blip
  readonly #client: ResourceManager
  readonly #scene: Scene
  readonly #pause: Pause
  /** Uma textura dos .ytd das resources. */
  readonly #texture: (dict: string, name: string) => Mask | undefined
  readonly #places = new Map(COMPONENTS)
  readonly #masks = new Map<string, Mask>()
  #on = true
  #zoom = 0
  /** Metros até a borda, de SetRadarZoomToDistance. */
  #reach = 0
  #big = false
  #whole = false
  #angle: number | undefined
  #center: readonly [number, number] | undefined
  /** O que vale só para um frame (*ThisFrame): o que os scripts pediram neste e o que ficou do anterior. */
  #asked = { hidden: false, flat: false, bare: false }
  #frame = this.#asked

  constructor(client: ResourceManager, scene: Scene, pause: Pause, texture: (dict: string, name: string) => Mask | undefined) {
    this.#client = client
    this.#scene = scene
    this.#pause = pause
    this.#texture = texture
    this.north = new Blip({ kind: 'coord' }, undefined, NORTH)
    client.world!.blips.add(this.north)
    this.#natives()
  }

  /** O começo de um frame. */
  turn(): void {
    this.#frame = this.#asked
    this.#asked = { hidden: false, flat: false, bare: false }
  }

  get #shown(): boolean {
    return this.#on && !this.#frame.hidden && !this.#pause.open
  }

  /** O recorte do minimapa, se um script trocou o do jogo. */
  get mask(): Mask | undefined {
    return this.#masks.get(this.#big ? 'radarmasklg' : 'radarmasksm')
  }

  /** O lugar em que ele se vê na tela, em frações dela. */
  #at() {
    const { alignX, alignY, x, y, w, h } = this.#places.get(this.#big ? 'bigmap' : 'minimap')!
    const start = (align: string, size: number) => (/^[RB]$/i.test(align) ? 1 - MARGIN - size : /^C$/i.test(align) ? (1 - size) / 2 : MARGIN)
    return { x: start(alignX, w) + x + w * VISIBLE.x, y: start(alignY, h) + y + h * VISIBLE.y, w: w * VISIBLE.w, h: h * VISIBLE.h }
  }

  /** Metros que cabem na largura. */
  #width(speed: number, driving: boolean): number {
    if (this.#big && this.#whole) return WHOLE
    const near = this.#reach > 0 ? this.#reach * 2 : this.#zoom > 0 ? this.#zoom * PER_ZOOM : driving ? Math.min(WIDEST, DRIVING + speed * FASTER) : ON_FOOT
    return near * (this.#big ? BIGGER : 1)
  }

  describe() {
    if (!this.#shown) return undefined
    const { playerPed: ped, blips } = this.#client.world!
    const { vehicle } = ped
    const [x, y] = this.#center ?? [ped.x, ped.y]
    const width = this.#width(Math.abs(vehicle?.speed ?? 0), vehicle !== undefined)
    return {
      at: this.#at(),
      x: cm(x),
      y: cm(y),
      width: Math.round(width),
      /** O rumo que fica para cima. */
      heading: Math.round((this.#angle ?? this.#scene.heading) * 10) / 10,
      /** Dirigindo, o mapa deita. */
      tilted: vehicle !== undefined && !this.#big && !this.#frame.flat,
      /** O mapa grande tem o player no meio; o normal, embaixo, para mostrar mais do que vem à frente. */
      centered: this.#big,
      bare: this.#frame.bare,
      mask: this.mask?.id,
      player: { x: cm(ped.x), y: cm(ped.y), heading: Math.round(headingOf((vehicle ?? ped).rotation) * 10) / 10 },
      north: this.north.alpha / 255,
      blips: [...blips.all].filter((blip) => this.#marks(blip, x, y, width)).map((blip) => {
        const [bx, by] = blip.coords
        const { shape } = blip
        return {
          x: cm(bx),
          y: cm(by),
          sprite: blip.sprite,
          color: colorOf(blip),
          alpha: Math.max(0, Math.min(1, blip.alpha / 255)),
          scale: blip.scale,
          rotation: blip.rotation,
          /** Se some fora do radar, em vez de parar na beirada. */
          short: blip.shortRange,
          radius: shape.kind === 'radius' ? shape.radius : 0,
          area: shape.kind === 'area' ? [shape.width, shape.height] : undefined,
        }
      }),
    }
  }

  /** Se um blip está no radar: os de curto alcance só de perto, e os outros ficam na beirada. */
  #marks(blip: Blip, x: number, y: number, width: number): boolean {
    const { shape } = blip
    if (blip.flashes && Math.floor(this.#client.time() / 400) % 2 === 1) return false
    if (blip === this.north || OFF_RADAR.has(blip.display) || blip.alpha <= 0) return false
    if (shape.kind === 'entity' && shape.entity === this.#client.world!.playerPed) return false
    if (!blip.shortRange && shape.kind !== 'radius' && shape.kind !== 'area') return true
    const size = shape.kind === 'radius' ? shape.radius : shape.kind === 'area' ? Math.hypot(shape.width, shape.height) / 2 : 0
    return Math.hypot(blip.coords[0] - x, blip.coords[1] - y) < width * 1.2 + size
  }

  #natives(): void {
    const set = setterOf(this.#client)
    set('DisplayRadar', 'void', 'BOOL on', (on: boolean) => void (this.#on = on))
    set('IsRadarHidden', 'BOOL', '', () => !this.#on)
    set('IsMinimapRendering', 'BOOL', '', () => this.#shown)
    set('HideHudAndRadarThisFrame', 'void', '', () => void (this.#asked.hidden = true))
    set('HideMinimapExteriorMapThisFrame', 'void', '', () => void (this.#asked.bare = true))
    set('DontTiltMinimapThisFrame', 'void', '', () => void (this.#asked.flat = true))

    set('SetRadarZoom', 'void', 'int zoom', (zoom: number) => void ([this.#zoom, this.#reach] = [zoom, 0]))
    // De 0 a 100, do mais perto ao mais longe de SetRadarZoom.
    set('SetRadarZoomPrecise', 'void', 'float zoom', (zoom: number) => void ([this.#zoom, this.#reach] = [zoom * 14, 0]))
    set('SetRadarZoomToDistance', 'void', 'float distance', (distance: number) => void (this.#reach = distance))

    set('SetBigmapActive', 'void', 'BOOL on, BOOL whole', (on: boolean, whole: boolean) => void ([this.#big, this.#whole] = [on, whole]))
    set('IsBigmapActive', 'BOOL', '', () => this.#big)
    set('IsBigmapFull', 'BOOL', '', () => this.#big && this.#whole)

    set('SetMinimapComponentPosition', 'void', 'char* name, char* alignX, char* alignY, float x, float y, float w, float h', (name: string | null, alignX: string | null, alignY: string | null, x: number, y: number, w: number, h: number) => {
      if (this.#places.has(lower(name)) && w > 0 && h > 0) this.#places.set(lower(name), { alignX: alignX ?? 'L', alignY: alignY ?? 'B', x, y, w, h })
    })
    set('LockMinimapAngle', 'void', 'int angle', (angle: number) => void (this.#angle = angle))
    set('UnlockMinimapAngle', 'void', '', () => void (this.#angle = undefined))
    set('LockMinimapPosition', 'void', 'float x, float y', (x: number, y: number) => void (this.#center = [x, y]))
    set('UnlockMinimapPosition', 'void', '', () => void (this.#center = undefined))

    // É assim que um servidor recorta o minimapa: põe a sua máscara no lugar da do jogo.
    const TEXTURE = 'char* dict, char* name'
    set('AddReplaceTexture', 'void', `${TEXTURE}, char* newDict, char* newName`, (_dict: string | null, name: string | null, dict: string | null, texture: string | null) => {
      if (!lower(name).startsWith('radarmask')) return
      const mask = this.#texture(lower(dict), lower(texture))
      if (mask !== undefined) this.#masks.set(lower(name), mask)
    })
    set('RemoveReplaceTexture', 'void', TEXTURE, (_dict: string | null, name: string | null) => void this.#masks.delete(lower(name)))

    set('GetNorthRadarBlip', 'int', '', () => this.north.handle)
    set('IsBlipOnMinimap', 'BOOL', 'int blip', (handle: number) => {
      const { blips, playerPed: ped } = this.#client.world!
      const blip = blips.get(handle)
      if (blip === undefined || !this.#shown) return false
      const [x, y] = this.#center ?? [ped.x, ped.y]
      const width = this.#width(Math.abs(ped.vehicle?.speed ?? 0), ped.vehicle !== undefined)
      return this.#marks(blip, x, y, width) && Math.hypot(blip.coords[0] - x, blip.coords[1] - y) < width / 2
    })
    quiet(this.#client, 'SetMinimapClipType SetMinimapComponent')
  }
}
