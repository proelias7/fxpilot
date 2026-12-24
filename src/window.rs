//! Janela do FiveM no modo segundo plano: minimizada, o jogo segue rodando e respondendo, com ~6% de GPU em vez
//! de ~70%. Fora do Windows não faz nada, o que permite compilar e testar em Linux.

use crate::players::Player;

#[derive(PartialEq, Clone, Copy, Debug)]
#[cfg_attr(any(test, not(windows)), allow(dead_code))]
pub enum Window {
    Missing,
    /// Encaixada na interface do fxpilot, que é a dona dela: quem a solta é a interface.
    Docked,
    Visible,
    Minimized,
}

pub fn find(player: Player) -> Window {
    os::state(player)
}

/// Minimiza a janela do game sem dar foco a ela. Só mexe em janela solta (`Window::Visible`).
pub fn minimize(player: Player) {
    if find(player) == Window::Visible {
        os::minimize(player);
    }
}

/// Desfaz o `minimize`. O foco continua na janela em que o usuário está. false = a janela não estava minimizada.
pub async fn show(player: Player) -> bool {
    let Some(focused) = os::show(player) else { return false };
    // Ao voltar, o FiveM pega o foco sozinho um instante depois: devolve a quem o tinha.
    for _ in 0..20 {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        if os::give_focus_back(player, focused) {
            break;
        }
    }
    true
}

/// A imagem do processo é a da segunda instância (`FiveM_cl2_bXXXX_GTAProcess.exe`)?
#[cfg_attr(any(test, not(windows)), allow(dead_code))]
fn is_second_client(image: &str) -> bool {
    image.rsplit(['\\', '/']).next().is_some_and(|name| name.to_lowercase().starts_with("fivem_cl2_"))
}

#[cfg(all(windows, not(test)))]
mod os {
    use super::{Player, Window, is_second_client};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{CloseHandle, HWND};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{KEYEVENTF_KEYUP, VK_LMENU, keybd_event};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, GW_OWNER, GetForegroundWindow, GetWindow, GetWindowThreadProcessId, IsIconic, SW_SHOWMINNOACTIVE, SW_SHOWNOACTIVATE,
        SetForegroundWindow, ShowWindowAsync,
    };
    use windows_sys::w;

    fn image_of(window: HWND) -> Option<String> {
        let mut pid = 0;
        let mut name = [0u16; 1024];
        let mut len = name.len() as u32;
        // SAFETY: os ponteiros são de variáveis locais e o handle é fechado aqui mesmo.
        unsafe {
            GetWindowThreadProcessId(window, &mut pid);
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let read = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut len);
            CloseHandle(process);
            (read != 0).then(|| String::from_utf16_lossy(&name[..len as usize]))
        }
    }

    /// "grcWindow" é a classe da janela do GTA V / FiveM, igual nas duas instâncias.
    fn find(player: Player) -> Option<HWND> {
        let mut last = null_mut();
        // Limite: as janelas podem mudar durante a leitura.
        for _ in 0..50 {
            // SAFETY: só leitura; uma janela que já fechou devolve nulo.
            last = unsafe { FindWindowExW(null_mut(), last, w!("grcWindow"), null()) };
            if last.is_null() {
                return None;
            }
            if image_of(last).is_some_and(|image| is_second_client(&image)) == (player == Player::Two) {
                return Some(last);
            }
        }
        None
    }

    pub fn state(player: Player) -> Window {
        let Some(game) = find(player) else { return Window::Missing };
        // SAFETY: chamadas sobre um HWND; se a janela já fechou, elas falham sem efeito.
        unsafe {
            if IsIconic(game) != 0 {
                Window::Minimized
            } else if !GetWindow(game, GW_OWNER).is_null() {
                Window::Docked
            } else {
                Window::Visible
            }
        }
    }

    pub fn minimize(player: Player) {
        let Some(game) = find(player) else { return };
        // SAFETY: como em `state`. Async: não espera a thread do game, que pode estar ocupada.
        unsafe { ShowWindowAsync(game, SW_SHOWMINNOACTIVE) };
    }

    /// Devolve a janela que tinha o foco; None se o game não estava minimizado.
    pub fn show(player: Player) -> Option<isize> {
        let game = find(player)?;
        // SAFETY: como em `state`.
        unsafe {
            if IsIconic(game) == 0 {
                return None;
            }
            let focused = GetForegroundWindow();
            ShowWindowAsync(game, SW_SHOWNOACTIVATE);
            Some(focused as isize)
        }
    }

    /// true = o game tinha pegado o foco e ele foi devolvido a `focused`.
    pub fn give_focus_back(player: Player, focused: isize) -> bool {
        let previous = focused as HWND;
        let Some(game) = find(player) else { return false };
        // SAFETY: como em `state`.
        unsafe {
            if previous.is_null() || previous == game || GetForegroundWindow() != game {
                return false;
            }
            // Um toque em Alt libera o SetForegroundWindow para um processo que não está em primeiro plano.
            keybd_event(VK_LMENU as u8, 0, 0, 0);
            keybd_event(VK_LMENU as u8, 0, KEYEVENTF_KEYUP, 0);
            SetForegroundWindow(previous) != 0
        }
    }
}

// Nos testes também: eles rodam no PC do usuário e não podem mexer no FiveM que estiver aberto.
#[cfg(any(test, not(windows)))]
mod os {
    use super::{Player, Window};

    pub fn state(_: Player) -> Window {
        Window::Missing
    }

    pub fn minimize(_: Player) {}

    pub fn show(_: Player) -> Option<isize> {
        None
    }

    pub fn give_focus_back(_: Player, _: isize) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segunda_instancia_pelo_nome_do_processo() {
        assert!(is_second_client(r"C:\FiveM\data\cache\subprocess\FiveM_cl2_b3258_GTAProcess.exe"));
        assert!(!is_second_client(r"C:\FiveM\data\cache\subprocess\FiveM_b3258_GTAProcess.exe"));
        // Só o nome do arquivo conta, não a pasta.
        assert!(!is_second_client(r"C:\fivem_cl2_x\FiveM_b3258_GTAProcess.exe"));
    }
}
