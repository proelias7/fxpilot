//! Backend da janela do fxpilot: entrega à interface o endereço do daemon e encaixa a janela do game.

use serde::{Deserialize, Serialize};
use std::net::TcpStream;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use windows::Win32::Foundation::{COLORREF, HWND, RECT};
use windows::Win32::Graphics::Dwm::{
    DWM_THUMBNAIL_PROPERTIES, DWM_TNP_RECTDESTINATION, DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE, DwmRegisterThumbnail,
    DwmUnregisterThumbnail, DwmUpdateThumbnailProperties,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_LCONTROL, VK_LMENU, keybd_event,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GW_HWNDPREV, GWL_EXSTYLE, GWL_STYLE, GWLP_HWNDPARENT, GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowRect,
    HWND_TOP, LWA_ALPHA, SWP_ASYNCWINDOWPOS, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
    SetForegroundWindow, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos, WS_CAPTION, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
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

/// Imagem ao vivo do game no palco enquanto ele ainda carrega (miniatura do DWM).
struct Live {
    hwnd: isize,
    thumb: isize,
    /// Posição da janela do game antes de ir para trás do fxpilot.
    rect: [i32; 4],
}

#[derive(Default)]
struct Preview(Mutex<Option<Live>>);

/// `game` está acima de `app` na ordem das janelas?
unsafe fn is_above(game: HWND, app: HWND) -> bool {
    let mut next = unsafe { GetWindow(app, GW_HWNDPREV) };
    // Limite: a ordem pode mudar durante a leitura.
    for _ in 0..500 {
        match next {
            Ok(h) if h == game => return true,
            Ok(h) => next = unsafe { GetWindow(h, GW_HWNDPREV) },
            Err(_) => return false,
        }
    }
    false
}

/// Mostra o game no palco antes de ele entrar no servidor. Trocar estilo, dono ou tamanho da janela dele
/// durante o carregamento o trava; aqui ela só é movida, sem esperar resposta, para trás do fxpilot, e a
/// imagem vem de uma miniatura do DWM. `rect` é relativo à área interna do fxpilot, em pixels físicos.
/// Devolve false enquanto a janela do game não existe.
#[tauri::command]
fn preview_game(window: WebviewWindow, preview: State<Preview>, rect: Rect) -> Result<bool, String> {
    let app = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as *mut _);
    let mut live = preview.0.lock().unwrap();
    unsafe {
        let game = FindWindowW(w!("grcWindow"), None).ok();
        // Fechou, ou o FiveM recriou a janela: a miniatura antiga não serve mais.
        if live.as_ref().is_some_and(|l| game.is_none_or(|g| g.0 as isize != l.hwnd)) {
            let _ = DwmUnregisterThumbnail(live.take().unwrap().thumb);
        }
        let Some(game) = game else { return Ok(false) };
        let mut r = RECT::default();
        GetWindowRect(game, &mut r).map_err(|e| e.to_string())?;
        let (width, height) = (r.right - r.left, r.bottom - r.top);
        let fresh = live.is_none();
        if fresh {
            let thumb = DwmRegisterThumbnail(app, game).map_err(|e| e.to_string())?;
            *live = Some(Live { hwnd: game.0 as isize, thumb, rect: [r.left, r.top, r.right, r.bottom] });
            grow_to_cover(&window, width, height);
        }
        let props = DWM_THUMBNAIL_PROPERTIES {
            dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_VISIBLE | DWM_TNP_SOURCECLIENTAREAONLY,
            rcDestination: RECT { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height },
            fVisible: true.into(),
            fSourceClientAreaOnly: true.into(),
            ..Default::default()
        };
        DwmUpdateThumbnailProperties(live.as_ref().unwrap().thumb, &props).map_err(|e| e.to_string())?;
        // Minimizada, a janela fica fora da tela: não persegue essa posição.
        if window.is_minimized().unwrap_or(false) {
            return Ok(true);
        }
        let mut a = RECT::default();
        GetWindowRect(app, &mut a).map_err(|e| e.to_string())?;
        let x = a.left + (a.right - a.left - width) / 2;
        let y = a.top + (a.bottom - a.top - height) / 2;
        if (r.left, r.top) != (x, y) || is_above(game, app) {
            let had_focus = GetForegroundWindow() == game;
            let _ = SetWindowPos(game, Some(app), x, y, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS);
            if had_focus {
                let _ = SetForegroundWindow(app);
            }
        }
    }
    Ok(true)
}

/// Aumenta o fxpilot para esconder a janela do game atrás dele, sem passar do monitor.
fn grow_to_cover(window: &WebviewWindow, width: i32, height: i32) {
    if window.is_maximized().unwrap_or(true) {
        return;
    }
    let (Ok(outer), Ok(inner), Ok(Some(monitor))) = (window.outer_size(), window.inner_size(), window.current_monitor()) else { return };
    let limit = monitor.work_area().size;
    let missing = |game: i32, outer: u32, limit: u32| (game.max(0) as u32).min(limit).saturating_sub(outer);
    let (dw, dh) = (missing(width, outer.width, limit.width), missing(height, outer.height, limit.height));
    if dw > 0 || dh > 0 {
        let _ = window.set_size(tauri::PhysicalSize::new(inner.width + dw, inner.height + dh));
    }
}

/// Tira a miniatura do palco e devolve a posição que o game tinha.
fn stop_preview(app: &AppHandle) -> Option<Live> {
    let live = app.state::<Preview>().0.lock().unwrap().take()?;
    unsafe {
        let _ = DwmUnregisterThumbnail(live.thumb);
    }
    Some(live)
}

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
    let preview = stop_preview(window.app_handle());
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
            // O carregamento deixou a janela atrás do fxpilot: a posição original é a de antes disso.
            let before = preview.filter(|l| l.hwnd == game.0 as isize).map_or([r.left, r.top, r.right, r.bottom], |l| {
                [l.rect[0], l.rect[1], l.rect[0] + r.right - r.left, l.rect[1] + r.bottom - r.top]
            });
            let style = left_over.map_or_else(|| GetWindowLongPtrW(game, GWL_STYLE), |o| o.style);
            let rect = left_over.map_or(before, |o| o.rect);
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
    if let Some(l) = stop_preview(app) {
        let flags = SWP_NOACTIVATE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS;
        unsafe {
            let _ = SetWindowPos(HWND(l.hwnd as *mut _), Some(HWND_TOP), l.rect[0], l.rect[1], 0, 0, flags);
        }
    }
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Dock::default())
        .manage(Preview::default())
        .invoke_handler(tauri::generate_handler![daemon_info, preview_game, dock_game, undock_game, control_game])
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
