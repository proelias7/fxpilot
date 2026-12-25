import type { NativeContext, ResourceManager } from '../engine/src/core/engine/index.ts'
import type { ClientEntity } from '../engine/src/core/engine/world/client.ts'
import { LuaVector } from '../engine/src/core/lua/index.ts'
import { parseParam } from '../engine/src/core/natives/registry.ts'
import type { ResultType } from '../engine/src/core/natives/types.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Setter = (name: string, result: ResultType, params: string, run: (...args: any[]) => unknown) => void

/** A native `name` de um client, ou do servidor. Uma que o motor não conhece é um nome errado aqui. */
function known({ natives }: ResourceManager, name: string) {
  const native = natives.byName(name)
  if (native === undefined) throw new Error(`o motor não conhece a native ${name}`)
  return native
}

/** Como `setterOf`, para as que precisam de quem as chamou: o contexto vem antes dos argumentos. */
export function contextSetterOf(manager: ResourceManager): Setter {
  return (name, result, params, run) => {
    const { hash, luaName, aliases, name: declared } = known(manager, name)
    manager.natives.register({
      name: declared,
      hash,
      result,
      params: params === '' ? [] : params.split(', ').map(parseParam),
      luaName,
      aliases,
      impl: run as (ctx: NativeContext, ...args: never[]) => unknown,
    })
  }
}

/**
 * Implementa natives de um client, ou do servidor. O catálogo do motor dá como int todo parâmetro das que ele não implementa:
 * um float chegaria como os bits dele. Por isso cada uma diz os seus tipos.
 */
export function setterOf(manager: ResourceManager): Setter {
  const set = contextSetterOf(manager)
  return (name, result, params, run) => set(name, result, params, (_ctx, ...args) => run(...args))
}

/** A implementação de uma native como ela é agora, para outra que faz o mesmo ou um pouco mais. */
export function callerOf(manager: ResourceManager, name: string): (ctx: NativeContext, ...args: unknown[]) => unknown {
  return (known(manager, name).impl ?? (() => undefined)) as (ctx: NativeContext, ...args: unknown[]) => unknown
}

/** Troca os argumentos de uma native pelos que `run` devolve. */
export function adapt(manager: ResourceManager, name: string, run: (...args: never[]) => unknown[]): void {
  const original = callerOf(manager, name)
  manager.natives.register({ ...known(manager, name), impl: (ctx: NativeContext, ...args: never[]) => original(ctx, ...run(...args)) })
}

/** Roda `run`, com os argumentos dela, antes do que a native já faz. */
export function before(manager: ResourceManager, name: string, run: (...args: never[]) => void): void {
  const native = known(manager, name)
  const original = callerOf(manager, name)
  manager.natives.register({
    ...native,
    impl: (ctx: NativeContext, ...args: never[]) => {
      run(...args)
      return original(ctx, ...args)
    },
  })
}

/** Roda `run`, com os argumentos dela, depois do que a native já faz. */
export function after(manager: ResourceManager, name: string, run: (...args: never[]) => void): void {
  const native = known(manager, name)
  const original = callerOf(manager, name)
  manager.natives.register({
    ...native,
    impl: (ctx: NativeContext, ...args: never[]) => {
      const result = original(ctx, ...args)
      run(...args)
      return result
    },
  })
}

/**
 * Natives que só mudam o que se vê ou se ouve no jogo: aqui não há o que fazer, e o log não precisa dizer. O catálogo dá
 * como int os floats delas, e o motor avisaria do que está certo: um long passa sem aviso.
 */
export function quiet(manager: ResourceManager, names: string): void {
  for (const name of names.trim().split(/\s+/)) {
    const native = known(manager, name)
    const params = native.params.map((param) => (param.type === 'int' ? { ...param, type: 'long' as const } : param))
    manager.natives.register({ ...native, params, impl: () => undefined })
  }
}

export const vector = (values: readonly number[]) => new LuaVector('vector3', ...(values.map(Math.fround) as [number, number, number]))

/** Valores que os scripts põem numa entidade e leem de volta. */
class Kept {
  readonly #values = new WeakMap<ClientEntity, Map<string, unknown>>()

  get<T>(entity: ClientEntity | undefined, key: string, initial: T): T {
    return ((entity && this.#values.get(entity)?.get(key)) as T | undefined) ?? initial
  }

  set(entity: ClientEntity | undefined, key: string, value: unknown): void {
    if (entity === undefined) return
    let values = this.#values.get(entity)
    if (values === undefined) this.#values.set(entity, (values = new Map()))
    values.set(key, value)
  }
}
export const kept = new Kept()
