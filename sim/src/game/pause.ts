import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { Input } from '../../engine/src/core/engine/world/input.ts'
import { hashString } from '../../engine/src/core/natives/index.ts'
import { setterOf } from '../natives.ts'

/** Os controles que abrem e fecham o menu, P e ESC, e o Backspace, que só fecha. */
const [P, ESC, BACK] = [199, 200, 194]

/** Se o controle é dos menus do jogo (FRONTEND_*): os outros não respondem com o menu de pausa aberto. */
export const ofMenus = (control: number) => control >= 187 && control <= 217

/**
 * O menu de pausa do jogo: no lugar da câmera, a janela mostra o mapa da cidade. Como no jogo, os scripts seguem
 * rodando, sabem que ele está aberto e podem abri-lo, fechá-lo e impedir que o ESC o abra.
 */
export class Pause {
  open = false
  #menu = -1
  #barred = false

  constructor(client: ResourceManager) {
    const set = setterOf(client)
    const toggle = (on: boolean) => {
      this.open = on
      this.#menu = on ? hashString('FE_MENU_VERSION_MP_PAUSE') : -1
      // Quem o fecha a cada frame não quer que ele abra.
      if (!on) this.#barred = true
    }
    set('IsPauseMenuActive', 'BOOL', '', () => this.open)
    set('GetPauseMenuState', 'int', '', () => (this.open ? 15 : 0))
    set('GetCurrentFrontendMenuVersion', 'Hash', '', () => (this.open ? this.#menu : -1))
    set('SetPauseMenuActive', 'void', 'BOOL on', toggle)
    set('SetFrontendActive', 'void', 'BOOL on', toggle)
    set('ActivateFrontendMenu', 'void', 'Hash menu, BOOL paused, int page', (menu: number) => {
      this.open = true
      this.#menu = menu
    })
  }

  /** O fim de um frame, com as teclas dele e o que os scripts desabilitaram. */
  turn(input: Input): void {
    const pressed = (control: number) => input.justPressed(control, false)
    if (this.open) this.open = !(pressed(P) || pressed(ESC) || pressed(BACK))
    else if (!this.#barred && (pressed(P) || pressed(ESC))) {
      this.open = true
      this.#menu = hashString('FE_MENU_VERSION_MP_PAUSE')
    }
    this.#barred = false
  }
}
