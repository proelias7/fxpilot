/** Nome no FiveM das teclas do navegador que não saem direto do código delas. */
const NAMES: Record<string, string> = {
  Enter: 'RETURN', NumpadEnter: 'RETURN', Escape: 'ESCAPE', Backspace: 'BACK', Space: 'SPACE', Tab: 'TAB', CapsLock: 'CAPITAL',
  ShiftLeft: 'LSHIFT', ShiftRight: 'RSHIFT', ControlLeft: 'LCONTROL', ControlRight: 'RCONTROL', AltLeft: 'LMENU', AltRight: 'RMENU',
  ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', Insert: 'INSERT', Delete: 'DELETE', Home: 'HOME', End: 'END',
  PageUp: 'PAGEUP', PageDown: 'PAGEDOWN', Minus: 'MINUS', Equal: 'EQUALS', BracketLeft: 'LBRACKET', BracketRight: 'RBRACKET',
  Semicolon: 'SEMICOLON', Quote: 'APOSTROPHE', Backquote: 'GRAVE', Backslash: 'BACKSLASH', Comma: 'COMMA', Period: 'PERIOD', Slash: 'SLASH',
  NumpadAdd: 'ADD', NumpadSubtract: 'SUBTRACT', NumpadMultiply: 'MULTIPLY', NumpadDivide: 'DIVIDE', NumpadDecimal: 'DECIMAL', Pause: 'PAUSE',
  MouseLeft: 'MOUSE_LEFT', MouseMiddle: 'MOUSE_MIDDLE', MouseRight: 'MOUSE_RIGHT',
}

/**
 * As teclas que os scripts também chamam pelo código do Windows. A OEM_3 é a que fica à esquerda do 1: o ` do
 * teclado americano e o ' do ABNT2, que é onde os servidores brasileiros põem o inventário.
 */
const ALIASES: Record<string, string> = {
  OEM_1: 'SEMICOLON', OEM_2: 'SLASH', OEM_3: 'GRAVE', OEM_4: 'LBRACKET', OEM_5: 'BACKSLASH', OEM_6: 'RBRACKET', OEM_7: 'APOSTROPHE',
  OEM_PLUS: 'EQUALS', PLUS: 'EQUALS', OEM_COMMA: 'COMMA', OEM_MINUS: 'MINUS', OEM_PERIOD: 'PERIOD',
  ENTER: 'RETURN', ESC: 'ESCAPE', BACKSPACE: 'BACK', CAPSLOCK: 'CAPITAL', LALT: 'LMENU', RALT: 'RMENU', LCTRL: 'LCONTROL', RCTRL: 'RCONTROL',
}

/** O nome que o FiveM usa para a tecla de um RegisterKeyMapping. */
export function mappedKey(name: string): string {
  const key = name.trim().toUpperCase()
  return ALIASES[key] ?? key
}

/** O nome que o RegisterKeyMapping dá à tecla de `code`, o de KeyboardEvent, ou ao botão do mouse. */
export function gameKey(code: string): string | undefined {
  const plain = /^(?:Key([A-Z])|Digit(\d)|(F\d{1,2}))$/.exec(code)
  if (plain !== null) return plain[1] ?? plain[2] ?? plain[3]
  const pad = /^Numpad(\d)$/.exec(code)
  return pad === null ? NAMES[code] : `NUMPAD${pad[1]}`
}
