import type { ResourceManager } from '../engine/src/core/engine/index.ts'
import { type Camera, DEFAULT_FOV } from '../engine/src/core/engine/world/cameras.ts'
import type { ClientEntity, ClientWorld } from '../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf, NetObjType } from '../engine/src/core/engine/world/entity.ts'
import { apply, fromEuler, fromQuaternion, headingOf, IDENTITY, toEuler } from '../engine/src/core/engine/world/rotation.ts'
import { hashString } from '../engine/src/core/natives/index.ts'
import { type GameMap, PED_HEIGHT } from './geometry/map.ts'
import { clips } from './clips.ts'
import { Attachments, type Joint } from './game/attachments.ts'
import { ANIMALS, clipsetOf, crouched } from './game/peds.ts'
import { playing as playingOf } from './game/anims.ts'
import { type Doing, Gait, styleOf } from './gait.ts'
import type { Motion, Posture } from './game/motion.ts'
import { placeOfPart, placeOfSeat } from './game/vehicles.ts'
import { fallen } from './game/wounds.ts'
import colours from './colours.json'
import { vehicleBase, vehicleBox, vehicleModel } from './models.ts'
import { before, setterOf, vector } from './natives.ts'
import type { Dressed, Kept } from './clothes.ts'
import { clothes, props } from './props.ts'
import { type Outfits, outfitOf } from './outfits.ts'
import { boneIn, isBone, type Playing, type Pose, poseOf } from './skeleton.ts'

type Vec = readonly [number, number, number]

const RATIO = 1920 / 1080
/** Até onde cada um ainda é mais do que um ponto na tela. */
const REACH: Record<number, number> = { [EntityType.ped]: 60, [EntityType.vehicle]: 120 }
/** Quantos a cena traz, dos mais perto da câmera para os mais longe. */
const CROWD = 40

/** Metros da câmera do jogo até o player a pé, e de quanto a quanto a roda do mouse a leva. */
const BACK = 4.2
const [CLOSEST, FARTHEST] = [0.4, 4]
/** Quanto da subida de um pulo a câmera do jogo não acompanha, para o player sair do chão também na tela, e quanto ela leva para alcançá-lo, em segundos. */
const [HOLD, CATCH_UP] = [0.7, 0.1]
/** Para onde ela pode olhar, em graus, e a inclinação dela ao entrar. */
const [LOWEST, HIGHEST, TILT] = [-70, 40, -9]
/** O modo de câmera do jogo que é a primeira pessoa, os outros com a distância de cada um, e a ordem em que a tecla V passa por eles. */
const EYES = 4
const DISTANCES: Record<number, number> = { 0: 0.6, 1: 1, 2: 1.7 }
const NEXT_VIEW = 0
/** Os contextos de câmera que têm modo próprio: a pé e dirigindo. */
export const VIEW = { ped: 0, vehicle: 1 }
/** O campo de visão da primeira pessoa, em graus, mais aberto que o da outra câmera. */
const EYES_FOV = 65
/** A altura dos olhos, a de quem está sentado acima do banco, e até onde se olha para cima com eles, em graus. */
const [EYE, SEATED, SKYWARD] = [0.68, 0.62, 75]
/** A menos disto do player, em metros, a câmera já está dentro do corpo dele, que some; ele volta a aparecer um pouco mais longe. */
const [INSIDE, OUTSIDE] = [0.75, 0.95]
/** Quanto a câmera leva para voltar ao lugar depois de uma parede, e para subir ou descer um degrau, em segundos, e o maior degrau. */
const [EASE_OUT, CLIMB, RUNG] = [0.12, 0.08, 0.6]
/** Com a arma apontada, a câmera chega por cima do ombro direito: metros atrás, ao lado e acima, e quanto leva até lá, em segundos. */
const [CLOSE, SHOULDER, ABOVE, DRAW] = [1.7, 0.48, 0.5, 0.09]
/** Um salto maior que este num frame é um teleporte: a câmera recomeça atrás do player. */
const JUMP = 25
const DEGREES = 180 / Math.PI

/** Leva um ângulo para entre -180 e 180. */
const wrap = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180

/** As flags de TaskPlayAnim que mudam o desenho: repetir, e só da cintura para cima. */
const [LOOPING, UPPER] = [1, 16]
/** Quanto um clipe leva para entrar e para sair, em ms. */
const BLEND = 150
/** GetPedBoneIndex dá o osso mais isto: é como se sabe que o script não passou o número dele direto. */
const INDEXED = 0x10000

/** As cores de pintura do jogo, com os dados de https://github.com/DurtyFree/gta-v-data-dumps. */
const rgbOf = (index: number) => [0, 2, 4].map((at) => Number.parseInt((colours[index] ?? colours[0]!).slice(at, at + 2), 16))

const FEMALE = hashString('mp_f_freemode_01')
/** Os .ycd de quem entra num carro, por banco, do motorista para trás. */
const DOORS = ['ds', 'ps', 'rds', 'rps'].map((side) => `veh@std@${side}@enter_exit`)
/** O jeito de sentar numa moto, conforme o modelo dela; as outras são esportivas. */
const SADDLES: readonly (readonly [RegExp, string])[] = [
  [/faggio|scooter|pizzaboy/, 'scooter'],
  [/blazer|quad|verus/, 'quad'],
  [/sanchez|manchez|bf400|enduro|esskey|gargoyle|cliffhanger|dirt|xre|crf|tenere/, 'dirt'],
  [/hexer|daemon|zombie|bagger|sovereign|innovation|avarus|chimera|nightblade|sanctus|wolfsbane|ratbike|harley|chopper/, 'chopper'],
  [/policeb/, 'police'],
]
/** O .ycd de quem vai numa moto ou bicicleta, ou undefined num carro. */
function saddleOf(model: number, seat: number): string | undefined {
  const { name = '', kind } = vehicleModel(model) ?? {}
  if (kind === 'BICYCLE') return 'veh@bicycle@cruiserfront@base'
  return kind === 'BIKE' ? `veh@bike@${SADDLES.find(([like]) => like.test(name))?.[1] ?? 'sport'}@${seat === -1 ? 'front' : 'rear'}@base` : undefined
}

/** O número do player emulado que é dono de um ped, e como ele está, pelo net id do client dele; sem ele, só o número do próprio client. */
export type PlayerOf = (netId: number | undefined) => { readonly number: number; readonly posture?: Posture } | undefined

/** Para onde uma câmera aponta ou a quem está presa. */
interface Link {
  at?: (() => Vec | undefined) | undefined
  on?: (() => Vec | undefined) | undefined
}

/**
 * O que se vê atrás das interfaces, e por que câmera: a de um script, quando ele põe uma no lugar da do jogo, ou a do
 * jogo, que segue o player em terceira pessoa.
 */
export class Scene {
  /** A câmera de uma foto do agente (look.ts): vale durante uma leitura do mundo, em que nenhum script roda. */
  forced: { readonly camera: Camera; readonly floor: number; readonly free?: boolean } | undefined
  /** Se quem olha trocou a câmera pelo mapa visto de cima, com o norte para cima. */
  above = false
  /** O campo de visão da arma que o player aponta, em graus; sem valor, ele não aponta nenhuma. */
  zoomed: number | undefined
  /** A arma na mão de cada ped e o que ele faz com ela, para o desenho. */
  armed: (ped: ClientEntity) => object = () => ({})
  /** O banco do carro cuja porta um ped está abrindo, se está. */
  entering: (ped: ClientEntity) => number | undefined = () => undefined
  /** O chão que se desenha enquanto o player voa sem colisão, parado embaixo dele; sem valor no resto do tempo. */
  plane: number | undefined
  readonly #client: ResourceManager
  readonly #world: ClientWorld
  readonly #map: GameMap
  readonly #motion: Motion
  readonly #playerOf: PlayerOf
  readonly #attachments: Attachments
  readonly #outfits: Outfits
  /** O que cada ped já vestiu, enquanto não troca de modelo (Clothes.wornBy). */
  readonly #wardrobe = new WeakMap<ClientEntity, { readonly model: number; readonly kept: Kept }>()
  readonly #links = new Map<Camera, Link>()
  /** A pose de quem toca um clipe, neste frame, e a última inteira de quem parou em `stopped`. */
  readonly #poses = new WeakMap<ClientEntity, { at: number; pose: Pose; full: Pose; stopped: number | undefined }>()
  readonly #gait = new Gait(clips)
  /** O que os scripts tocavam por último em cada ped que anda com os clipes do jogo: some aos poucos quando acaba. */
  readonly #scripted = new WeakMap<ClientEntity, { at: number; playing: readonly Playing[] }>()
  readonly #game: Camera = { handle: 0, script: '', x: 0, y: 0, z: 0, rotation: IDENTITY, fov: DEFAULT_FOV }
  /** Para onde a câmera do jogo olha, em graus do mundo; sem valor, ela recomeça atrás do player. */
  #heading: number | undefined
  #pitch = TILT
  #zoom = 1
  /** Quanto a câmera já foi para o ombro, de 0 a 1, e o último campo de visão que ela teve lá. */
  #drawn = 0
  #scope = DEFAULT_FOV
  #seen: Vec = [0, 0, 0]
  /** Quantos metros a câmera do jogo está abaixo de onde o player a levaria: os do pulo, e os que sobraram de um que acabou mais alto. */
  #below = 0
  #left = 0
  /** Quanto da distância até o player as paredes deixam livre, de 0 a 1: encolhe na hora e volta aos poucos. */
  #free = 1
  /** Quanto a câmera ainda está abaixo ou acima de onde os degraus já levaram o player, e a altura dele no último frame. */
  #rung = 0
  #stood = 0
  #rising = false
  /** Quanto os olhos já desceram com quem agachou, em metros. */
  #crouch = 0
  /** Se a câmera está dentro do corpo do player, e se um script não quer a primeira pessoa neste frame. */
  #inside = false
  #barred = false
  readonly #modes = new Map<number, number>()

  constructor(client: ResourceManager, map: GameMap, motion: Motion, playerOf: PlayerOf, outfits: Outfits) {
    this.#client = client
    this.#world = client.world!
    this.#map = map
    this.#motion = motion
    this.#playerOf = playerOf
    this.#attachments = new Attachments(client, (entity, bone) => this.#joint(entity, bone))
    this.#outfits = outfits
    this.#natives(client)
  }

  /** A câmera por onde se vê o mundo. */
  get camera(): Camera {
    return this.forced?.camera ?? this.#world.cameras.rendered ?? this.#game
  }

  /** Para onde a câmera do jogo olha: "frente", para quem anda com o teclado. */
  get heading(): number {
    return this.#heading ?? headingOf(this.#world.playerPed.rotation)
  }

  /** A câmera que o jogador gira, mesmo com a de um script no ar: é por ela que ele mira. */
  get eye(): Readonly<Camera> {
    return this.#game
  }

  /** Com a arma apontada o mesmo tanto de mouse gira menos, conforme o que a câmera aproxima. */
  private get fine(): number {
    return this.#game.fov / (this.#eyes ? EYES_FOV : DEFAULT_FOV)
  }

  /** O contexto de agora: a pé ou num veículo. */
  get context(): number {
    return this.#world.playerPed.vehicle === undefined ? VIEW.ped : VIEW.vehicle
  }

  /** O modo de câmera de um contexto, como o jogo o numera. */
  modeOf(context: number): number {
    return this.#modes.get(context) ?? 1
  }

  setMode(context: number, mode: number): void {
    // Muitos scripts repetem o mesmo modo a cada frame: a distância que a roda deu continua.
    if (mode === this.modeOf(context)) return
    this.#modes.set(context, mode)
    if (context === this.context && DISTANCES[mode] !== undefined) this.#zoom = DISTANCES[mode]
  }

  /** Um script não quer a primeira pessoa neste frame. */
  barEyes(): void {
    this.#barred = true
  }

  /** Se a câmera do jogo está nos olhos do player. */
  get #eyes(): boolean {
    return !this.#barred && this.modeOf(this.context) === EYES && !fallen(this.#world.playerPed, this.#client.time())
  }

  /** O mouse de quem testa gira a câmera do jogo, e a roda a aproxima, até os olhos do player. */
  look(right: number, down: number, zoom: number): void {
    this.#heading = this.heading - right * this.fine
    this.#pitch = Math.max(LOWEST, Math.min(this.#eyes ? SKYWARD : HIGHEST, this.#pitch - down * this.fine))
    // Voando, a roda é do script, que muda a velocidade com ela.
    if (zoom !== 1 && !this.#flying) {
      if (this.modeOf(this.context) === EYES) {
        if (zoom > 1) this.setMode(this.context, 0)
        this.#zoom = CLOSEST
      } else if (zoom < 1 && this.#zoom === CLOSEST) this.setMode(this.context, EYES)
      else this.#zoom = Math.max(CLOSEST, Math.min(FARTHEST, this.#zoom * zoom))
    }
    this.#orbit()
  }

  /** O fim de um frame em que o player está `rise` metros acima de onde pulou. */
  lift(rise: number, seconds: number): void {
    const below = rise * HOLD
    this.#left = rise === 0 && this.#below > 0.1 ? this.#below : this.#left * Math.exp(-seconds / CATCH_UP)
    this.#below = below
    this.#steady(rise, seconds)
  }

  /** O que a câmera não copia do player no mesmo frame: um degrau, o agachar e a volta de uma parede. */
  #steady(rise: number, seconds: number): void {
    const ped = this.#world.playerPed
    const climbed = ped.z - this.#stood
    this.#stood = ped.z
    // No ar ela sobe e desce com ele, sem atraso.
    const stepped = rise === 0 && !this.#rising && ped.vehicle === undefined && !this.#flying && Math.abs(climbed) < RUNG
    this.#rising = rise !== 0
    this.#rung = Math.max(-RUNG, Math.min(RUNG, this.#rung + (stepped ? climbed : 0))) * Math.exp(-seconds / CLIMB)
    if (Math.abs(this.#rung) < 1e-4 || ped.vehicle !== undefined) this.#rung = 0
    const low = crouched(ped) ? 0.33 : 0
    this.#crouch += (low - this.#crouch) * (1 - Math.exp(-seconds / CLIMB))
    if (Math.abs(low - this.#crouch) < 1e-3) this.#crouch = low
    this.#orbit(seconds)
  }

  /** Um frame de `seconds`: a câmera do jogo vai atrás do player, e as presas a alguém, atrás dele. */
  turn(seconds: number): void {
    this.#attachments.turn()
    this.#barred = false
    if (this.#world.input.justPressed(NEXT_VIEW, false)) this.setMode(this.context, ({ 0: 1, 1: 2, 2: EYES } as Record<number, number>)[this.modeOf(this.context)] ?? 0)
    const { x, y, z, vehicle } = this.#world.playerPed
    const [sx, sy, sz] = this.#seen
    this.#seen = [x, y, z]
    this.#outfits.wear(this.#playerOf(undefined)!.number, this.#world.playerPed.appearance, this.#client.time())
    // Depois da câmera de um script ou de um teleporte ela volta para trás do player. Voando, um salto grande é só pressa.
    if (this.#world.cameras.rendered !== undefined || (!this.#flying && Math.hypot(x - sx, y - sy, z - sz) > JUMP)) this.#heading = undefined
    // Dirigindo, ela acompanha a direção do carro.
    else if (vehicle !== undefined && Math.abs(vehicle.speed) > 1) {
      this.#heading = this.heading + wrap(headingOf(vehicle.rotation) - this.heading) * Math.min(1, seconds * 2.5)
    }
    this.#heading ??= headingOf((vehicle ?? this.#world.playerPed).rotation)
    if (this.zoomed !== undefined) this.#scope = this.zoomed
    const drawn = this.#drawn + ((this.zoomed === undefined ? 0 : 1) - this.#drawn) * (1 - Math.exp(-seconds / DRAW))
    this.#drawn = drawn < 0.01 ? 0 : drawn > 0.99 ? 1 : drawn
    this.#orbit()
    for (const [camera, link] of this.#links) {
      if (this.#world.cameras.get(camera.handle) !== camera) this.#links.delete(camera)
      else this.#follow(camera, link)
    }
  }

  /** Se o player, ou o veículo em que está, anda sem colisão, como no noclip. */
  get #flying(): boolean {
    const ped = this.#world.playerPed
    return !(ped.vehicle ?? ped).collision
  }

  /** Põe a câmera do jogo atrás de quem ela segue, ou mais perto dele se houver uma parede no meio. `seconds` é o tempo que passou desde a última vez. */
  #orbit(seconds = 0): void {
    const ped = this.#world.playerPed
    const { vehicle } = ped
    if (this.#eyes) return this.#see(ped)
    const box = vehicle && (vehicleBox(vehicle.model) ?? [-1, -2.3, -0.6, 1, 2.3, 0.9])
    const { x, y } = vehicle ?? ped
    const z = (vehicle ?? ped).z - (vehicle === undefined ? Math.max(this.#below, this.#left) + this.#rung : 0)
    const near = box ? 0 : this.#drawn
    const target: Vec = [x, y, z + (box ? box[5] : 0.35 + (ABOVE - 0.35 - this.#crouch) * near)]
    const usual = this.#zoom * (box ? 2.5 + (box[4] - box[1]) : BACK)
    const back = usual + (Math.min(usual, CLOSE) - usual) * near
    const rotation = fromEuler(Math.min(HIGHEST, this.#pitch), 0, this.heading, 2)
    const [bx, by, bz] = apply(rotation, SHOULDER * near, -back, 0)
    // Voando, ela atravessa as paredes e o chão com ele.
    const flying = this.#flying
    const free = flying || this.#map.empty ? undefined : this.#map.ray([...target], [x + bx, y + by, target[2] + bz])
    const open = free === undefined ? 1 : Math.max(0.1, Math.min(1, (free.distance - 0.2) / Math.hypot(bx, by, bz)))
    const k = open < this.#free ? open : this.#free + (open - this.#free) * (1 - Math.exp(-seconds / EASE_OUT))
    this.#free = k > 0.999 ? 1 : k
    const feet = z + (vehicle ? (vehicleBase(vehicle.model) ?? -0.6) : -PED_HEIGHT)
    const up = target[2] + bz * k
    const fov = DEFAULT_FOV + (this.#scope - DEFAULT_FOV) * near
    const at = { x: x + bx * k, y: y + by * k, z: flying ? up : Math.max(feet + 0.15, up) }
    // Encostada numa parede ela entraria no boneco: os braços e as costas dele passariam por dentro dela a cada passo.
    this.#inside = box === undefined && Math.hypot(at.x - x, at.y - y, at.z - target[2]) < (this.#inside ? OUTSIDE : INSIDE)
    Object.assign(this.#game, at, { rotation, fov })
  }

  /** Põe a câmera do jogo nos olhos do player. Ela não balança com o passo, como a cabeça do boneco. */
  #see(ped: ClientEntity): void {
    const { vehicle } = ped
    this.#free = 1
    this.#inside = true
    const seat = vehicle && placeOfSeat(vehicle, ped.seat)
    const [x, y, z] = seat ? apply(vehicle!.rotation, seat[0], seat[1], seat[2] + SEATED) : [0, 0, EYE - this.#crouch - this.#rung]
    const from = vehicle ?? ped
    const fov = EYES_FOV + (Math.min(EYES_FOV, this.#scope) - EYES_FOV) * (vehicle ? 0 : this.#drawn)
    Object.assign(this.#game, { x: from.x + x, y: from.y + y, z: from.z + z, rotation: fromEuler(this.#pitch, 0, this.heading, 2), fov })
  }

  #follow(camera: Camera, { at, on }: Link): void {
    const place = on?.()
    if (place !== undefined) [camera.x, camera.y, camera.z] = place
    const target = at?.()
    if (target === undefined) return
    const [dx, dy, dz] = [target[0] - camera.x, target[1] - camera.y, target[2] - camera.z]
    const flat = Math.hypot(dx, dy)
    if (flat + Math.abs(dz) < 1e-6) return
    camera.rotation = fromEuler(Math.atan2(dz, flat) * DEGREES, 0, Math.atan2(-dx, dy) * DEGREES, 2)
  }

  /** Um ponto do mundo na tela, em frações dela. */
  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const { camera } = this
    const m = camera.rotation
    const [dx, dy, dz] = [x - camera.x, y - camera.y, z - camera.z]
    // A inversa de uma rotação é a transposta: direita, frente e cima da câmera.
    const right = m[0]! * dx + m[3]! * dy + m[6]! * dz
    const ahead = m[1]! * dx + m[4]! * dy + m[7]! * dz
    const up = m[2]! * dx + m[5]! * dy + m[8]! * dz
    if (ahead < 0.05) return { x: 0, y: 0, visible: false }
    const zoom = 0.5 / Math.tan((camera.fov * Math.PI) / 360)
    const at = { x: 0.5 + ((right / ahead) * zoom) / RATIO, y: 0.5 - (up / ahead) * zoom }
    return { ...at, visible: at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= 1 }
  }

  /** Para onde vai, da câmera, o ponto da tela em (x, y), em frações dela: um vetor de tamanho 1. */
  ray(x: number, y: number): Vec {
    const { rotation, fov } = this.camera
    const tall = 2 * Math.tan((fov * Math.PI) / 360)
    const [dx, dy, dz] = apply(rotation, (x - 0.5) * tall * RATIO, 1, (0.5 - y) * tall)
    const length = Math.hypot(dx, dy, dz)
    return [dx / length, dy / length, dz / length]
  }

  /** Se um script escondeu a entidade: aqui ou no client que a move (game/mirror.ts). */
  hides(entity: ClientEntity): boolean {
    return hidden(entity)
  }

  /** Se um script escondeu um player, mesmo longe demais para este client conhecer o ped dele. */
  hidesPlayer(netId: number): boolean {
    return this.#playerOf(netId)?.posture?.hidden === true
  }

  /**
   * Quem a câmera mostra, do mais perto para o mais longe. Quem um script escondeu some na câmera do jogo, o player
   * também, como no jogo, e na livre; na de um script os peds vêm translúcidos, que podem ser o personagem da tela.
   */
  #actors(camera: Camera): ClientEntity[] {
    const far = (entity: ClientEntity) => Math.hypot(entity.x - camera.x, entity.y - camera.y, entity.z - camera.z)
    return [...this.#world.entities]
      .filter((entity) => {
        const type = entityTypeOf(entity.type)
        const reach = REACH[type]
        if (reach === undefined || entity.vehicle !== undefined || far(entity) > reach) return false
        if (this.hides(entity) && (type !== EntityType.ped || camera === this.#game || this.forced?.free)) return false
        // Os próprios braços se veem na mão, não onde o corpo está.
        if (this.#inside && camera === this.#game && entity === this.#world.playerPed) return true
        // De perto só um pedaço cabe na tela: vale qualquer altura do corpo. Um carro é maior que o ponto do meio dele.
        return type === EntityType.vehicle || [-0.9, -0.45, 0, 0.4, 0.66].some((up) => this.project(entity.x, entity.y, entity.z + up).visible)
      })
      .sort((a, b) => far(a) - far(b))
      .slice(0, CROWD)
  }

  describe() {
    if (this.#world.cameras.rendered === undefined && this.forced === undefined) this.#orbit()
    const { camera } = this
    const actors = this.#actors(camera)
    return {
      camera: { x: camera.x, y: camera.y, z: camera.z, m: camera.rotation, fov: camera.fov },
      /** Se é a câmera do jogo, que o mouse de quem testa gira. */
      game: camera === this.#game,
      floor: this.forced?.floor ?? this.#floor(camera, camera === this.#game ? undefined : actors[0]),
      actors: actors.map((entity) => (entityTypeOf(entity.type) === EntityType.vehicle ? this.#vehicle(entity) : this.#ped(entity))),
    }
  }

  /** O chão que se desenha por uma câmera que não é a do jogo nem segue ninguém (freecam.ts). */
  ground(camera: Camera): number {
    return this.#floor(camera, undefined)
  }

  #place(entity: ClientEntity) {
    const ped = this.#world.playerPed
    const [x, y, z] = this.#motion.place(entity)
    return {
      x,
      y,
      z,
      m: entity.rotation,
      model: entity.model >>> 0,
      alpha: Math.round((entity.alpha / 255) * 100) / 100,
      hidden: this.hides(entity),
      self: entity === ped,
      /** Se a câmera está dentro dele: do player só se veem a arma e os braços que a seguram, e do carro dele, nada. */
      ...(this.#inside && this.camera === this.#game && (entity === ped || entity === ped.vehicle) ? { inside: true } : {}),
    }
  }

  #vehicle(entity: ClientEntity) {
    const { parts } = entity
    const bike = ['BIKE', 'BICYCLE'].includes(vehicleModel(entity.model)?.kind ?? 'CAR')
    return {
      ...this.#place(entity),
      type: 'vehicle' as const,
      box: vehicleBox(entity.model) ?? [-1, -2.3, -0.6, 1, 2.3, 0.9],
      base: vehicleBase(entity.model) ?? -0.6,
      /** O modelo que uma resource traz, se dá para lê-lo. */
      shape: props.boxOf(entity.model) === undefined ? '' : props.nameOf(entity.model),
      bike,
      /** Quem vai na moto, do piloto para trás. Num carro ninguém aparece: os vidros são escuros. */
      riders: bike ? [...entity.occupants].sort(([a], [b]) => a - b).map(([, ped]) => this.#ped(ped)) : [],
      paint: parts.customPrimary,
      colour: parts.primaryColour,
      /** As cores dele, na ordem dos lugares que as partes do modelo citam, a partir do 1. */
      coats: [
        parts.customPrimary ?? rgbOf(parts.primaryColour), parts.customSecondary ?? rgbOf(parts.secondaryColour), rgbOf(parts.pearlescentColour),
        rgbOf(parts.wheelColour), [255, 255, 255], rgbOf(parts.interiorColour), rgbOf(parts.dashboardColour),
      ],
      doors: [...parts.openDoors],
    }
  }

  /** O corpo de um ped nos clipes que ele toca, se dá para os ler. O caído, o morto e quem dirige um carro não os mostram. */
  #pose(entity: ClientEntity): Pose | undefined {
    const now = this.#client.time()
    const last = this.#poses.get(entity)
    if (last?.at === now) return last.pose
    if (fallen(entity, now)) {
      this.#poses.delete(entity)
      return undefined
    }
    const playing: Playing[] = []
    for (const { dict, name, at, flags, rate } of Object.values(playingOf(entity, now))) {
      const clip = clips.of(dict, name)
      if (clip === undefined) continue
      const seconds = (at / 1000) * rate
      const looped = (flags & LOOPING) !== 0 && clip.seconds > 0
      playing.push({ clip, seconds: looped ? seconds % clip.seconds : seconds, upper: (flags & UPPER) !== 0 || entity.vehicle !== undefined, weight: Math.min(1, (at + 1) / BLEND) })
    }
    const ground = this.#ground(entity)
    if (ground.length > 0) {
      const before = this.#scripted.get(entity)
      if (playing.length > 0) this.#scripted.set(entity, { at: now, playing })
      else if (before !== undefined) {
        const left = 1 - (now - before.at) / BLEND
        if (left > 0) playing.push(...before.playing.map((old) => ({ ...old, weight: old.weight * left })))
        else this.#scripted.delete(entity)
      }
      playing.unshift(...ground)
    }
    let pose = poseOf(playing)
    // A tela põe quem vai numa moto pelo quadril.
    if (pose !== undefined && ground.length > 0 && entity.vehicle !== undefined) pose = { ...pose, parts: pose.parts.map((value, i) => (i % 7 > 3 ? value - pose!.parts[i % 7]! : value)) }
    // Quem para de tocar volta aos poucos ao que fazia.
    const stopped = pose === undefined ? last?.stopped ?? now : undefined
    const left = stopped === undefined ? 0 : 1 - (now - stopped) / BLEND
    if (pose === undefined && last !== undefined && left > 0) pose = { ...last.full, weight: Math.round(last.full.weight * left * 100) / 100 }
    if (pose === undefined) this.#poses.delete(entity)
    else this.#poses.set(entity, { at: now, pose, full: stopped === undefined ? pose : last!.full, stopped })
    return pose
  }

  /** Os clipes do jogo para o que o ped faz, por baixo dos que os scripts tocam. */
  #ground(entity: ClientEntity): Playing[] {
    const { vehicle } = entity
    const riding = vehicle && saddleOf(vehicle.model, entity.seat)
    // Num carro ninguém aparece.
    if (vehicle !== undefined && riding === undefined) return []
    const [x, y] = this.#motion.place(entity)
    const entering = this.entering(entity)
    return this.#gait.of(entity, this.#client.time(), {
      ...(this.armed(entity) as Partial<Doing>),
      at: [x, y],
      heading: headingOf(entity.rotation),
      speed: Math.abs(entity.speed),
      air: this.#motion.air(entity),
      crouched: crouched(entity),
      female: entity.model === FEMALE,
      clipset: styleOf(clipsetOf(entity)),
      ...(riding !== undefined && { riding }),
      ...(entering !== undefined && { entering: DOORS[entering + 1] ?? DOORS[0]! }),
    })
  }

  /** Onde está um osso de um ped, com o clipe que ele toca, ou uma parte de um veículo. */
  #joint(entity: ClientEntity, bone: number): Joint {
    const type = entityTypeOf(entity.type)
    if (type === EntityType.vehicle) return { at: placeOfPart(entity, bone), turn: IDENTITY }
    if (type !== EntityType.ped) return { at: [0, 0, 0], turn: IDENTITY }
    const { at, turn } = boneIn(this.#pose(entity), bone % INDEXED)
    // Muito script prende direto no 11816, sem GetPedBoneIndex: no jogo isso não é osso nenhum, e valem os eixos do ped.
    return { at, turn: bone >= INDEXED ? fromQuaternion(...turn) : IDENTITY }
  }

  /** As peças de um ped, com as que ele já vestiu no lugar das que não estão em arquivo. */
  #dressed(entity: ClientEntity): Dressed {
    const before = this.#wardrobe.get(entity)
    const mine = before?.model === entity.model ? before : { model: entity.model, kept: new Map() }
    if (mine !== before) this.#wardrobe.set(entity, mine)
    return clothes.wornBy(entity.model, entity.appearance, mine.kept)
  }

  #ped(entity: ClientEntity) {
    /** De qual player emulado é o ped: a roupa dele tem a cor do player até ele a trocar. */
    const owner = entity === this.#world.playerPed || entity.type === NetObjType.player ? this.#playerOf(entity.owner) : undefined
    /** Uma pessoa sem o modelo em arquivo aparece com o corpo do jogo que houver. */
    const lent = !clothes.has(entity.model) && !ANIMALS.has(entity.model >>> 0)
    return {
      ...this.#place(entity),
      type: 'ped' as const,
      dead: fallen(entity, this.#client.time()),
      ...this.#motion.step(entity),
      air: Math.round(this.#motion.air(entity) * 1000) / 1000,
      landing: Math.round(this.#motion.landing(entity) * 100) / 100,
      low: crouched(entity),
      ...playingOf(entity, this.#client.time()),
      pose: this.#pose(entity),
      ...this.armed(entity),
      female: entity.model === FEMALE,
      /** As peças que as resources trazem: no lugar das outras fica o boneco. */
      ...(lent ? { worn: clothes.lent(), lent } : this.#dressed(entity)),
      whole: !lent && !clothes.isFreemode(entity.model),
      /** A peça 15 é a de quem está sem camisa, nos dois corpos do jogo. */
      topless: entity.appearance.components.get(11)?.[0] === 15,
      player: owner?.number,
      /** Qual roupa ele veste, para a cor dela: a de um player conta as que ele já trocou. */
      outfit: owner === undefined ? hashString(`${entity.model} ${outfitOf(entity.appearance)}`) >>> 0 : this.#outfits.of(owner.number),
    }
  }

  /** A altura do chão que a câmera vê: a embaixo de quem está em cena, ou do player se ele está por perto. */
  #floor(camera: Camera, first: ClientEntity | undefined): number {
    // O chão sobe um degrau junto com a câmera.
    const under = (entity: ClientEntity) =>
      entityTypeOf(entity.type) === EntityType.ped ? this.#motion.place(entity)[2] - PED_HEIGHT - this.#motion.air(entity) - (entity === this.#world.playerPed && camera === this.#game ? this.#rung : 0) : entity.z + (vehicleBase(entity.model) ?? -0.6)
    if (first !== undefined) return under(first)
    const ped = this.#world.playerPed
    if (Math.hypot(ped.x - camera.x, ped.y - camera.y) < 400) return this.plane ?? under(ped.vehicle ?? ped)
    // Uma vista da cidade: a altura em que ficam quase todas as ruas dela.
    return Math.min(30, camera.z - 2)
  }

  #natives(client: ResourceManager): void {
    const set = setterOf(client)
    const cameras = this.#world.cameras
    const link = (handle: number, change: Link) => {
      const camera = cameras.get(handle)
      if (camera === undefined) return
      const next = { ...this.#links.get(camera), ...change }
      this.#links.set(camera, next)
      // Já: o script pode ler a rotação na linha seguinte.
      this.#follow(camera, next)
    }
    /** Um lugar preso a uma entidade, ou a um osso dela; `relative` gira junto com ela. */
    const near = (handle: number, bone: number, x: number, y: number, z: number, relative: boolean) => () => {
      const entity = this.#world.byHandle(handle)
      if (entity === undefined) return undefined
      const at = bone === 0 ? ([0, 0, 0] as const) : this.#joint(entity, bone).at
      const { rotation, vehicle } = entity
      // Os ossos de quem está num carro estão no banco dele.
      const [sx, sy, sz] = bone === 0 || vehicle === undefined ? [0, 0, 0] : placeOfSeat(vehicle, entity.seat)
      const [bx, by, bz] = apply(rotation, at[0] + sx, at[1] + sy, at[2] + sz)
      const [ox, oy, oz] = relative ? apply(rotation, x, y, z) : [x, y, z]
      return [entity.x + bx + ox, entity.y + by + oy, entity.z + bz + oz] as const
    }
    const OFFSET = 'float x, float y, float z, BOOL relative'
    set('PointCamAtCoord', 'void', 'Cam cam, float x, float y, float z', (cam: number, x: number, y: number, z: number) => link(cam, { at: () => [x, y, z] }))
    set('PointCamAtEntity', 'void', `Cam cam, Entity entity, ${OFFSET}`, (cam: number, entity: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { at: near(entity, 0, x, y, z, relative) }),
    )
    set('PointCamAtPedBone', 'void', `Cam cam, Ped ped, int bone, ${OFFSET}`, (cam: number, ped: number, bone: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { at: near(ped, bone, x, y, z, relative) }),
    )
    set('StopCamPointing', 'void', 'Cam cam', (cam: number) => link(cam, { at: undefined }))
    set('AttachCamToEntity', 'void', `Cam cam, Entity entity, ${OFFSET}`, (cam: number, entity: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { on: near(entity, 0, x, y, z, relative) }),
    )
    set('AttachCamToPedBone', 'void', `Cam cam, Ped ped, int bone, ${OFFSET}`, (cam: number, ped: number, bone: number, x: number, y: number, z: number, relative: boolean) =>
      link(cam, { on: near(ped, bone, x, y, z, relative) }),
    )
    set('DetachCam', 'void', 'Cam cam', (cam: number) => link(cam, { on: undefined }))
    // Quem põe a rotação à mão não quer mais que a câmera aponte sozinha.
    before(client, 'SetCamRot', (cam: number) => link(cam, { at: undefined }))

    const player = () => headingOf((this.#world.playerPed.vehicle ?? this.#world.playerPed).rotation)
    const views = { GetGameplayCam: () => this.#game, GetFinalRenderedCam: () => this.camera }
    for (const [name, camera] of Object.entries(views)) {
      set(`${name}Coord`, 'Vector3', '', () => vector([camera().x, camera().y, camera().z]))
      set(`${name}Rot`, 'Vector3', 'int order', (order: number) => vector(toEuler(camera().rotation, order)))
    }
    set('GetGameplayCamRelativeHeading', 'float', '', () => Math.fround(wrap(this.heading - player())))
    set('GetGameplayCamRelativePitch', 'float', '', () => Math.fround(this.#pitch))
    set('SetGameplayCamRelativeHeading', 'void', 'float heading', (heading: number) => {
      this.#heading = player() + heading
      this.#orbit()
    })
    set('SetGameplayCamRelativePitch', 'void', 'float angle, float scale', (angle: number) => this.look(0, this.#pitch - angle, 1))

    const bone = (handle: number, id: number, x = 0, y = 0, z = 0) => {
      return vector(near(handle, id, x, y, z, true)() ?? [0, 0, 0])
    }
    set('GetPedBoneIndex', 'int', 'Ped ped, int bone', (handle: number, id: number) => (this.#world.byHandle(handle) === undefined || !isBone(id) ? -1 : INDEXED + id))
    set('GetPedBoneCoords', 'Vector3', 'Ped ped, int bone, float x, float y, float z', bone)
    set('GetWorldPositionOfEntityBone', 'Vector3', 'Entity entity, int bone', (handle: number, id: number) => bone(handle, id))
    set('GetEntityBonePosition_2', 'Vector3', 'Entity entity, int bone', (handle: number, id: number) => bone(handle, id))
  }
}

const hidden = (entity: ClientEntity): boolean => !entity.visible || entity.alpha === 0
