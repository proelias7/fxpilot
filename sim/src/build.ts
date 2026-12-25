import { DEFAULT_GAME_BUILD, parseGameBuild } from '../engine/src/core/engine/constraints.ts'

/** A linha de um cfg que pede uma build do jogo. */
export const ENFORCED = /^set[rs]?\s+"?sv_enforceGameBuild"?\s+"?([^\s"]+)/i

/** A build do jogo que o `set` de um cfg ou dos argumentos pede: o último vale. Sem o `set`, o FXServer recusa a linha. */
export function gameBuildOf(lines: readonly string[]): number {
  const asked = lines.flatMap((line) => ENFORCED.exec(line)?.[1] ?? [])
  return parseGameBuild(asked.at(-1) ?? '') ?? DEFAULT_GAME_BUILD
}
