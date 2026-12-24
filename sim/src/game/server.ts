import { randomBytes, scryptSync } from 'node:crypto'

import type { NativeContext, ResourceManager } from '../../engine/src/core/engine/index.ts'
import { DEFAULT_GAME_BUILD, parseGameBuild } from '../../engine/src/core/engine/constraints.ts'
import { type MsgpackObject, pack, type PackedValue, unpackObject } from '../../engine/src/core/engine/msgpack.ts'
import { entityOf } from '../../engine/src/core/engine/natives/entities.ts'
import { Blip, type BlipShape } from '../../engine/src/core/engine/world/blips.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { entityTypeOf, type SyncEntity } from '../../engine/src/core/engine/world/entity.ts'
import { fromSector } from '../../engine/src/core/engine/world/quantize.ts'
import type { NativePointer, ResultType } from '../../engine/src/core/natives/types.ts'
import { callerOf, contextSetterOf, quiet, vector } from '../natives.ts'

export interface Connected {
  readonly manager: ResourceManager
  readonly netId: number
}

/** Um blip que o servidor criou: cada client tem o seu, e quem entra depois também o recebe. */
interface Mark {
  readonly script: string
  readonly shape: (client: ResourceManager) => BlipShape | undefined
  readonly at: readonly number[]
  sprite: number
  readonly shown: Map<ResourceManager, Blip>
}

/** O que GetPlayerWeaponDamageModifier e parecidas dão enquanto ninguém muda. */
const NORMAL = 1

/**
 * As natives do servidor que o motor não tem. No FXServer elas leem o que o dono de cada entidade sincroniza; aqui o
 * mundo do dono está no mesmo processo, então a resposta sai da native igual do client dele.
 */
export class ServerNatives {
  readonly #server: ResourceManager
  readonly #clients: () => Iterable<Connected>
  readonly #marks = new Map<number, Mark>()

  constructor(server: ResourceManager, clients: () => Iterable<Connected>) {
    this.#server = server
    this.#clients = clients
    this.#shared()
    this.#entities()
    this.#players()
    this.#blips()
    this.#process()
  }

  /** Um client que entrou: recebe os blips que o servidor já tinha criado. */
  join(client: ResourceManager): void {
    for (const mark of this.#marks.values()) this.#show(client, mark)
  }

  /** A entidade de um handle do servidor no mundo de quem a tem: o dono, ou qualquer um que a veja. */
  #find(ctx: NativeContext, handle: number): { manager: ResourceManager; entity: ClientEntity } | undefined {
    const known = ctx.manager.gameState && entityOf(ctx, handle)
    if (known === undefined) return undefined
    let seen
    for (const { manager, netId } of this.#clients()) {
      const entity = manager.world!.byObjectId(known.objectId)
      if (entity === undefined) continue
      if (netId === known.owner?.netId) return { manager, entity }
      seen ??= { manager, entity }
    }
    return seen
  }

  #player(id: unknown): Connected | undefined {
    for (const client of this.#clients()) if (client.netId === Number(id)) return client
    return undefined
  }

  /** O handle no servidor de uma entidade que um client conhece por `handle`. */
  #back(ctx: NativeContext, client: ResourceManager, handle: number): number {
    const id = client.world!.byHandle(handle)?.objectId
    const state = ctx.manager.gameState!
    for (const entity of state.entities) if (entity.objectId === id) return state.handleOf(entity)
    return 0
  }

  /** As que o client também tem. `A=B` é a A do servidor, que no client se chama B. */
  #shared(): void {
    const set = contextSetterOf(this.#server)
    const share = (result: ResultType, params: string, names: string) => {
      const ofPlayer = params.startsWith('char*')
      for (const pair of names.split(' ')) {
        const [name, same = name] = pair.split('=') as [string, string?]
        set(name, result, params, (ctx: NativeContext, subject: number | string, ...rest: unknown[]) => {
          const found = ofPlayer ? this.#player(subject) : this.#find(ctx, subject as number)
          if (found === undefined) return undefined
          const { manager } = found
          const value = callerOf(manager, same!)({ manager } as NativeContext, 'entity' in found ? (found.entity as ClientEntity).handle : 0, ...rest)
          return result === 'Entity' ? this.#back(ctx, manager, value as number) : value
        })
      }
    }
    const VEHICLE = 'Vehicle vehicle'
    share('float', VEHICLE, 'GetVehicleBodyHealth GetVehicleEngineHealth GetVehiclePetrolTankHealth GetVehicleDirtLevel GetVehicleSteeringAngle')
    share('int', VEHICLE, 'GetVehicleDoorLockStatus GetVehicleDoorsLockedForPlayer GetVehicleHeadlightsColour=GetVehicleXenonLightsColor GetVehicleLivery GetVehicleRoofLivery GetVehicleWheelType GetVehicleWindowTint')
    share('BOOL', VEHICLE, 'GetIsVehicleEngineRunning GetIsHeliEngineRunning=GetIsVehicleEngineRunning GetIsVehiclePrimaryColourCustom GetIsVehicleSecondaryColourCustom GetVehicleHandbrake IsVehicleSirenOn')
    share('void', `${VEHICLE}, int* first, int* second`, 'GetVehicleColours GetVehicleExtraColours')
    share('void', `${VEHICLE}, int* r, int* g, int* b`, 'GetVehicleCustomPrimaryColour GetVehicleCustomSecondaryColour GetVehicleNeonColour=GetVehicleNeonLightsColour GetVehicleTyreSmokeColor')
    share('void', `${VEHICLE}, int* colour`, 'GetVehicleDashboardColour=GetVehicleDashboardColor GetVehicleInteriorColour=GetVehicleInteriorColor')
    share('BOOL', `${VEHICLE}, BOOL* lights, BOOL* beams`, 'GetVehicleLightsState')
    share('BOOL', `${VEHICLE}, int index`, 'IsVehicleExtraTurnedOn IsVehicleWindowIntact GetVehicleNeonEnabled=IsVehicleNeonLightEnabled')
    share('BOOL', `${VEHICLE}, int wheel, BOOL completely`, 'IsVehicleTyreBurst')

    share('float', 'Entity entity', 'GetEntitySpeed GetPedDesiredHeading=GetEntityHeading')
    share('Vector3', 'Entity entity', 'GetEntityVelocity')
    share('Entity', 'Entity entity', 'GetEntityAttachedTo GetPedSourceOfDeath GetPedSourceOfDamage=GetPedSourceOfDeath')
    share('BOOL', 'Entity entity', 'GetEntityCollisionDisabled IsEntityPositionFrozen IsEntityVisible IsPedAPlayer IsPedHandcuffed=IsPedCuffed IsPedRagdoll GetPedStealthMovement')
    share('Hash', 'Ped ped', 'GetPedCauseOfDeath GetPedRelationshipGroupHash')
    share('int', 'Ped ped', 'GetPedMaxHealth')

    share('int', 'char* player', 'GetPlayerWantedLevel GetPlayerMaxArmour')
    share('BOOL', 'char* player', 'GetPlayerInvincible')
  }

  #entities(): void {
    const set = contextSetterOf(this.#server)
    // De 0, fechada, a 7, toda aberta.
    set('GetVehicleDoorStatus', 'int', 'Vehicle vehicle, int door', (ctx, vehicle, door) => (this.#find(ctx, vehicle)?.entity.parts.openDoors.has(door) ? 7 : 0))
    set('HasEntityBeenMarkedAsNoLongerNeeded', 'BOOL', 'Vehicle vehicle', (ctx, vehicle) => {
      const found = this.#find(ctx, vehicle)
      return found !== undefined && found.entity.script === undefined
    })
    const healths = 'GetHeliBodyHealth GetHeliEngineHealth GetHeliGasTankHealth GetHeliMainRotorHealth GetHeliRearRotorHealth GetHeliTailRotorHealth'
    for (const name of healths.split(' ')) set(name, 'int', 'Vehicle heli', (ctx, heli) => (this.#find(ctx, heli) === undefined ? 0 : 1000))
    for (const name of ['Main', 'Rear', 'Tail']) set(`GetHeli${name}RotorDamageScale`, 'float', 'Vehicle heli', () => NORMAL)

    set('GetEntitiesInRadius', 'object', 'float x, float y, float z, float radius, int type, BOOL sort, object models', (ctx: NativeContext, x: number, y: number, z: number, radius: number, type: number, sort: boolean, models: Uint8Array | null) => {
      const wanted = new Set(numbers(models === null || models.length === 0 ? null : unpackObject(models)))
      const state = ctx.manager.gameState
      const near = [...(state?.entities ?? [])].flatMap((entity) => {
        const [ex, ey, ez] = fromSector(entity.state.position)
        const far = Math.hypot(ex - x, ey - y, ez - z)
        return entity.valid && entityTypeOf(entity.type) === type && far <= radius && (wanted.size === 0 || wanted.has(entity.state.model >>> 0)) ? [{ entity, far }] : []
      })
      if (sort) near.sort((a, b) => a.far - b.far)
      return pack(near.map(({ entity }) => state!.handleOf(entity)))
    })

    // O que o servidor guarda de cada entidade, sem perguntar a ninguém.
    const own = (setter: string, getter: string, type: 'int' | 'BOOL', initial: unknown) => {
      const values = new WeakMap<SyncEntity, unknown>()
      set(setter, 'void', `Entity entity, ${type} value`, (ctx, handle, value) => {
        const entity = ctx.manager.gameState && entityOf(ctx, handle)
        if (entity !== undefined) values.set(entity, value)
      })
      set(getter, type, 'Entity entity', (ctx, handle) => {
        const entity = ctx.manager.gameState && entityOf(ctx, handle)
        return entity === undefined || !values.has(entity) ? initial : values.get(entity)
      })
    }
    own('SetEntityOrphanMode', 'GetEntityOrphanMode', 'int', 0)
    own('SetEntityRemoteSyncedScenesAllowed', 'GetEntityRemoteSyncedScenesAllowed', 'BOOL', true)
  }

  #players(): void {
    const set = contextSetterOf(this.#server)
    const world = (id: unknown) => this.#player(id)?.manager.world
    const ask = (id: unknown, name: string, ...args: unknown[]) => {
      const manager = this.#player(id)?.manager
      return manager && callerOf(manager, name)({ manager } as NativeContext, ...args)
    }
    const PLAYER = 'char* player'
    set('GetPlayerMaxHealth', 'int', PLAYER, (_ctx, id) => world(id)?.playerPed.maxHealth ?? 0)
    set('GetPlayerFocusPos', 'Vector3', PLAYER, (_ctx, id) => {
      const ped = world(id)?.playerPed
      return vector(ped === undefined ? [0, 0, 0] : [ped.x, ped.y, ped.z])
    })
    // Em radianos, ao contrário da do client.
    set('GetPlayerCameraRotation', 'Vector3', PLAYER, (_ctx, id) => {
      const turn = ask(id, 'GetGameplayCamRot', 2) as { x: number; y: number; z: number } | undefined
      return vector(turn === undefined ? [0, 0, 0] : [turn.x, turn.y, turn.z].map((degrees) => (degrees * Math.PI) / 180))
    })
    for (const name of ['GetPlayerMeleeWeaponDamageModifier', 'GetPlayerWeaponDamageModifier', 'GetPlayerWeaponDefenseModifier', 'GetPlayerWeaponDefenseModifier_2', 'GetAirDragMultiplierForPlayersVehicle']) {
      set(name, 'float', PLAYER, () => NORMAL)
    }
    set('GetPlayerTeam', 'int', PLAYER, () => -1)
    set('GetHostId', 'char*', '', (ctx: NativeContext) => {
      const [first] = [...(ctx.manager.session?.players ?? [])].filter(({ state }) => state === 'joined')
      return first === undefined ? null : String(first.netId)
    })
    const drop = callerOf(this.#server, 'DropPlayer')
    set('TempBanPlayer', 'void', `${PLAYER}, char* reason`, (ctx, id, reason) => void drop(ctx, id, reason))

    const muted = new Set<number>()
    set('MumbleSetPlayerMuted', 'void', 'int player, BOOL on', (_ctx, id, on) => void (on ? muted.add(id) : muted.delete(id)))
    set('MumbleIsPlayerMuted', 'BOOL', 'int player', (_ctx, id) => muted.has(id))
  }

  #show(client: ResourceManager, { shape, at, script, sprite, shown }: Mark): void {
    const place = shape(client)
    if (place === undefined) return
    const [x = 0, y = 0, z = 0] = at
    const blip = Object.assign(new Blip(place, script, sprite || undefined), { x, y, z })
    client.world!.blips.add(blip)
    shown.set(client, blip)
  }

  #blips(): void {
    const set = contextSetterOf(this.#server)
    let last = 0
    const mark = (ctx: NativeContext, shape: Mark['shape'], at: readonly number[] = []) => {
      const made: Mark = { script: ctx.resource.name, shape, at, sprite: 0, shown: new Map() }
      this.#marks.set(++last, made)
      for (const { manager } of this.#clients()) this.#show(manager, made)
      return last
    }
    const AT = 'float x, float y, float z'
    set('AddBlipForCoord', 'int', AT, (ctx, ...at) => mark(ctx, () => ({ kind: 'coord' }), at))
    set('AddBlipForRadius', 'int', `${AT}, float radius`, (ctx, x, y, z, radius) => mark(ctx, () => ({ kind: 'radius', radius }), [x, y, z]))
    set('AddBlipForArea', 'int', `${AT}, float width, float height`, (ctx, x, y, z, width, height) => mark(ctx, () => ({ kind: 'area', width, height }), [x, y, z]))
    set('AddBlipForEntity', 'int', 'Entity entity', (ctx, handle) => {
      const id = ctx.manager.gameState && entityOf(ctx, handle)?.objectId
      return mark(ctx, ({ world }) => {
        const entity = id === undefined ? undefined : world!.byObjectId(id)
        return entity && { kind: 'entity', entity }
      })
    })
    set('SetBlipSprite', 'void', 'Blip blip, int sprite', (_ctx, id, sprite) => {
      const found = this.#marks.get(id)
      if (found === undefined) return
      found.sprite = sprite
      for (const blip of found.shown.values()) blip.sprite = sprite
    })
    set('GetBlipSprite', 'int', 'Blip blip', (_ctx, id) => this.#marks.get(id)?.sprite || (this.#marks.has(id) ? 1 : 0))
    set('RemoveBlip', 'void', 'Blip* blip', (_ctx, pointer: NativePointer<number>) => {
      const id = pointer.get()
      for (const [client, blip] of this.#marks.get(id)?.shown ?? []) client.world!.blips.remove(blip)
      this.#marks.delete(id)
    })
  }

  /** O processo do servidor: a build do jogo, senhas, pedidos HTTP e o que só existe num FXServer. */
  #process(): void {
    const set = contextSetterOf(this.#server)
    set('GetGameBuildNumber', 'int', '', (ctx: NativeContext) => parseGameBuild(ctx.manager.console.variables.find('sv_enforceGameBuild')?.value ?? '') || DEFAULT_GAME_BUILD)

    // O FXServer usa bcrypt, que o Node não tem: o hash daqui só serve para o próprio simulador.
    const digest = (password: string, salt: string) => scryptSync(password, salt, 24).toString('base64url')
    set('GetPasswordHash', 'char*', 'char* password', (_ctx, password: string | null) => {
      const salt = randomBytes(12).toString('base64url')
      return `sim$${salt}$${digest(password ?? '', salt)}`
    })
    set('VerifyPasswordHash', 'BOOL', 'char* password, char* hash', (ctx: NativeContext, password: string | null, hash: string | null) => {
      const [kind, salt = '', made] = (hash ?? '').split('$')
      if (kind === 'sim') return digest(password ?? '', salt) === made
      ctx.diagnose('VerifyPasswordHash: o simulador só confere os hashes que ele mesmo fez com GetPasswordHash; os do FXServer são bcrypt.')
      return false
    })

    const request = callerOf(this.#server, 'PerformHttpRequestInternalEx')
    set('PerformHttpRequestInternal', 'int', 'buffer data, int length', (ctx, data: Uint8Array | null) => request(ctx, pack(JSON.parse(new TextDecoder().decode(data ?? new Uint8Array()) || '{}') as PackedValue)))
    set('RegisterResourceAsset', 'char*', 'char* resource, char* file', (_ctx, resource, file) => `nui://${resource}/${file}`)
    set('PrintStructuredTrace', 'void', 'char* json', (ctx: NativeContext, json: string | null) => ctx.trace(`${json ?? ''}\n`))

    // Loja, trens, aviões, perseguição e profiler: não existem aqui, e falso ou zero é a resposta certa.
    quiet(this.#server, `
      CanPlayerStartCommerceSession DoesPlayerOwnSku DoesPlayerOwnSkuExt IsPlayerCommerceInfoLoaded IsPlayerCommerceInfoLoadedExt LoadPlayerCommerceData LoadPlayerCommerceDataExt
      RequestPlayerCommerceSession DeleteTrain DoesTrainStopAtStations GetTrainBackwardCarriage GetTrainCarriageEngine GetTrainCarriageIndex GetTrainCruiseSpeed GetTrainDirection
      GetTrainForwardCarriage GetTrainState GetTrainTrackIndex IsTrainCaboose DoesBoatSinkWhenWrecked IsBoatAnchoredAndFrozen IsBoatWrecked GetEntityRotationVelocity
      GetHeliDisableExplodeFromBodyDamage GetHeliPitchControl GetHeliRollControl GetHeliThrottleControl GetHeliYawControl IsHeliTailBoomBreakable IsHeliTailBoomBroken GetLandingGearState
      GetThrusterSideRcsThrottle GetThrusterThrottle GetVehicleFlightNozzlePosition GetVehicleHomingLockonState GetVehicleLockOnTarget GetVehicleHornType GetVehicleRadioStationIndex
      GetVehicleTotalRepairs HasVehicleBeenDamagedByBullets HasVehicleBeenOwnedByPlayer IsVehicleEngineStarting GetMount IsPedOnMount GetPedScriptTaskCommand GetPedScriptTaskStage
      GetPedSpecificTaskType IsFlashLightOn IsPedStrafing IsPedUsingActionMode GetPlayerFakeWantedLevel GetPlayerPeerStatistics GetPlayerTimeInPursuit GetPlayerWantedCentrePosition
      IsPlayerEvadingWantedLevel IsPlayerInFreeCamMode IsPlayerUsingSuperJump MumbleCreateChannel NetworkGetVoiceProximityOverrideForPlayer ProfilerEnterScope ProfilerExitScope
      ProfilerIsRecording RegisterResourceBuildTaskFactory SetEntityDistanceCullingRadius SetEntityIgnoreRequestControlFilter SetPlayerCullingRadius FlagServerAsPrivate
    `)
  }
}

/** Os hashes de uma lista que um script mandou, de Lua ou de JavaScript. */
function numbers(value: MsgpackObject | null): number[] {
  if (value === null || typeof value !== 'object') return typeof value === 'number' ? [value >>> 0] : []
  return Object.values(value as object).flatMap((item) => numbers(item as MsgpackObject))
}
