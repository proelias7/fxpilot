/** O que a janela do fxpilot manda do mouse e do teclado de quem está testando. Posições em pixels da tela simulada. */
export type InputEvent =
  | { readonly type: 'move' | 'down' | 'up' | 'wheel'; readonly x: number; readonly y: number; readonly button?: number; readonly buttons?: number; readonly clicks?: number; readonly dx?: number; readonly dy?: number }
  | { readonly type: 'keydown' | 'keyup'; readonly key: string; readonly code: string; readonly keyCode: number; readonly modifiers: number; readonly repeat?: boolean }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'release' }
