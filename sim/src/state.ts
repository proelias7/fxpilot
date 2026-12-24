import type { NativeContext, ResourceManager } from '../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../engine/src/core/engine/world/client.ts'
import { hashString } from '../engine/src/core/natives/index.ts'
import { setterOf } from './natives.ts'

/** Veículos que IsPedInAnyPoliceVehicle reconhece no jogo. */
const POLICE = new Set(
  ['police', 'police2', 'police3', 'police4', 'police5', 'policeb', 'policeold1', 'policeold2', 'policet', 'polmav', 'pranger', 'predator', 'riot', 'riot2', 'sheriff', 'sheriff2', 'fbi', 'fbi2'].map(
    (name) => hashString(name) >>> 0,
  ),
)
const DECOR = { float: 1, bool: 2, int: 3, time: 5 } as const

/** Natives que guardam um estado que os scripts leem de volta, e que o motor ainda não tem. */
export function missing(client: ResourceManager): void {
  const set = setterOf(client)
  const world = client.world!
  const entity = (handle: number) => world.byHandle(handle)

  // Procurado: não há polícia aqui, então o nível é o que o script pôs.
  const wanted = { level: 0, next: 0, most: 5 }
  const want = (_player: number, level: number) => void (wanted.next = Math.max(0, Math.min(wanted.most, level)))
  set('GetPlayerWantedLevel', 'int', 'Player player', () => wanted.level)
  set('IsPlayerWantedLevelGreater', 'BOOL', 'Player player, int level', (_player: number, level: number) => wanted.level > level)
  set('SetPlayerWantedLevel', 'void', 'Player player, int level, BOOL delayed', want)
  set('SetPlayerWantedLevelNoDrop', 'void', 'Player player, int level, BOOL delayed', want)
  set('SetPlayerWantedLevelNow', 'void', 'Player player, BOOL delayed', () => void (wanted.level = wanted.next))
  set('ClearPlayerWantedLevel', 'void', 'Player player', () => void (wanted.level = wanted.next = 0))
  set('GetMaxWantedLevel', 'int', '', () => wanted.most)
  set('SetMaxWantedLevel', 'void', 'int level', (level: number) => {
    wanted.most = Math.max(0, Math.min(5, level))
    wanted.level = Math.min(wanted.level, wanted.most)
    wanted.next = Math.min(wanted.next, wanted.most)
  })

  // Ninguém pula nem troca de arma com animação aqui: false é a resposta certa.
  set('IsPedJumping', 'BOOL', 'Ped ped', () => false)
  set('IsPedJumpingOutOfVehicle', 'BOOL', 'Ped ped', () => false)
  set('IsPedSwappingWeapon', 'BOOL', 'Ped ped', () => false)
  set('IsPedInAnyPoliceVehicle', 'BOOL', 'Ped ped', (ped: number) => {
    const vehicle = entity(ped)?.vehicle
    return vehicle !== undefined && POLICE.has(vehicle.model >>> 0)
  })
  const create = client.natives.byName('CreatePed')!.impl as (ctx: NativeContext, ...args: unknown[]) => number
  const inside = client.natives.byName('CreatePedInsideVehicle')!
  client.natives.register({
    ...inside,
    result: 'Ped',
    params: ['Vehicle vehicle', 'int pedType', 'Hash model', 'int seat', 'BOOL networked', 'BOOL script'].map((param) => {
      const [type, name] = param.split(' ') as [never, string]
      return { type, name }
    }),
    impl: (ctx: NativeContext, vehicle: number, type: number, model: number, seat: number, networked: boolean, script: boolean) => {
      const car = entity(vehicle)
      if (car === undefined) return 0
      const handle = create(ctx, type, model, car.x, car.y, car.z, 0, networked, script)
      entity(handle)?.enterVehicle(car, seat)
      return handle
    },
  })

  let bigmap = { on: false, full: false }
  set('SetBigmapActive', 'void', 'BOOL on, BOOL full', (on: boolean, full: boolean) => void (bigmap = { on, full }))
  set('IsBigmapActive', 'BOOL', '', () => bigmap.on)
  set('IsBigmapFull', 'BOOL', '', () => bigmap.on && bigmap.full)

  // Decorators: valores presos a uma entidade, só depois de registrados com o tipo.
  const types = new Map<string, number>()
  const decors = new WeakMap<ClientEntity, Map<string, number | boolean>>()
  const DECORATED = 'Entity entity, char* name'
  const read = (handle: number, name: string | null) => {
    const found = entity(handle)
    return found && decors.get(found)?.get(name ?? '')
  }
  const write = (type: number) => (handle: number, name: string | null, value: number | boolean) => {
    const found = entity(handle)
    if (found === undefined || types.get(name ?? '') !== type) return false
    if (!decors.has(found)) decors.set(found, new Map())
    decors.get(found)!.set(name!, value)
    return true
  }
  set('DecorRegister', 'void', 'char* name, int type', (name: string | null, type: number) => void types.set(name ?? '', type))
  set('DecorRegisterLock', 'void', '', () => {})
  set('DecorIsRegisteredAsType', 'BOOL', 'char* name, int type', (name: string | null, type: number) => types.get(name ?? '') === type)
  set('DecorExistOn', 'BOOL', DECORATED, (handle: number, name: string | null) => read(handle, name) !== undefined)
  set('DecorRemove', 'BOOL', DECORATED, (handle: number, name: string | null) => {
    const found = entity(handle)
    return found !== undefined && decors.get(found)?.delete(name ?? '') === true
  })
  set('DecorSetBool', 'BOOL', `${DECORATED}, BOOL value`, write(DECOR.bool))
  set('DecorSetInt', 'BOOL', `${DECORATED}, int value`, write(DECOR.int))
  set('DecorSetTime', 'BOOL', `${DECORATED}, int value`, write(DECOR.time))
  set('DecorSetFloat', 'BOOL', `${DECORATED}, float value`, write(DECOR.float))
  set('DecorGetBool', 'BOOL', DECORATED, (handle: number, name: string | null) => read(handle, name) === true)
  set('DecorGetInt', 'int', DECORATED, (handle: number, name: string | null) => Number(read(handle, name) ?? 0))
  set('DecorGetFloat', 'float', DECORATED, (handle: number, name: string | null) => Number(read(handle, name) ?? 0))

  // Telas de DUI: existem para o script, que recebe um identificador, mas a página não é desenhada.
  let lastDui = 0
  const duis = new Set<number>()
  set('CreateDui', 'int', 'char* url, int width, int height', () => {
    if (lastDui === 0) client.output.diagnose('dui', 'CreateDui devolve um identificador, mas a página não é aberta nem desenhada em textura nenhuma.')
    duis.add(++lastDui)
    return lastDui
  })
  set('GetDuiHandle', 'char*', 'int dui', (dui: number) => (duis.has(dui) ? `dui_${dui}` : ''))
  set('IsDuiAvailable', 'BOOL', 'int dui', (dui: number) => duis.has(dui))
  set('DestroyDui', 'void', 'int dui', (dui: number) => void duis.delete(dui))
}
