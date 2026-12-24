/** Nome no FiveM das teclas do navegador que não saem direto do código delas. */
const NAMES: Record<string, string> = {
  Enter: 'RETURN', NumpadEnter: 'RETURN', Escape: 'ESCAPE', Backspace: 'BACK', Space: 'SPACE', Tab: 'TAB', CapsLock: 'CAPITAL',
  ShiftLeft: 'LSHIFT', ShiftRight: 'RSHIFT', ControlLeft: 'LCONTROL', ControlRight: 'RCONTROL', AltLeft: 'LMENU', AltRight: 'RMENU',
  ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', Insert: 'INSERT', Delete: 'DELETE', Home: 'HOME', End: 'END',
  PageUp: 'PAGEUP', PageDown: 'PAGEDOWN', Minus: 'MINUS', Equal: 'EQUALS', BracketLeft: 'LBRACKET', BracketRight: 'RBRACKET',
  Semicolon: 'SEMICOLON', Quote: 'APOSTROPHE', Backquote: 'GRAVE', Backslash: 'BACKSLASH', Comma: 'COMMA', Period: 'PERIOD', Slash: 'SLASH',
  NumpadAdd: 'ADD', NumpadSubtract: 'SUBTRACT', NumpadMultiply: 'MULTIPLY', NumpadDivide: 'DIVIDE', NumpadDecimal: 'DECIMAL', Pause: 'PAUSE',
}

/** O nome que o RegisterKeyMapping dá à tecla de `code`, o de KeyboardEvent. */
export function gameKey(code: string): string | undefined {
  const plain = /^(?:Key([A-Z])|Digit(\d)|(F\d{1,2}))$/.exec(code)
  if (plain !== null) return plain[1] ?? plain[2] ?? plain[3]
  const pad = /^Numpad(\d)$/.exec(code)
  return pad === null ? NAMES[code] : `NUMPAD${pad[1]}`
}
