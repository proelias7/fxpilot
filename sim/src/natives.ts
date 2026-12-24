import type { NativeContext, ResourceManager } from '../engine/src/core/engine/index.ts'
import { parseParam } from '../engine/src/core/natives/registry.ts'
import type { ResultType } from '../engine/src/core/natives/types.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Setter = (name: string, result: ResultType, params: string, run: (...args: any[]) => unknown) => void

/**
 * Implementa natives de um client. O catálogo do motor dá como int todo parâmetro das que ele não implementa:
 * um float chegaria como os bits dele. Por isso cada uma diz os seus tipos.
 */
export function setterOf({ natives }: ResourceManager): Setter {
  return (name, result, params, run) => {
    const native = natives.byName(name)
    if (native === undefined) throw new Error(`o motor não conhece a native ${name}`)
    natives.register({
      name: native.name,
      hash: native.hash,
      result,
      params: params === '' ? [] : params.split(', ').map(parseParam),
      luaName: native.luaName,
      aliases: native.aliases,
      impl: (_ctx: NativeContext, ...args: unknown[]) => run(...args),
    })
  }
}
