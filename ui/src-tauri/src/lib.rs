//! Backend da janela do fxpilot: entrega à interface o endereço do daemon e encaixa a janela do game.

use serde::{Deserialize, Serialize};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use windows::Win32::Foundation::{COLORREF, HWND, RECT};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_LCONTROL, VK_LMENU, keybd_event,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GWL_EXSTYLE, GWL_STYLE, GWLP_HWNDPARENT, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, HWND_TOP, LWA_ALPHA,
    SWP_ASYNCWINDOWPOS, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SetForegroundWindow,
    SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos, WS_CAPTION, WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_MAXIMIZEBOX,
    WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
};
use windows::core::w;

#[derive(Serialize)]
struct DaemonInfo {
    url: String,
    token: String,
}

#[derive(Deserialize)]
struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

/// Janela do game como estava antes de ser encaixada. Também vai para um arquivo temporário:
/// se o fxpilot for encerrado à força com o game encaixado, a próxima execução ainda sabe devolvê-lo.
#[derive(Serialize, Deserialize, Clone, Copy)]
struct Original {
    hwnd: isize,
    style: isize,
    ex_style: isize,
    owner: isize,
    rect: [i32; 4],
}

fn state_file() -> PathBuf {
    std::env::temp_dir().join("fxpilot-dock.json")
}

#[derive(Default)]
struct Dock(Mutex<Option<Original>>);

/// fxpilot.toml: FXPILOT_CONFIG ou o primeiro encontrado subindo a partir da pasta do executável.
fn config_path() -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var("FXPILOT_CONFIG") {
        return Ok(PathBuf::from(p));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    exe.ancestors()
        .map(|dir| dir.join("fxpilot.toml"))
        .find(|p| p.exists())
        .ok_or_else(|| "fxpilot.toml not found; set FXPILOT_CONFIG".to_string())
}

/// Endereço e token da API do daemon. Sobe o daemon se ele não estiver no ar.
#[tauri::command]
fn daemon_info() -> Result<DaemonInfo, String> {
    let path = config_path()?;
    let dir = path.parent().ok_or("fxpilot.toml has no folder")?;
    let cfg: toml::Table =
        std::fs::read_to_string(&path).map_err(|e| e.to_string())?.parse().map_err(|e: toml::de::Error| e.to_string())?;
    let listen = cfg["daemon"]["listen"].as_str().ok_or("fxpilot.toml has no daemon.listen")?.to_string();
    let token = std::fs::read_to_string(dir.join(".bridge-token")).map_err(|_| "fxpilot token not created yet; run the core once")?;

    let addr = listen.parse().map_err(|_| "invalid daemon.listen")?;
    if TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_err() {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let core = [exe.with_file_name("fxpilot.exe"), exe.with_file_name("fxpilot-core.exe"), dir.join("target/release/fxpilot.exe")]
            .into_iter()
            .find(|p| p.exists())
            .ok_or("fxpilot core executable not found")?;
        // CREATE_NO_WINDOW: o daemon roda sem console.
        std::process::Command::new(core)
            .arg("--config")
            .arg(&path)
            .arg("daemon")
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
        for _ in 0..50 {
            if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    Ok(DaemonInfo { url: format!("http://{listen}"), token })
}

/// Lado do botão "Control" (px lógicos) e distância dele à borda do game.
const CONTROL_SIZE: f64 = 30.0;
const CONTROL_MARGIN: f64 = 8.0;

/// Põe a janela "control" (transparente, só com o botão) no canto superior direito do game.
/// Ela é dona-do-game: fica sempre acima dele, que por sua vez cobre a interface.
fn place_control(window: &WebviewWindow, game: HWND, rect: &Rect) {
    let Some(ctl) = window.get_webview_window("control") else { return };
    let Ok(h) = ctl.hwnd() else { return };
    let scale = ctl.scale_factor().unwrap_or(1.0);
    let size = (CONTROL_SIZE * scale).round() as i32;
    let margin = (CONTROL_MARGIN * scale).round() as i32;
    unsafe {
        let h = HWND(h.0 as *mut _);
        SetWindowLongPtrW(h, GWLP_HWNDPARENT, game.0 as isize);
        let _ = SetWindowPos(
            h,
            Some(HWND_TOP),
            rect.x + rect.width - size - margin,
            rect.y + margin,
            size,
            size,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

/// Posiciona a janela do game sobre o retângulo dado (pixels físicos de tela), sem borda e presa a esta janela.
#[tauri::command]
fn dock_game(window: WebviewWindow, dock: State<Dock>, rect: Rect) -> Result<(), String> {
    let app_hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let mut saved = dock.0.lock().unwrap();
    unsafe {
        // "grcWindow" é a classe da janela do GTA V / FiveM.
        let game = FindWindowW(w!("grcWindow"), None).map_err(|_| "game window not found; is FiveM open?")?;
        let fresh = saved.as_ref().is_none_or(|o| o.hwnd != game.0 as isize);
        if fresh {
            // Estado deixado por uma execução anterior que não chegou a soltar o game.
            let left_over = std::fs::read_to_string(state_file())
                .ok()
                .and_then(|t| toml::from_str::<Original>(&t).ok())
                .filter(|o| o.hwnd == game.0 as isize);
            let mut r = RECT::default();
            GetWindowRect(game, &mut r).map_err(|e| e.to_string())?;
            let style = left_over.map_or_else(|| GetWindowLongPtrW(game, GWL_STYLE), |o| o.style);
            let rect = left_over.map_or([r.left, r.top, r.right, r.bottom], |o| o.rect);
            let ex_style = left_over.map_or_else(|| GetWindowLongPtrW(game, GWL_EXSTYLE), |o| o.ex_style);
            // Transparente ao mouse: o game encaixado é um preview. Sem isso ele esconde o cursor
            // ao passar por cima e recebe os cliques do usuário enquanto o agente joga.
            SetWindowLongPtrW(game, GWL_EXSTYLE, ex_style | (WS_EX_LAYERED | WS_EX_TRANSPARENT).0 as isize);
            let _ = SetLayeredWindowAttributes(game, COLORREF(0), 255, LWA_ALPHA);
            let frame = (WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU).0 as isize;
            SetWindowLongPtrW(game, GWL_STYLE, (style & !frame) | WS_POPUP.0 as isize);
            // Dono = esta janela: o game fica sempre acima dela e some junto quando ela minimiza.
            SetWindowLongPtrW(game, GWLP_HWNDPARENT, app_hwnd);
            let original = Original { hwnd: game.0 as isize, style, ex_style, owner: 0, rect };
            let _ = std::fs::write(state_file(), toml::to_string(&original).unwrap_or_default());
            *saved = Some(original);
        }
        // O FiveM recria o modo de vídeo (ao aplicar settings, trocar resolução ou sair da tela de
        // carregamento) e devolve borda e dono à janela dele: o game escapava do palco e não voltava.
        // Detecta e reaplica sem borda + dono, trazendo o game de volta para cima do fxpilot.
        let frame = (WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU).0 as isize;
        let style = GetWindowLongPtrW(game, GWL_STYLE);
        let escaped = !fresh && (style & frame != 0 || GetWindowLongPtrW(game, GWLP_HWNDPARENT) != app_hwnd);
        if escaped {
            SetWindowLongPtrW(game, GWL_STYLE, (style & !frame) | WS_POPUP.0 as isize);
            SetWindowLongPtrW(game, GWLP_HWNDPARENT, app_hwnd);
        }
        if fresh || escaped {
            // Encaixe novo: aplica o estilo sem borda e traz o game para a frente. Trocar o dono não
            // muda a ordem das janelas; sem HWND_TOP, ao encaixar de novo o game ficava atrás do
            // fxpilot e o preview aparecia preto.
            SetWindowPos(game, Some(HWND_TOP), rect.x, rect.y, rect.width, rect.height, SWP_NOACTIVATE | SWP_FRAMECHANGED)
                .map_err(|e| e.to_string())?;
            place_control(&window, game, &rect);
            return Ok(());
        }
        // Acompanhando a janela: só move. Redimensionar (ou SWP_FRAMECHANGED) recria a imagem do game
        // e fazia o preview piscar a cada movimento. ASYNC: não trava a interface esperando o game.
        let mut r = RECT::default();
        let _ = GetWindowRect(game, &mut r);
        let mut flags = SWP_NOACTIVATE | SWP_NOZORDER | SWP_ASYNCWINDOWPOS;
        if r.right - r.left == rect.width && r.bottom - r.top == rect.height {
            if r.left == rect.x && r.top == rect.y {
                place_control(&window, game, &rect);
                return Ok(());
            }
            flags |= SWP_NOSIZE;
        }
        SetWindowPos(game, None, rect.x, rect.y, rect.width, rect.height, flags).map_err(|e| e.to_string())?;
        place_control(&window, game, &rect);
        Ok(())
    }
}

fn restore(app: &AppHandle) {
    if let Some(ctl) = app.get_webview_window("control") {
        let _ = ctl.hide();
    }
    if let Some(o) = app.state::<Dock>().0.lock().unwrap().take() {
        unsafe {
            let game = HWND(o.hwnd as *mut _);
            SetWindowLongPtrW(game, GWLP_HWNDPARENT, o.owner);
            SetWindowLongPtrW(game, GWL_STYLE, o.style);
            SetWindowLongPtrW(game, GWL_EXSTYLE, o.ex_style);
            let [left, top, right, bottom] = o.rect;
            let _ = SetWindowPos(game, None, left, top, right - left, bottom - top, SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED);
            let _ = std::fs::remove_file(state_file());
        }
    }
}

/// Entrega teclado e mouse ao game encaixado. Volta a ser preview (transparente ao mouse) quando o
/// usuário aperta Ctrl+Alt esquerdos ou troca de janela; a interface é avisada por "control-ended".
#[tauri::command]
fn control_game(window: WebviewWindow, dock: State<Dock>) -> Result<(), String> {
    // Chamado pelo botão da janela "control"; ao fim o foco volta para a janela principal.
    let main = window.app_handle().get_webview_window("main").ok_or("main window not found")?;
    let app = main.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let game = dock.0.lock().unwrap().as_ref().ok_or("the game is not docked")?.hwnd;
    let transparent = WS_EX_TRANSPARENT.0 as isize;
    unsafe {
        let hwnd = HWND(game as *mut _);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & !transparent);
        let _ = SetForegroundWindow(hwnd);
    }
    std::thread::spawn(move || unsafe {
        let hwnd = HWND(game as *mut _);
        // Tempo de o game virar a janela em primeiro plano.
        std::thread::sleep(Duration::from_millis(400));
        let held = |vk: u16| GetAsyncKeyState(vk as i32) < 0;
        while GetForegroundWindow() == hwnd && !(held(VK_LCONTROL.0) && held(VK_LMENU.0)) {
            std::thread::sleep(Duration::from_millis(40));
        }
        // Se o game foi solto nesse meio tempo, a janela já voltou ao estilo original.
        if window.state::<Dock>().0.lock().unwrap().as_ref().is_some_and(|o| o.hwnd == game) {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, GetWindowLongPtrW(hwnd, GWL_EXSTYLE) | transparent);
        }
        if GetForegroundWindow() == hwnd {
            // Um toque em Alt libera o SetForegroundWindow para um processo que não está em primeiro plano.
            keybd_event(VK_LMENU.0 as u8, 0, KEYBD_EVENT_FLAGS(0), 0);
            keybd_event(VK_LMENU.0 as u8, 0, KEYEVENTF_KEYUP, 0);
            let _ = SetForegroundWindow(HWND(app as *mut _));
        }
        let _ = window.app_handle().emit("control-ended", ());
    });
    Ok(())
}

/// Devolve a janela do game ao estilo, dono e posição originais.
#[tauri::command]
fn undock_game(app: AppHandle) {
    restore(&app);
}

/// Reabre a interface depois de uma atualização. A interface pede `/shutdown` ao daemon antes, para a
/// nova janela subir o daemon pelo fxpilot.exe novo.
#[tauri::command]
async fn restart_app(app: AppHandle) -> Result<(), String> {
    // Pelo nome: depois da troca o executável em execução é o fxpilot-ui.exe.old.
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.with_file_name("fxpilot-ui.exe");
    if !exe.is_file() {
        return Err("fxpilot-ui.exe not found".into());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // O daemon antigo ainda responde por ~300 ms depois do /shutdown: se a nova janela o
        // encontrasse de pé, não subiria outro e ficaria sem daemon.
        wait_daemon_exit();
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: a nova janela não depende desta.
        // Ambiente (FXPILOT_CONFIG) e pasta atual são herdados.
        std::process::Command::new(exe).creation_flags(0x0000_0008 | 0x0000_0200).spawn().map_err(|e| e.to_string())?;
        // Na thread principal, como o encaixe: solta o game antes de sair (exit não dispara CloseRequested).
        let main = handle.clone();
        handle
            .run_on_main_thread(move || {
                restore(&main);
                main.exit(0);
            })
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Espera (até 3 s) o daemon parar de escutar. Sem config legível, não há o que esperar.
fn wait_daemon_exit() {
    let Some(addr) = config_path()
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| t.parse::<toml::Table>().ok())
        .and_then(|cfg| cfg.get("daemon")?.get("listen")?.as_str()?.parse::<SocketAddr>().ok())
    else {
        return;
    };
    for _ in 0..30 {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Dock::default())
        .invoke_handler(tauri::generate_handler![daemon_info, dock_game, undock_game, control_game, restart_app])
        .on_window_event(|window, event| {
            // Fechar o fxpilot não pode levar o game junto. A janela "control" fecha junto com a principal.
            if window.label() == "main" && matches!(event, WindowEvent::CloseRequested { .. }) {
                restore(window.app_handle());
                if let Some(ctl) = window.app_handle().get_webview_window("control") {
                    let _ = ctl.destroy();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o fxpilot");
}
