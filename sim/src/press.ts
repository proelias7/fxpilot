import { mappedKey } from './keys.ts'
import { type Client, type Simulator, sleep } from './simulator.ts'

/** Os nomes de tecla do FiveM que o teclado e o mouse têm. */
const KNOWN =
  /^([A-Z0-9]|F([1-9]|1[0-2])|NUMPAD\d|SPACE|TAB|RETURN|BACK|ESCAPE|DELETE|INSERT|HOME|END|PAGEUP|PAGEDOWN|UP|DOWN|LEFT|RIGHT|CAPITAL|PAUSE|[LR](SHIFT|CONTROL|MENU)|LBRACKET|RBRACKET|SEMICOLON|APOSTROPHE|GRAVE|BACKSLASH|SLASH|COMMA|PERIOD|MINUS|EQUALS|ADD|SUBTRACT|MULTIPLY|DIVIDE|DECIMAL|MOUSE_(LEFT|RIGHT|MIDDLE|EXTRABTN[1-3])|IOM_WHEEL_(UP|DOWN))$/
/** O nome que a tecla tem na NUI (o do nui_key). */
const IN_PAGE: Record<string, string> = {
  ESCAPE: 'Escape', RETURN: 'Enter', TAB: 'Tab', BACK: 'Backspace', DELETE: 'Delete', SPACE: 'Space', UP: 'ArrowUp', DOWN: 'ArrowDown', LEFT: 'ArrowLeft', RIGHT: 'ArrowRight',
}
const LONGEST = 30_000

/**
 * Uma tecla como o jogador a aperta: os controles e o RegisterKeyMapping. Com a NUI com o foco, o jogo não recebe teclado:
 * quem chamou a manda à página (`nui`).
 */
export async function press(simulator: Simulator, client: Client, name: string, ms: number): Promise<unknown> {
  const key = mappedKey(name)
  if (!KNOWN.test(key)) throw new Error(`não há a tecla "${name}": use o nome do FiveM, como E, F6, LMENU ou MOUSE_LEFT`)
  if (!(ms >= 0 && ms <= LONGEST)) throw new Error(`key: ms vai de 0 a ${LONGEST}`)
  const nui = client.manager.nui!
  if (nui.focused && !nui.keepingInput) {
    const page = IN_PAGE[key] ?? (/^[A-Z0-9]$/.test(key) ? key.toLowerCase() : undefined)
    if (page === undefined) return { ok: false, error: `a NUI tem o foco e o jogo não recebe o teclado: feche-a (nui_key Escape) antes de ${key}` }
    return { ok: true, nui: page }
  }
  const done = simulator.expect('wait')
  try {
    simulator.key(client, key, true)
    const until = simulator.engine.clock.now + Math.max(ms, 50)
    while (simulator.engine.clock.now < until && simulator.crash === undefined) await sleep(1)
    simulator.key(client, key, false)
    // Um frame para o script ver a tecla solta.
    const after = simulator.engine.clock.now + 34
    while (simulator.engine.clock.now < after && simulator.crash === undefined) await sleep(1)
  } finally {
    done()
  }
  return { ok: true, key }
}
