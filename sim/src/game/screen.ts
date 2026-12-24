import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import { hashString } from '../../engine/src/core/natives/index.ts'
import type { LuaVector } from '../../engine/src/core/lua/index.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import { before, callerOf, contextSetterOf, kept, quiet, setterOf, vector } from '../natives.ts'
import type { Scene } from '../scene.ts'

/** A altura e a largura média de uma letra do jogo com escala 1, em frações da tela: as que a janela desenha. */
const LETTER = { height: 0.055, width: 0.0125 }

/**
 * As natives do que se vê e se ouve no jogo. Nada disto aparece aqui, mas os scripts criam, perguntam se existe e
 * apagam: cada coisa tem um identificador, e o estado dela é o que o script pôs.
 */
export function screen(client: ResourceManager, scene: Scene): void {
  const set = setterOf(client)
  const withContext = contextSetterOf(client)
  const world = client.world!
  const now = () => client.time()
  let last = 0
  /** O que os scripts criaram de um tipo, pelo identificador, e a entidade em que está, se está em uma. */
  const made = () => new Map<number, number>()
  const add = (things: Map<number, number>, on = 0) => {
    things.set(++last, on)
    return last
  }

  // Partículas.
  const effects = made()
  const [PLACE, SCALE] = ['float x, float y, float z, float rx, float ry, float rz', 'float scale, BOOL fx, BOOL fy, BOOL fz']
  for (const net of ['', 'Networked']) {
    const start = `Start${net}ParticleFx`
    if (net === '') set(`${start}LoopedAtCoord`, 'int', `char* name, ${PLACE}, ${SCALE}, BOOL p11`, () => add(effects))
    set(`${start}LoopedOnEntity`, 'int', `char* name, Entity entity, ${PLACE}, ${SCALE}`, (_name: string, entity: number) => add(effects, entity))
    set(`${start}LoopedOnEntityBone`, 'int', `char* name, Entity entity, ${PLACE}, int bone, ${SCALE}`, (_name: string, entity: number) => add(effects, entity))
    set(`${start}NonLoopedAtCoord`, 'BOOL', `char* name, ${PLACE}, ${SCALE}`, () => true)
    set(`${start}NonLoopedOnEntity`, 'BOOL', `char* name, Entity entity, ${PLACE}, ${SCALE}`, () => true)
  }
  set('StartParticleFxLoopedOnPedBone', 'int', `char* name, Ped ped, ${PLACE}, int bone, ${SCALE}`, (_name: string, ped: number) => add(effects, ped))
  for (const name of ['StopParticleFxLooped', 'RemoveParticleFx']) set(name, 'void', 'int effect, BOOL p1', (effect: number) => void effects.delete(effect))
  set('RemoveParticleFxFromEntity', 'void', 'Entity entity', (entity: number) => {
    for (const [effect, on] of effects) if (on === entity) effects.delete(effect)
  })
  set('DoesParticleFxLoopedExist', 'BOOL', 'int effect', (effect: number) => effects.has(effect) && (effects.get(effect) === 0 || world.byHandle(effects.get(effect)!) !== undefined))

  // Marcas, cordas, minimapas e texturas.
  const [decals, ropes, overlays] = [made(), made(), made()]
  set('AddDecal', 'int', 'int type, float x, float y, float z, float p4, float p5, float p6, float p7, float p8, float p9, float w, float h, float r, float g, float b, float a, float time, BOOL p17, BOOL p18, BOOL p19', () => add(decals))
  set('IsDecalAlive', 'BOOL', 'int decal', (decal: number) => decals.has(decal))
  set('RemoveDecal', 'void', 'int decal', (decal: number) => void decals.delete(decal))
  set('AddRope', 'int', 'float x, float y, float z, float rx, float ry, float rz, float length, int type, float most, float least, float speed, BOOL p11, BOOL p12, BOOL rigid, float p14, BOOL breaks, int* p16', () => add(ropes))
  set('DoesRopeExist', 'BOOL', 'int* rope', (rope: NativePointer<number>) => ropes.has(rope.get()))
  set('DeleteRope', 'void', 'int* rope', (rope: NativePointer<number>) => void ropes.delete(rope.get()))
  set('AddMinimapOverlay', 'int', 'char* name', () => add(overlays))
  set('HasMinimapOverlayLoaded', 'BOOL', 'int overlay', (overlay: number) => overlays.has(overlay))
  const textures = made()
  set('CreateRuntimeTxd', 'long', 'char* name', () => add(textures))
  set('CreateRuntimeTexture', 'long', 'long dict, char* name, int width, int height', () => add(textures))
  set('CreateRuntimeTextureFromImage', 'long', 'long dict, char* name, char* file', () => add(textures))
  set('CreateRuntimeTextureFromDuiHandle', 'long', 'long dict, char* name, char* dui', () => add(textures))
  // É o que o jogo dá para uma textura que ele não tem.
  set('GetTextureResolution', 'Vector3', 'char* dict, char* name', () => vector([4, 4, 0]))

  // Som: nada toca, então tudo já acabou.
  set('GetSoundId', 'int', '', () => ++last)
  set('HasSoundFinished', 'BOOL', 'int sound', () => true)
  set('LoadStream', 'BOOL', 'char* name, char* set', () => true)
  const audio = new Set<string>()
  const lower = (name: string | null) => (name ?? '').toLowerCase()
  before(client, 'StartAudioScene', (name: string | null) => void audio.add(lower(name)))
  set('IsAudioSceneActive', 'BOOL', 'char* name', (name: string | null) => audio.has(lower(name)))
  set('StopAudioScene', 'void', 'char* name', (name: string | null) => void audio.delete(lower(name)))
  set('StopAudioScenes', 'void', '', () => audio.clear())

  // Efeitos de tela.
  const showing = new Map<string, number>()
  set('AnimpostfxPlay', 'void', 'char* name, int time, BOOL looped', (name: string | null, time: number, looped: boolean) => void showing.set(lower(name), looped || time <= 0 ? Infinity : now() + time))
  set('AnimpostfxStop', 'void', 'char* name', (name: string | null) => void showing.delete(lower(name)))
  set('AnimpostfxStopAll', 'void', '', () => showing.clear())
  set('AnimpostfxIsRunning', 'BOOL', 'char* name', (name: string | null) => (showing.get(lower(name)) ?? 0) > now())
  // O número de cada filtro não é o do jogo, mas é o mesmo para o mesmo nome.
  const filter = (name: string | null) => hashString(lower(name)) & 0x3ff
  for (const extra of ['', 'Extra']) {
    let index = -1
    set(`Set${extra}TimecycleModifier`, 'void', 'char* name', (name: string | null) => void (index = filter(name)))
    set(`Clear${extra}TimecycleModifier`, 'void', '', () => void (index = -1))
    set(`Get${extra}TimecycleModifierIndex`, 'int', '', () => index)
  }
  set('GetTimecycleModifierIndexByName', 'int', 'char* name', filter)
  let shaking = false
  set('ShakeGameplayCam', 'void', 'char* name, float strength', () => void (shaking = true))
  set('StopGameplayCamShaking', 'void', 'BOOL now', () => void (shaking = false))
  set('IsGameplayCamShaking', 'BOOL', '', () => shaking)
  const vision = { Nightvision: false, Seethrough: false }
  for (const name of ['Nightvision', 'Seethrough'] as const) set(`Set${name}`, 'void', 'BOOL on', (on: boolean) => void (vision[name] = on))

  // HUD, radar e textos.
  let [radar, hud] = [true, true]
  set('DisplayRadar', 'void', 'BOOL on', (on: boolean) => void (radar = on))
  set('DisplayHud', 'void', 'BOOL on', (on: boolean) => void (hud = on))
  set('IsRadarHidden', 'BOOL', '', () => !radar)
  set('IsHudHidden', 'BOOL', '', () => !hud)
  set('IsMinimapRendering', 'BOOL', '', () => radar)
  set('IsRadarPreferenceSwitchedOn', 'BOOL', '', () => true)
  set('IsHudPreferenceSwitchedOn', 'BOOL', '', () => true)
  set('GetScreenResolution', 'void', 'int* width, int* height', (width: NativePointer<number>, height: NativePointer<number>) => {
    // A do jogo é sempre esta, seja qual for a da janela.
    width.set(1280)
    height.set(720)
  })
  set('GetSafeZoneSize', 'float', '', () => 1)
  set('GetRenderedCharacterHeight', 'float', 'float scale, int font', (scale: number) => scale * LETTER.height)
  let scale = 0.5
  const { text } = world
  before(client, 'SetTextScale', (size: number, height: number) => void (scale = height || size))
  for (const name of ['BeginTextCommandGetWidth', 'BeginTextCommandLineCount']) set(name, 'void', 'char* label', (label: string | null) => text.begin(label ?? ''))
  set('EndTextCommandGetWidth', 'float', 'BOOL font', () => Math.fround(text.end().replace(/~[^~\s]{1,40}~/g, '').length * scale * LETTER.width))
  set('RequestAdditionalText', 'void', 'char* name, int slot', () => {})
  set('HasThisAdditionalTextLoaded', 'BOOL', 'char* name, int slot', () => true)
  set('HasAdditionalTextLoaded', 'BOOL', 'int slot', () => true)
  const fonts = new Map<string, number>()
  set('RegisterFontId', 'int', 'char* name', (name: string | null) => {
    if (!fonts.has(lower(name))) fonts.set(lower(name), 10 + fonts.size)
    return fonts.get(lower(name))!
  })
  const movie = callerOf(client, 'RequestScaleformMovie')
  for (const name of ['RequestScaleformMovieWithIgnoreSuperWidescreen', 'RequestScaleformMovieInteractive', 'RequestScaleformMovieSkipRenderWhilePaused']) {
    if (client.natives.byName(name) !== undefined) withContext(name, 'int', 'char* name', (ctx, file) => movie(ctx, file))
  }
  for (const name of ['BeginScaleformMovieMethod', 'BeginScaleformMovieMethodOnFrontend', 'BeginScaleformMovieMethodOnFrontendHeader']) {
    set(name, 'BOOL', name.endsWith('Method') ? 'int movie, char* method' : 'char* method', () => true)
  }
  set('IsScaleformMovieMethodReturnValueReady', 'BOOL', 'int value', () => true)

  // Câmera e carregamento.
  const views = new Map<number, number>()
  const VIEW = { ped: 0, vehicle: 1 }
  const view = (context: number) => views.get(context) ?? 1
  set('GetCamViewModeForContext', 'int', 'int context', view)
  set('SetCamViewModeForContext', 'void', 'int context, int mode', (context: number, mode: number) => void views.set(context, mode))
  set('GetFollowPedCamViewMode', 'int', '', () => view(VIEW.ped))
  set('SetFollowPedCamViewMode', 'void', 'int mode', (mode: number) => void views.set(VIEW.ped, mode))
  set('GetFollowVehicleCamViewMode', 'int', '', () => view(VIEW.vehicle))
  set('SetFollowVehicleCamViewMode', 'void', 'int mode', (mode: number) => void views.set(VIEW.vehicle, mode))
  set('GetCamActiveViewModeContext', 'int', '', () => (world.playerPed.vehicle === undefined ? VIEW.ped : VIEW.vehicle))
  set('GetFinalRenderedCamFov', 'float', '', () => scene.camera.fov)
  let loading = false
  const SPHERE = 'float x, float y, float z, float radius, int flags'
  set('NewLoadSceneStart', 'BOOL', 'float x, float y, float z, float dx, float dy, float dz, float radius, int flags', () => (loading = true))
  set('NewLoadSceneStartSphere', 'BOOL', SPHERE, () => (loading = true))
  set('NewLoadSceneStop', 'void', '', () => void (loading = false))
  set('IsNewLoadSceneActive', 'BOOL', '', () => loading)
  set('IsNewLoadSceneLoaded', 'BOOL', '', () => loading)
  let focus = 0
  set('SetFocusEntity', 'void', 'Entity entity', (entity: number) => void (focus = entity))
  set('SetFocusPosAndVel', 'void', 'float x, float y, float z, float dx, float dy, float dz', () => void (focus = 0))
  set('ClearFocus', 'void', '', () => void (focus = 0))
  set('IsEntityFocus', 'BOOL', 'Entity entity', (entity: number) => (focus || world.playerPed.handle) === entity)

  // Hora.
  const time = callerOf(client, 'GetNetworkTime')
  withContext('GetNetworkTimeAccurate', 'int', '', (ctx) => time(ctx))
  set('GetCloudTimeAsInt', 'int', '', () => Math.floor(Date.now() / 1000))
  set('GetClockDayOfWeek', 'int', '', () => new Date().getDay())
  set('GetClockMonth', 'int', '', () => new Date().getMonth())
  if (client.natives.byName('GetClockDayOfMonth')) set('GetClockDayOfMonth', 'int', '', () => new Date().getDate())
  if (client.natives.byName('GetClockYear')) set('GetClockYear', 'int', '', () => new Date().getFullYear())

  // Coisas no chão que se pegam: ninguém as pega aqui, mas elas existem.
  const create = callerOf(client, 'CreateObject')
  const pickup = (at: number) => (ctx: never, kind: number, x: number, y: number, z: number, ...rest: number[]) => {
    const handle = create(ctx, rest[at] || hashString('prop_money_bag_01'), x, y, z, false, false, false) as number
    kept.set(world.byHandle(handle), 'pickup', kind >>> 0)
    return handle
  }
  withContext('CreateAmbientPickup', 'Object', 'Hash pickup, float x, float y, float z, int flags, int value, Hash model, BOOL p7, BOOL p8', pickup(2))
  withContext('CreatePickup', 'Pickup', 'Hash pickup, float x, float y, float z, int flags, int value, BOOL p6, Hash model', pickup(3))
  const picked = (handle: number) => kept.get(world.byHandle(handle), 'pickup', 0)
  set('DoesPickupExist', 'BOOL', 'Pickup pickup', (handle: number) => picked(handle) !== 0)
  const discard = (test: (handle: number) => boolean) => {
    for (const entity of [...world.entities]) if (picked(entity.handle) !== 0 && test(entity.handle)) world.remove(entity)
  }
  set('RemovePickup', 'void', 'Pickup pickup', (handle: number) => discard((other) => other === handle))
  set('RemoveAllPickupsOfType', 'void', 'Hash pickup', (kind: number) => discard((other) => picked(other) === kind >>> 0))

  // As ruas do GTA não estão aqui: o lugar que o script pergunta serve, como o chão dele.
  const node = (at: number) => (x: number, y: number, z: number, ...rest: unknown[]) => {
    if (!warned) client.output.diagnose('ruas', 'O simulador não tem as ruas do GTA: GetClosestVehicleNode e parecidas devolvem o próprio lugar que o script pergunta.')
    warned = true
    ;(rest[at] as NativePointer<LuaVector>).set(vector([x, y, z]))
    return true
  }
  let warned = false
  const FROM = 'float x, float y, float z'
  set('GetClosestVehicleNode', 'BOOL', `${FROM}, Vector3* at, int type, float p5, float p6`, node(0))
  set('GetClosestVehicleNodeWithHeading', 'BOOL', `${FROM}, Vector3* at, float* heading, int type, float p6, float p7`, node(0))
  set('GetNthClosestVehicleNode', 'BOOL', `${FROM}, int nth, Vector3* at, int type, float p6, float p7`, node(1))
  set('GetNthClosestVehicleNodeWithHeading', 'BOOL', `${FROM}, int nth, Vector3* at, float* heading, int* lanes, int type, float p8, float p9`, node(1))
  set('GetSafeCoordForPed', 'BOOL', `${FROM}, BOOL ground, Vector3* at, int flags`, node(1))

  quiet(client, `
    SetFocusArea SendDuiMessage SetDuiUrl SendDuiMouseMove SendDuiMouseUp SendDuiMouseDown SendDuiMouseWheel SetRuntimeTexturePixel CommitRuntimeTexture SetStaticEmitterEnabled
    LinkStaticEmitterToEntity SetEmitterRadioStation SetAmbientZoneListStatePersistent ReleaseScriptAudioBank IsStreamPlaying ReplaceHudColourWithRgba ClearAllHelpMessages
    ClearHelp ClearBrief ClearPrints ClearSmallPrints SetFloatingHelpTextWorldPosition SetFloatingHelpTextStyle SetDeepOceanScaler SetCamNearClip SetCamFarClip SetCamAffectsAiming
    SetCamShakeAmplitude SetGameplayCamShakeAmplitude DisableFirstPersonCamThisFrame SetGameplayCoordHint SetCinematicModeActive ShowCursorThisFrame SetMouseCursorActiveThisFrame
    SetCursorSprite EnterCursorMode LeaveCursorMode SetRadarAsExteriorThisFrame SetRadarAsInteriorThisFrame SetBlipSecondaryColour SetPoliceRadarBlips DisableScreenblurFade
    ClearGpsMultiRoute StartGpsMultiRoute AddPointToGpsMultiRoute SetGpsMultiRouteRender ClearGpsCustomRoute SetGpsCustomRouteRender ClearGpsFlags SetScaleformFitRendertarget
    SetTvChannel SetTvChannelPlaylist SetTvAudioFrontend SetTvVolume RegisterFontFile ForceLightningFlash DisableVehicleDistantlights ClearReplayStats SetRandomEventFlag
    SetRandomBoats SetRandomTrains SwitchTrainTrack SetTrainTrackSpawnFrequency SetAllVehicleGeneratorsActiveInArea AddScenarioBlockingArea RemoveScenarioBlockingArea
    SetIslandHopperEnabled SetAiGlobalPathNodesType LoadGlobalWaterType DisableInterior UnpinInterior ClearAdditionalText CancelCurrentPoliceReport CreateModelHideExcludingScriptObjects
    OnEnterMp SetInstancePriorityMode MumbleSetActive OnesyncEnableRemoteAttachmentSanitization
  `)
}
