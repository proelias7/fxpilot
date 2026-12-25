import type { NativeContext, ResourceManager } from '../../engine/src/core/engine/index.ts'
import { PedAppearance } from '../../engine/src/core/engine/world/appearance.ts'
import type { ClientEntity } from '../../engine/src/core/engine/world/client.ts'
import { EntityType, entityTypeOf } from '../../engine/src/core/engine/world/entity.ts'
import { SPRINT_SPEED } from '../../engine/src/core/engine/world/movement.ts'
import { fromHeading } from '../../engine/src/core/engine/world/rotation.ts'
import { hashString } from '../../engine/src/core/natives/index.ts'
import type { NativePointer } from '../../engine/src/core/natives/types.ts'
import { clothes } from '../props.ts'
import { before, callerOf, contextSetterOf, kept, quiet, setterOf } from '../natives.ts'

const hash = (name: string) => hashString(name) >>> 0
const FEMALE = hash('mp_f_freemode_01')
const CROUCHED = hash('move_ped_crouched')
/** Os modelos de ped que são bichos. */
export const ANIMALS = new Set(
  ['boar', 'cat_01', 'chickenhawk', 'chimp', 'chimp_02', 'chop', 'chop_02', 'cormorant', 'cow', 'coyote', 'coyote_02', 'crow', 'deer', 'deer_02', 'dolphin', 'fish', 'hen',
    'humpback', 'husky', 'killerwhale', 'mtlion', 'mtlion_02', 'panther', 'pig', 'pigeon', 'poodle', 'pug', 'pug_02', 'rabbit_01', 'rabbit_02', 'rat', 'retriever',
    'rhesus', 'rottweiler', 'seagull', 'sharkhammer', 'sharktiger', 'shepherd', 'stingray', 'westy'].map((name) => hash(`a_c_${name}`)),
)
/** A partir de quantos metros por segundo um ped corre: abaixo disso ele anda. */
const JOG = 2.5
const RELATIONS = { companion: 0, neutral: 3, none: 255 } as const
/** O que GetScriptTaskStatus responde: a task está em curso, ou o ped não a tem. */
const [RUNNING, NONE] = [1, 7]

/** Se um ped está caído, sem controle do corpo. */
export const ragdolled = (ped: ClientEntity, now: number): boolean => kept.get(ped, 'ragdoll', 0) > now

/** Se um ped anda agachado: o andar furtivo do jogo, ou o clipset que os servidores usam para agachar. */
export const crouched = (ped: ClientEntity): boolean => kept.get(ped, 'stealth', false) || kept.get(ped, 'clipset', 0) === CROUCHED

/** O jeito de andar que um script pôs num ped. */
export const clipsetOf = (ped: ClientEntity): number | undefined => kept.get<number | undefined>(ped, 'clipset', undefined)

/** As natives de peds que o motor não tem: queda, dano, grupos, cenários, cópias e fôlego. `walking` diz se um ped vai a algum lugar, e `errand`, o que ele passeia, foge ou dirige. */
export function peds(client: ResourceManager, walking: (ped: ClientEntity) => boolean, errand: (ped: ClientEntity) => number | undefined): void {
  const set = setterOf(client)
  const world = client.world!
  const now = () => client.time()
  const of = (handle: number) => {
    const found = world.byHandle(handle)
    return found !== undefined && entityTypeOf(found.type) === EntityType.ped ? found : undefined
  }

  // Queda.
  const fall = (handle: number, time: number) => {
    const ped = of(handle)
    if (ped === undefined || ped.vehicle !== undefined || !kept.get(ped, 'canRagdoll', true)) return false
    kept.set(ped, 'ragdoll', now() + Math.max(0, time))
    return true
  }
  const down = (handle: number) => of(handle) !== undefined && ragdolled(of(handle)!, now())
  set('SetPedToRagdoll', 'BOOL', 'Ped ped, int time, int most, int type, BOOL p4, BOOL p5, BOOL p6', fall)
  set('SetPedToRagdollWithFall', 'BOOL', 'Ped ped, int time, int most, int type, float x, float y, float z, float ground, float p8, float p9, float p10, float p11, float p12, float p13', fall)
  set('SetPedCanRagdoll', 'void', 'Ped ped, BOOL on', (handle: number, on: boolean) => kept.set(of(handle), 'canRagdoll', on))
  set('CanPedRagdoll', 'BOOL', 'Ped ped', (handle: number) => kept.get(of(handle), 'canRagdoll', true))
  set('IsPedRagdoll', 'BOOL', 'Ped ped', down)

  // O motor só conhece quem corre ou dispara: a passo, um ped anda.
  const pace = (is: (speed: number) => boolean) => (handle: number) => is(of(handle)?.speed ?? 0)
  set('IsPedWalking', 'BOOL', 'Ped ped', pace((speed) => speed > 0 && speed < JOG))
  set('IsPedRunning', 'BOOL', 'Ped ped', pace((speed) => speed >= JOG && speed < SPRINT_SPEED))
  set('IsPedRunningRagdollTask', 'BOOL', 'Ped ped', down)
  // Chamada a cada frame, mantém no chão quem já caiu.
  set('ResetPedRagdollTimer', 'void', 'Ped ped', (handle: number) => {
    if (down(handle)) kept.set(of(handle), 'ragdoll', Math.max(kept.get(of(handle), 'ragdoll', 0), now() + 100))
  })

  // Dano e colete.
  const most = { armour: 100, stamina: 100 }
  let stamina = 100
  set('AddArmourToPed', 'void', 'Ped ped, int amount', (handle: number, amount: number) => {
    const ped = of(handle)
    if (ped !== undefined) ped.armour = Math.max(0, Math.min(most.armour, ped.armour + amount))
  })
  set('ApplyDamageToPed', 'void', 'Ped ped, int damage, BOOL armourFirst, int p3, Hash weapon', (handle: number, damage: number, armourFirst: boolean, _p3: number, weapon: number) => {
    const ped = of(handle)
    if (ped === undefined || kept.get(ped, 'invincible', false) || !kept.get(ped, 'damageable', true) || (ped === world.playerPed && world.playerInvincible)) return
    const stopped = armourFirst ? Math.min(ped.armour, Math.max(0, damage)) : 0
    ped.armour -= stopped
    ped.health = Math.max(0, Math.min(ped.maxHealth, ped.health - (damage - stopped)))
    kept.set(ped, 'hurtWith', weapon >>> 0)
  })
  const dead = (handle: number) => (of(handle) !== undefined && of(handle)!.health < 100 ? of(handle) : undefined)
  set('GetPedCauseOfDeath', 'Hash', 'Ped ped', (handle: number) => kept.get(dead(handle), 'hurtWith', 0))
  set('GetPedSourceOfDeath', 'Entity', 'Ped ped', (handle: number) => kept.get<ClientEntity | undefined>(dead(handle), 'hurtBy', undefined)?.handle ?? 0)
  set('GetPedLastDamageBone', 'BOOL', 'Ped ped, int* bone', () => false)
  set('SetPlayerMaxArmour', 'void', 'Player player, int most', (_player: number, value: number) => void (most.armour = value))
  set('GetPlayerMaxArmour', 'int', 'Player player', () => most.armour)

  // Fôlego: ninguém cansa aqui, então é o que o script pôs.
  set('GetPlayerStamina', 'float', 'Player player', () => stamina)
  set('SetPlayerStamina', 'BOOL', 'Player player, float value', (_player: number, value: number) => {
    stamina = Math.max(0, Math.min(most.stamina, value))
    return true
  })
  set('GetPlayerMaxStamina', 'float', 'Player player', () => most.stamina)
  set('SetPlayerMaxStamina', 'BOOL', 'Player player, float value', (_player: number, value: number) => {
    most.stamina = value
    return true
  })
  set('ResetPlayerStamina', 'void', 'Player player', () => void (stamina = most.stamina))
  set('RestorePlayerStamina', 'void', 'Player player, float part', (_player: number, part: number) => void (stamina = Math.min(most.stamina, stamina + most.stamina * part)))
  set('GetPlayerInvincible_2', 'BOOL', 'Player player', () => world.playerInvincible)

  // Quem é.
  const human = (ped: ClientEntity | undefined) => ped !== undefined && !ANIMALS.has(ped.model >>> 0)
  set('IsPedModel', 'BOOL', 'Ped ped, Hash model', (handle: number, model: number) => (of(handle)?.model ?? 0) >>> 0 === model >>> 0 && model !== 0)
  set('IsPedHuman', 'BOOL', 'Ped ped', (handle: number) => human(of(handle)))
  const played = (ped: ClientEntity) => ped === world.playerPed || world.players.size > 0 && [...world.players.values()].some(({ netId }) => world.pedOf(netId) === ped)
  set('GetPedType', 'int', 'Ped ped', (handle: number) => {
    const ped = of(handle)
    if (ped === undefined) return 0
    return played(ped) ? 2 : !human(ped) ? 28 : ped.model >>> 0 === FEMALE ? 5 : 4
  })
  const withContext = contextSetterOf(client)
  // Quantas peças há: com os pacotes das resources, as que se conhecem.
  const [count, colours] = [callerOf(client, 'GetNumberOfPedDrawableVariations'), callerOf(client, 'GetNumberOfPedTextureVariations')]
  withContext('GetNumberOfPedDrawableVariations', 'int', 'Ped ped, int component', (ctx, ped: number, component: number) => clothes.drawablesOf(of(ped)?.model ?? 0, component) ?? count(ctx, ped, component) ?? 0)
  withContext('GetNumberOfPedTextureVariations', 'int', 'Ped ped, int component, int drawable', (ctx, ped: number, component: number, drawable: number) =>
    clothes.texturesOf(of(ped)?.model ?? 0, component, drawable) ?? colours(ctx, ped, component, drawable) ?? 0,
  )
  const drawables = callerOf(client, 'GetNumberOfPedDrawableVariations')
  withContext('IsPedComponentVariationValid', 'BOOL', 'Ped ped, int component, int drawable, int texture', (ctx, ped, component, drawable) => drawable >= 0 && drawable < Number(drawables(ctx, ped, component)))

  // Cópias.
  const dress = (from: ClientEntity, to: ClientEntity) => {
    const { components, props, overlays, faceFeatures, hair, highlight, eyes, headBlend } = from.appearance
    const copy = Object.assign(new PedAppearance(), { hair, highlight, eyes, headBlend })
    for (const [slot, value] of components) copy.components.set(slot, value)
    for (const [slot, value] of props) copy.props.set(slot, value)
    for (const [slot, value] of overlays) copy.overlays.set(slot, { ...value })
    for (const [slot, value] of faceFeatures) copy.faceFeatures.set(slot, value)
    to.appearance = copy
  }
  const create = callerOf(client, 'CreatePed')
  withContext('ClonePed', 'Ped', 'Ped ped, BOOL networked, BOOL script, BOOL blend', (ctx: NativeContext, handle: number, networked: boolean, script: boolean) => {
    const ped = of(handle)
    if (ped === undefined) return 0
    const clone = create(ctx, 4, ped.model, ped.x, ped.y, ped.z, 0, networked, script) as number
    if (of(clone) !== undefined) {
      of(clone)!.rotation = ped.rotation
      dress(ped, of(clone)!)
    }
    return clone
  })
  set('ClonePedToTarget', 'void', 'Ped ped, Ped target', (handle: number, target: number) => {
    const [from, to] = [of(handle), of(target)]
    if (from !== undefined && to !== undefined) dress(from, to)
  })

  // Grupos de relacionamento.
  const PLAYER = hash('PLAYER')
  const groups = new Set(['PLAYER', 'CIVMALE', 'CIVFEMALE', 'COP', 'SECURITY_GUARD', 'PRIVATE_SECURITY', 'FIREMAN', 'MEDIC', 'ARMY', 'HATES_PLAYER', 'NO_RELATIONSHIP', 'WILD_ANIMAL', 'DOMESTIC_ANIMAL'].map(hash))
  const relations = new Map<string, number>()
  const own = (ped: ClientEntity | undefined) => (ped === undefined ? 0 : played(ped) ? PLAYER : !human(ped) ? hash('WILD_ANIMAL') : hash(ped.model >>> 0 === FEMALE ? 'CIVFEMALE' : 'CIVMALE'))
  const groupOf = (ped: ClientEntity | undefined) => kept.get(ped, 'group', own(ped))
  const between = (a: number, b: number) => relations.get(`${a >>> 0}:${b >>> 0}`) ?? (a === b ? RELATIONS.companion : RELATIONS.none)
  set('AddRelationshipGroup', 'BOOL', 'char* name, Hash* group', (name: string | null, out: NativePointer<number>) => {
    groups.add(hash(name ?? ''))
    out.set(hash(name ?? ''))
    return true
  })
  set('DoesRelationshipGroupExist', 'BOOL', 'Hash group', (group: number) => groups.has(group >>> 0))
  set('RemoveRelationshipGroup', 'void', 'Hash group', (group: number) => void groups.delete(group >>> 0))
  set('SetPedRelationshipGroupHash', 'void', 'Ped ped, Hash group', (handle: number, group: number) => kept.set(of(handle), 'group', group >>> 0))
  set('GetPedRelationshipGroupHash', 'Hash', 'Ped ped', (handle: number) => groupOf(of(handle)))
  set('GetPedRelationshipGroupDefaultHash', 'Hash', 'Ped ped', (handle: number) => own(of(handle)))
  set('SetRelationshipBetweenGroups', 'void', 'int relation, Hash from, Hash to', (relation: number, a: number, b: number) => void relations.set(`${a >>> 0}:${b >>> 0}`, relation))
  set('ClearRelationshipBetweenGroups', 'void', 'int relation, Hash from, Hash to', (_relation: number, a: number, b: number) => void relations.delete(`${a >>> 0}:${b >>> 0}`))
  set('GetRelationshipBetweenGroups', 'int', 'Hash from, Hash to', (a: number, b: number) => between(a >>> 0, b >>> 0))
  set('GetRelationshipBetweenPeds', 'int', 'Ped from, Ped to', (a: number, b: number) => between(groupOf(of(a)), groupOf(of(b))))

  // Cenários e tasks.
  const act = (handle: number, scenario: string | null) => kept.set(of(handle), 'scenario', scenario?.toUpperCase())
  const acting = (handle: number) => kept.get<string | undefined>(of(handle), 'scenario', undefined)
  before(client, 'TaskStartScenarioInPlace', act)
  set('TaskStartScenarioAtPosition', 'void', 'Ped ped, char* scenario, float x, float y, float z, float heading, int time, BOOL sitting, BOOL teleport', (handle: number, scenario: string | null, x: number, y: number, z: number, heading: number) => {
    const ped = of(handle)
    if (ped === undefined) return
    ped.moveTo(x, y, z)
    ped.rotation = fromHeading(heading)
    act(handle, scenario)
  })
  for (const name of ['ClearPedTasks', 'ClearPedTasksImmediately', 'TaskPlayAnim']) before(client, name, (handle: number) => act(handle, null))
  before(client, 'ClearPedTasksImmediately', (handle: number) => kept.set(of(handle), 'ragdoll', 0))
  set('IsPedUsingScenario', 'BOOL', 'Ped ped, char* scenario', (handle: number, scenario: string | null) => acting(handle) !== undefined && acting(handle) === scenario?.toUpperCase())
  for (const name of ['IsPedUsingAnyScenario', 'IsPedActiveInScenario']) set(name, 'BOOL', 'Ped ped', (handle: number) => acting(handle) !== undefined)
  const TASK = {
    anim: new Set(['SCRIPT_TASK_PLAY_ANIM', 'SCRIPT_TASK_SYNCHRONIZED_SCENE'].map(hash)),
    walk: new Set(['SCRIPT_TASK_FOLLOW_NAV_MESH_TO_COORD', 'SCRIPT_TASK_GO_STRAIGHT_TO_COORD', 'SCRIPT_TASK_GO_TO_COORD_ANY_MEANS', 'SCRIPT_TASK_GO_TO_ENTITY'].map(hash)),
    scenario: new Set(['SCRIPT_TASK_START_SCENARIO_IN_PLACE', 'SCRIPT_TASK_START_SCENARIO_AT_POSITION'].map(hash)),
  }
  set('GetScriptTaskStatus', 'int', 'Ped ped, Hash task', (handle: number, value: number) => {
    const ped = of(handle)
    const task = value >>> 0
    if (ped === undefined) return NONE
    const doing = errand(ped) === task ? true : TASK.anim.has(task) ? (ped.anim?.until ?? 0) > now() || (ped.secondaryAnim?.until ?? 0) > now() : TASK.walk.has(task) ? walking(ped) : TASK.scenario.has(task) && acting(handle) !== undefined
    return doing ? RUNNING : NONE
  })
  set('TaskAchieveHeading', 'void', 'Ped ped, float heading, int time', (handle: number, heading: number) => {
    if (of(handle) !== undefined) of(handle)!.rotation = fromHeading(heading)
  })

  // Andar furtivo e o jeito de andar.
  set('SetPedStealthMovement', 'void', 'Ped ped, BOOL on, char* action', (handle: number, on: boolean) => kept.set(of(handle), 'stealth', on))
  set('GetPedStealthMovement', 'BOOL', 'Ped ped', (handle: number) => kept.get(of(handle), 'stealth', false))
  set('SetPedMovementClipset', 'void', 'Ped ped, char* clipset, float time', (handle: number, clipset: string | null) => kept.set(of(handle), 'clipset', hash(clipset ?? '')))
  set('ResetPedMovementClipset', 'void', 'Ped ped, float time', (handle: number) => kept.set(of(handle), 'clipset', undefined))
  set('GetPedMovementClipset', 'Hash', 'Ped ped', (handle: number) => kept.get(of(handle), 'clipset', hash('MOVE_M@GENERIC')))

  let watching = false
  set('NetworkSetInSpectatorMode', 'void', 'BOOL on, Ped ped', (on: boolean) => void (watching = on))
  set('NetworkIsInSpectatorMode', 'BOOL', '', () => watching)
  const headshot = callerOf(client, 'RegisterPedheadshot')
  withContext('RegisterPedheadshotTransparent', 'int', 'Ped ped', (ctx, ped) => headshot(ctx, ped))

  // Ninguém faz nada disto aqui, porque nada pula, escala, atira ou se protege: falso é a resposta certa.
  quiet(client, `
    IsPedInCover IsPedClimbing IsPedVaulting IsPedDiving IsPedReloading IsPedProne IsPedDucking IsPedGettingUp IsPedFleeing IsPedInCombat IsPlayerFreeAimingAtEntity
    IsAimCamActive IsAnyPedRappellingFromHeli IsPedInMeleeCombat IsPlayerFreeAiming GetEntityPlayerIsFreeAimingAt ClearPedLastDamageBone IsCutsceneActive
    TaskLookAtEntity TaskLookAtCoord TaskClearLookAt SetPedResetFlag TaskSetBlockingOfNonTemporaryEvents SetPedPathAvoidFire DisablePedPainAudio SetPedParachuteTintIndex
    SetPedUsingActionMode SetPedVoiceGroup SetAmbientVoiceName SetPedModelIsSuppressed SetPedIsDrunk SetPedEnableWeaponBlocking SetPedPathPreferToAvoidWater
    SetPedGeneratesDeadBodyEvents SetIkTarget SetPedSteersAroundPeds SetPlayerCanUseCover SetPlayerCanBeHassledByGangs SetIgnoreLowPriorityShockingEvents SetDispatchCopsForPlayer
    SetPlayerTargetingMode SetAiWeaponDamageModifier SetAiMeleeWeaponDamageModifier SetPlayerMeleeWeaponDamageModifier SetPlayerWeaponDamageModifier SetWeaponDamageModifierThisFrame
    AddPedDecorationFromHashesInCorona SetPedWetnessHeight
  `)
}
