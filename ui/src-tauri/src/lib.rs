//! Backend da janela do fxpilot: entrega à interface o endereço do daemon e encaixa a janela do game.

mod chat;
mod screen;
mod usage;

use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::net::{SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use windows::Win32::Foundation::{COLORREF, CloseHandle, HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DWM_THUMBNAIL_PROPERTIES, DWM_TNP_RECTDESTINATION, DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE, DWMWA_TRANSITIONS_FORCEDISABLED,
    DwmFlush, DwmRegisterThumbnail, DwmSetWindowAttribute, DwmUnregisterThumbnail, DwmUpdateThumbnailProperties,
};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
    DeleteObject, GetDC, GetDIBits, ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_LCONTROL, VK_LMENU, keybd_event,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ClipCursor, FindWindowExW, GW_HWNDPREV, GWL_EXSTYLE, GWL_STYLE, GWLP_HWNDPARENT, GetClipCursor, GetForegroundWindow, GetWindow,
    GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, LWA_ALPHA, SMTO_ABORTIFHUNG,
    SMTO_BLOCK, SW_HIDE, SWP_ASYNCWINDOWPOS, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER,
    SWP_SHOWWINDOW, SendMessageTimeoutW, SetForegroundWindow, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos, ShowWindow,
    WM_NULL, WS_CAPTION, WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
};
use windows::core::{PWSTR, w};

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

/// Jogador 1 (FiveM normal) ou 2 (segunda instância, `-cl2`), como a interface manda. O 3 e o 4 só existem no emulador.
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(try_from = "u8")]
enum Player {
    One,
    Two,
    Three,
    Four,
}

impl TryFrom<u8> for Player {
    type Error = String;
    fn try_from(n: u8) -> Result<Self, String> {
        match n {
            1 => Ok(Self::One),
            2 => Ok(Self::Two),
            3 => Ok(Self::Three),
            4 => Ok(Self::Four),
            _ => Err(format!("unknown player {n}")),
        }
    }
}

impl Player {
    const ALL: [Player; 4] = [Player::One, Player::Two, Player::Three, Player::Four];

    fn state_file(self) -> PathBuf {
        std::env::temp_dir().join(match self {
            Self::One => "fxpilot-dock.json",
            Self::Two => "fxpilot-dock-2.json",
            Self::Three => "fxpilot-dock-3.json",
            Self::Four => "fxpilot-dock-4.json",
        })
    }
}

/// O processo da janela é da segunda instância? As imagens dela se chamam `FiveM_cl2_bXXXX_GTAProcess.exe`.
unsafe fn is_second_client(window: HWND) -> bool {
    let mut pid = 0;
    let mut name = [0u16; 1024];
    let mut len = name.len() as u32;
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut pid));
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let read = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(name.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        if read.is_err() {
            return false;
        }
    }
    let path = String::from_utf16_lossy(&name[..len as usize]).to_lowercase();
    path.rsplit('\\').next().is_some_and(|image| image.starts_with("fivem_cl2_"))
}

/// Janela do game do jogador. "grcWindow" é a classe da janela do GTA V / FiveM, igual nas duas instâncias.
fn find_game(player: Player) -> Option<HWND> {
    if !matches!(player, Player::One | Player::Two) {
        return None;
    }
    let mut last = None;
    // Limite: as janelas podem mudar durante a leitura.
    for _ in 0..50 {
        let window = unsafe { FindWindowExW(None, last, w!("grcWindow"), None) }.ok()?;
        if unsafe { is_second_client(window) } == (player == Player::Two) {
            return Some(window);
        }
        last = Some(window);
    }
    None
}

/// Um estado por jogador.
struct PerPlayer<T>([Mutex<Option<T>>; Player::ALL.len()]);

impl<T> PerPlayer<T> {
    fn new() -> Self {
        Self(Player::ALL.map(|_| Mutex::new(None)))
    }

    fn of(&self, player: Player) -> &Mutex<Option<T>> {
        &self.0[player as usize]
    }
}

type Dock = PerPlayer<Original>;
type Preview = PerPlayer<Live>;

/// Imagem ao vivo do game no palco enquanto ele ainda carrega (miniatura do DWM).
struct Live {
    hwnd: isize,
    thumb: isize,
    /// Quando este hwnd apareceu pela primeira vez.
    since: Instant,
    /// Posição da janela do game antes de ir para trás do fxpilot; `None` enquanto não foi movida.
    rect: Option<[i32; 4]>,
}

/// Quanto a janela recém-criada fica sem ser tocada: movê-la logo após a criação travava o game.
const SETTLE: Duration = Duration::from_secs(10);

/// A thread da janela está processando mensagens?
unsafe fn responds(window: HWND) -> bool {
    let flags = SMTO_ABORTIFHUNG | SMTO_BLOCK;
    unsafe { SendMessageTimeoutW(window, WM_NULL, WPARAM(0), LPARAM(0), flags, 50, None) }.0 != 0
}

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
/// imagem vem de uma miniatura do DWM. Nos primeiros segundos da janela, ou enquanto ela não responde,
/// nem isso: só a miniatura. `rect` é relativo à área interna do fxpilot, em pixels físicos.
/// Devolve false enquanto a janela do game não existe.
#[tauri::command]
fn preview_game(window: WebviewWindow, preview: State<Preview>, player: Player, rect: Rect) -> Result<bool, String> {
    let app = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as *mut _);
    let mut live = preview.of(player).lock().unwrap();
    unsafe {
        let game = find_game(player);
        // Fechou, ou o FiveM recriou a janela: a miniatura antiga não serve mais.
        if live.as_ref().is_some_and(|l| game.is_none_or(|g| g.0 as isize != l.hwnd)) {
            let _ = DwmUnregisterThumbnail(live.take().unwrap().thumb);
        }
        let Some(game) = game else { return Ok(false) };
        let mut r = RECT::default();
        GetWindowRect(game, &mut r).map_err(|e| e.to_string())?;
        let (width, height) = (r.right - r.left, r.bottom - r.top);
        if live.is_none() {
            let thumb = DwmRegisterThumbnail(app, game).map_err(|e| e.to_string())?;
            *live = Some(Live { hwnd: game.0 as isize, thumb, since: Instant::now(), rect: None });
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
        let l = live.as_mut().unwrap();
        if ((r.left, r.top) != (x, y) || is_above(game, app)) && l.since.elapsed() >= SETTLE && responds(game) {
            l.rect.get_or_insert([r.left, r.top, r.right, r.bottom]);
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
fn stop_preview(app: &AppHandle, player: Player) -> Option<Live> {
    let live = app.state::<Preview>().of(player).lock().unwrap().take()?;
    unsafe {
        let _ = DwmUnregisterThumbnail(live.thumb);
    }
    Some(live)
}

/// fxpilot.toml: `--config` (o daemon abre a janela por um atalho, que não leva variáveis de ambiente),
/// FXPILOT_CONFIG ou o primeiro encontrado subindo a partir da pasta do executável.
fn config_path() -> Result<PathBuf, String> {
    if let Some(p) = std::env::args_os().skip_while(|a| a != "--config").nth(1) {
        return Ok(PathBuf::from(p));
    }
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
/// Fora da thread principal: a espera pelo daemon congelaria a janela.
#[tauri::command]
async fn daemon_info() -> Result<DaemonInfo, String> {
    tauri::async_runtime::spawn_blocking(find_or_start_daemon).await.map_err(|e| e.to_string())?
}

fn find_or_start_daemon() -> Result<DaemonInfo, String> {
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
        let up = (0..50).any(|_| {
            std::thread::sleep(Duration::from_millis(100));
            TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
        });
        if !up {
            return Err(format!("it did not start on {listen}"));
        }
    }
    Ok(DaemonInfo { url: format!("http://{listen}"), token })
}

/// Posiciona a janela do game sobre o retângulo dado (pixels físicos de tela), sem borda e presa a esta janela.
#[tauri::command]
fn dock_game(window: WebviewWindow, dock: State<Dock>, player: Player, rect: Rect) -> Result<(), String> {
    let app_hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let mut saved = dock.of(player).lock().unwrap();
    let preview = stop_preview(window.app_handle(), player);
    unsafe {
        let game = find_game(player).ok_or("game window not found; is FiveM open?")?;
        let fresh = saved.as_ref().is_none_or(|o| o.hwnd != game.0 as isize);
        if fresh {
            // Estado deixado por uma execução anterior que não chegou a soltar o game.
            let left_over = std::fs::read_to_string(player.state_file())
                .ok()
                .and_then(|t| toml::from_str::<Original>(&t).ok())
                .filter(|o| o.hwnd == game.0 as isize);
            let mut r = RECT::default();
            GetWindowRect(game, &mut r).map_err(|e| e.to_string())?;
            // O carregamento deixou a janela atrás do fxpilot: a posição original é a de antes disso.
            let before = preview
                .filter(|l| l.hwnd == game.0 as isize)
                .and_then(|l| l.rect)
                .map_or([r.left, r.top, r.right, r.bottom], |p| [p[0], p[1], p[0] + r.right - r.left, p[1] + r.bottom - r.top]);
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
            let _ = std::fs::write(player.state_file(), toml::to_string(&original).unwrap_or_default());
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
            place_overlays(&window, player, game, &rect);
            return Ok(());
        }
        // Acompanhando a janela: só move. Redimensionar (ou SWP_FRAMECHANGED) recria a imagem do game
        // e fazia o preview piscar a cada movimento. ASYNC: não trava a interface esperando o game.
        let mut r = RECT::default();
        let _ = GetWindowRect(game, &mut r);
        let mut flags = SWP_NOACTIVATE | SWP_NOZORDER | SWP_ASYNCWINDOWPOS;
        if r.right - r.left == rect.width && r.bottom - r.top == rect.height {
            if r.left == rect.x && r.top == rect.y {
                place_overlays(&window, player, game, &rect);
                return Ok(());
            }
            flags |= SWP_NOSIZE;
        }
        SetWindowPos(game, None, rect.x, rect.y, rect.width, rect.height, flags).map_err(|e| e.to_string())?;
        place_overlays(&window, player, game, &rect);
        Ok(())
    }
}

fn restore(app: &AppHandle, player: Player) {
    if let Some(l) = stop_preview(app, player)
        && let Some(rect) = l.rect
    {
        let flags = SWP_NOACTIVATE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS;
        unsafe {
            let _ = SetWindowPos(HWND(l.hwnd as *mut _), Some(HWND_TOP), rect[0], rect[1], 0, 0, flags);
        }
    }
    // O game vai sair do palco: um desenho em andamento perde o lugar.
    if app.state::<Drawing>().0.lock().unwrap().as_ref().is_some_and(|d| d.covers(player)) {
        close_drawing(app, DrawingEnded::default());
    }
    if let Some(o) = app.state::<Dock>().of(player).lock().unwrap().take() {
        unsafe {
            let game = HWND(o.hwnd as *mut _);
            SetWindowLongPtrW(game, GWLP_HWNDPARENT, o.owner);
            SetWindowLongPtrW(game, GWL_STYLE, o.style);
            SetWindowLongPtrW(game, GWL_EXSTYLE, o.ex_style);
            let [left, top, right, bottom] = o.rect;
            let _ = SetWindowPos(game, None, left, top, right - left, bottom - top, SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED);
            let _ = std::fs::remove_file(player.state_file());
        }
    }
    hide_actions(app, player);
}

/// `clip` é um retângulo não vazio e inteiro dentro de `game`?
fn is_inside(clip: &RECT, game: &RECT) -> bool {
    clip.left < clip.right
        && clip.top < clip.bottom
        && clip.left >= game.left
        && clip.top >= game.top
        && clip.right <= game.right
        && clip.bottom <= game.bottom
}

/// O FiveM chama ClipCursor no próprio retângulo sempre que a janela é movida ou redimensionada, mesmo
/// sem estar em primeiro plano, e o mouse do usuário ficava preso dentro do preview. Solta só o que for de
/// um game encaixado em modo preview; com o Control ativo (sem WS_EX_TRANSPARENT) não mexe.
fn free_cursor(app: &AppHandle) {
    for player in Player::ALL {
        // Copia o hwnd e solta o lock antes das chamadas ao Windows.
        let Some(hwnd) = app.state::<Dock>().of(player).lock().unwrap().as_ref().map(|o| o.hwnd) else { continue };
        let game = HWND(hwnd as *mut _);
        let (mut clip, mut window) = (RECT::default(), RECT::default());
        unsafe {
            if GetWindowLongPtrW(game, GWL_EXSTYLE) & WS_EX_TRANSPARENT.0 as isize != 0
                && GetWindowRect(game, &mut window).is_ok()
                && GetClipCursor(&mut clip).is_ok()
                && is_inside(&clip, &window)
            {
                let _ = ClipCursor(None);
            }
        }
    }
}

/// Entrega teclado e mouse ao game encaixado. Volta a ser preview (transparente ao mouse) quando o
/// usuário aperta Ctrl+Alt esquerdos ou troca de janela; a interface é avisada por "control-ended".
#[tauri::command]
fn control_game(window: WebviewWindow, dock: State<Dock>, player: Player) -> Result<(), String> {
    let app = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let game = dock.of(player).lock().unwrap().as_ref().ok_or("the game is not docked")?.hwnd;
    let transparent = WS_EX_TRANSPARENT.0 as isize;
    // Antes de passar o foco: sem ele, o Windows ignora o pedido de subir uma janela.
    lock_actions(window.app_handle(), player, true);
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
        if window.state::<Dock>().of(player).lock().unwrap().as_ref().is_some_and(|o| o.hwnd == game) {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, GetWindowLongPtrW(hwnd, GWL_EXSTYLE) | transparent);
        }
        if GetForegroundWindow() == hwnd {
            // Um toque em Alt libera o SetForegroundWindow para um processo que não está em primeiro plano.
            keybd_event(VK_LMENU.0 as u8, 0, KEYBD_EVENT_FLAGS(0), 0);
            keybd_event(VK_LMENU.0 as u8, 0, KEYEVENTF_KEYUP, 0);
            let _ = SetForegroundWindow(HWND(app as *mut _));
        }
        lock_actions(window.app_handle(), player, false);
        let _ = window.app_handle().emit("control-ended", player as u8 + 1);
    });
    Ok(())
}

/// Tamanho da janela dos ícones e distância até o canto do game, em pixels lógicos. A largura sobra para o
/// lembrete de como sair do Control.
const ACTIONS_SIZE: (f64, f64) = (230.0, 36.0);
const ACTIONS_MARGIN: f64 = 8.0;

/// Jogadores cuja janela de ícones já pintou: antes disso ela apareceria vazia.
#[derive(Default)]
struct ActionsReady(Mutex<[bool; Player::ALL.len()]>);

fn actions_label(player: Player) -> &'static str {
    match player {
        Player::One => "actions-1",
        Player::Two => "actions-2",
        Player::Three => "actions-3",
        Player::Four => "actions-4",
    }
}

fn actions_window(app: &AppHandle, player: Player) -> Option<HWND> {
    app.get_webview_window(actions_label(player))?.hwnd().ok().map(|h| HWND(h.0 as *mut _))
}

/// Os argumentos do navegador, os da janela principal: com outros, o WebView2 não abre outra janela na mesma pasta de dados.
/// O `--process-per-site` põe todas numa página só do sistema, em vez de um processo para cada uma; os demais são os do wry,
/// que saem quando se passa algum.
fn browser_args(app: &AppHandle) -> String {
    app.config().app.windows.iter().find(|w| w.label == "main").and_then(|w| w.additional_browser_args.clone()).unwrap_or_default()
}

/// Cria a janela transparente com o ícone Control do jogador. O FiveM é uma janela à parte e cobre
/// tudo o que a interface desenha embaixo dele, então os ícones também precisam ser uma, acima da dele.
/// Mostrar e esconder é sempre pelo Win32: o `show` do Tauri daria o foco a ela.
/// `async`: criar uma janela num comando síncrono trava no Windows.
#[tauri::command]
async fn open_actions(app: AppHandle, player: Player) -> Result<(), String> {
    if app.get_webview_window(actions_label(player)).is_some() {
        show_actions(&app);
        return Ok(());
    }
    let main = app.get_webview_window("main").ok_or("main window not found")?;
    let window = WebviewWindowBuilder::new(&app, actions_label(player), WebviewUrl::App("index.html".into()))
        .title("fxpilot game actions")
        .additional_browser_args(&browser_args(&app))
        .inner_size(ACTIONS_SIZE.0, ACTIONS_SIZE.1)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        // Dona = a janela principal: some com ela ao minimizar e não fecha junto com o FiveM.
        .owner(&main)
        .and_then(|b| b.build())
        .map_err(|e| e.to_string())?;
    let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as *mut _);
    let off: windows::core::BOOL = true.into();
    unsafe {
        // Sem o esmaecer do Windows, que deixaria os ícones na imagem congelada pelo Draw.
        let _ = DwmSetWindowAttribute(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, &raw const off as *const c_void, size_of_val(&off) as u32);
    }
    Ok(())
}

/// A página dos ícones já pintou: podem aparecer.
#[tauri::command]
fn actions_ready(app: AppHandle, ready: State<ActionsReady>, player: Player) {
    ready.0.lock().unwrap()[player as usize] = true;
    show_actions(&app);
}

/// O que está no palco no lugar do jogador: a tela do emulador ou o game encaixado.
fn on_stage(app: &AppHandle, player: Player) -> Option<HWND> {
    let screen = app.state::<Screens>().0.lock().unwrap()[player as usize];
    let window = screen.or_else(|| app.state::<Dock>().of(player).lock().unwrap().as_ref().map(|o| o.hwnd))?;
    Some(HWND(window as *mut _))
}

/// Mostra os ícones de tudo o que está no palco.
fn show_actions(app: &AppHandle) {
    for player in Player::ALL {
        let Some(game) = on_stage(app, player) else { continue };
        let mut r = RECT::default();
        if unsafe { GetWindowRect(game, &mut r) }.is_ok() {
            place_actions(app, player, game, &r);
        }
    }
}

fn hide_actions(app: &AppHandle, player: Player) {
    if let Some(actions) = actions_window(app, player) {
        unsafe {
            let _ = ShowWindow(actions, SW_HIDE);
        }
    }
}

/// Põe os ícones no canto superior esquerdo do game, logo acima dele na ordem das janelas.
fn place_actions(app: &AppHandle, player: Player, game: HWND, rect: &RECT) {
    if !app.state::<ActionsReady>().0.lock().unwrap()[player as usize] || app.state::<Drawing>().0.lock().unwrap().is_some() {
        return;
    }
    let (Some(actions), Some(main)) = (actions_window(app, player), app.get_webview_window("main")) else { return };
    // Minimizada, a janela principal já levou os ícones: mostrá-los os deixaria soltos na tela.
    if main.is_minimized().unwrap_or(false) {
        return;
    }
    let scale = main.scale_factor().unwrap_or(1.0);
    let px = |logical: f64| (logical * scale).round() as i32;
    let margin = px(ACTIONS_MARGIN);
    let width = px(ACTIONS_SIZE.0).min(rect.right - rect.left - 2 * margin);
    let flags = SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW;
    unsafe {
        let _ = SetWindowPos(actions, None, rect.left + margin, rect.top + margin, width, px(ACTIONS_SIZE.1), flags);
        // Durante o Control eles já estão acima de tudo (`lock_actions`).
        if GetWindowLongPtrW(game, GWL_EXSTYLE) & WS_EX_TRANSPARENT.0 as isize != 0 {
            raise_over(actions, game);
        }
    }
}

/// Coloca `actions` imediatamente acima de `game`. HWND_TOP os poria também na frente dos outros programas
/// quando o fxpilot está atrás deles.
unsafe fn raise_over(actions: HWND, game: HWND) {
    let above = unsafe { GetWindow(game, GW_HWNDPREV) }.ok();
    if above == Some(actions) {
        return;
    }
    let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER;
    unsafe {
        let _ = SetWindowPos(actions, Some(above.unwrap_or(HWND_TOP)), 0, 0, 0, 0, flags);
    }
}

/// Com o Control ativo o mouse é do game: os ícones o deixam passar e viram só o lembrete de como sair. O
/// game em primeiro plano subiria para cima deles, daí o "sempre visível" só enquanto dura.
fn lock_actions(app: &AppHandle, player: Player, locked: bool) {
    let Some(actions) = actions_window(app, player) else { return };
    let through = (WS_EX_LAYERED | WS_EX_TRANSPARENT).0 as isize;
    let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER;
    unsafe {
        let ex_style = GetWindowLongPtrW(actions, GWL_EXSTYLE);
        if locked {
            SetWindowLongPtrW(actions, GWL_EXSTYLE, ex_style | through);
            let _ = SetLayeredWindowAttributes(actions, COLORREF(0), 255, LWA_ALPHA);
            let _ = SetWindowPos(actions, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
            return;
        }
        SetWindowLongPtrW(actions, GWL_EXSTYLE, ex_style & !through);
        let _ = SetWindowPos(actions, Some(HWND_NOTOPMOST), 0, 0, 0, 0, flags);
    }
    // NOTOPMOST os deixa na frente do programa para o qual o usuário trocou: volta para junto do game.
    show_actions(app);
}

/// Desenho em andamento, por cima de todas as telas do palco. Um de cada vez.
struct DrawingState {
    /// O lugar de cada tela na imagem, para a página.
    places: Vec<DrawingView>,
    /// As telas congeladas e onde cada uma está agora.
    views: Vec<(Player, RECT)>,
    /// Imagem do palco ao abrir: largura e altura (u32 LE) seguidas dos pixels em RGBA.
    frame: Vec<u8>,
}

impl DrawingState {
    fn covers(&self, player: Player) -> bool {
        self.views.iter().any(|(p, _)| *p == player)
    }
}

/// O lugar da tela de um jogador na imagem do desenho.
#[derive(Serialize, Clone)]
struct DrawingView {
    player: u8,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

/// As telas dos jogadores que estão no palco.
fn views_on_stage(app: &AppHandle) -> Vec<(Player, RECT)> {
    let rect = |player: Player| {
        let mut r = RECT::default();
        unsafe { GetWindowRect(on_stage(app, player)?, &mut r) }.ok()?;
        Some((player, r))
    };
    Player::ALL.into_iter().filter_map(rect).collect()
}

/// O menor retângulo que cobre todas as telas; `None` sem nenhuma.
fn around(views: &[(Player, RECT)]) -> Option<RECT> {
    views.iter().map(|(_, r)| *r).reduce(|a, b| RECT {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    })
}

#[derive(Default)]
struct Drawing(Mutex<Option<DrawingState>>);

/// A página da janela "draw" já escuta? O `Drawing` fica travado enquanto se lê ou se muda.
#[derive(Default)]
struct DrawReady(AtomicBool);

/// Abre a janela de desenho, escondida, no primeiro desenho: quem não desenha não paga por ela.
/// `async`: criar uma janela num comando síncrono trava no Windows.
#[tauri::command]
async fn open_draw(app: AppHandle) -> Result<(), String> {
    if app.get_webview_window("draw").is_some() {
        return Ok(());
    }
    let config = app.config().app.windows.iter().find(|w| w.label == "draw").ok_or("drawing window not configured")?;
    let built = WebviewWindowBuilder::from_config(&app, config).and_then(|b| b.additional_browser_args(&browser_args(&app)).build());
    built.map(|_| ()).map_err(|e| {
        close_drawing(&app, DrawingEnded::default());
        e.to_string()
    })
}

/// A página do desenho já escuta: um desenho que começou antes dela é entregue agora.
#[tauri::command]
fn draw_ready(app: AppHandle, drawing: State<Drawing>, ready: State<DrawReady>) -> Result<(), String> {
    let state = drawing.0.lock().unwrap();
    ready.0.store(true, Ordering::Relaxed);
    state.as_ref().map_or(Ok(()), |d| app.emit_to("draw", "draw-open", &d.places)).map_err(|e| e.to_string())
}

/// Copia da tela o retângulo dado (pixels físicos). Pega o game como o usuário o vê, com a NUI.
unsafe fn capture(rect: &RECT) -> Result<Vec<u8>, String> {
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    if width <= 0 || height <= 0 {
        return Err("the game window has no size yet".into());
    }
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let copied = unsafe {
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let previous = SelectObject(memory, bitmap.into());
        let blt = BitBlt(memory, 0, 0, width, height, Some(screen), rect.left, rect.top, SRCCOPY | CAPTUREBLT);
        // O GetDIBits exige o bitmap fora do DC.
        SelectObject(memory, previous);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negativo: linhas de cima para baixo.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let lines = GetDIBits(memory, bitmap, 0, height as u32, Some(pixels.as_mut_ptr() as *mut c_void), &mut info, DIB_RGB_COLORS);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        blt.is_ok() && lines == height
    };
    if !copied {
        return Err("could not capture the game image".into());
    }
    let mut frame = Vec::with_capacity(8 + pixels.len());
    frame.extend((width as u32).to_le_bytes());
    frame.extend((height as u32).to_le_bytes());
    // O GDI entrega BGRX; o canvas espera RGBA opaco.
    for p in pixels.as_chunks_mut::<4>().0 {
        *p = [p[2], p[1], p[0], 255];
    }
    frame.extend(pixels);
    Ok(frame)
}

/// Mantém a janela de desenho exatamente por cima das telas que ela congelou, quando a de um jogador anda. O lugar
/// novo vem de quem a moveu: o game sai do lugar de forma assíncrona, e perguntar ao Windows daria o antigo.
fn place_drawing(window: &WebviewWindow, player: Player, rect: &RECT) {
    let area = {
        let drawing = window.state::<Drawing>();
        let mut state = drawing.0.lock().unwrap();
        let Some(d) = state.as_mut() else { return };
        let Some(view) = d.views.iter_mut().find(|(p, _)| *p == player) else { return };
        view.1 = *rect;
        around(&d.views)
    };
    let (Some(r), Some(Ok(h))) = (area, window.get_webview_window("draw").map(|w| w.hwnd())) else { return };
    unsafe {
        let _ = SetWindowPos(HWND(h.0 as *mut _), Some(HWND_TOP), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE);
    }
}

/// Leva junto com o game o que fica por cima dele.
fn place_overlays(window: &WebviewWindow, player: Player, game: HWND, rect: &Rect) {
    let r = RECT { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height };
    place_drawing(window, player, &r);
    place_actions(window.app_handle(), player, game, &r);
}

/// Começa um desenho: congela a imagem de todas as telas do palco e avisa a janela "draw" (ver `open_draw`), que aparece
/// (`show_drawing`) depois de pintar essa imagem.
#[tauri::command]
fn start_drawing(window: WebviewWindow, drawing: State<Drawing>, ready: State<DrawReady>) -> Result<(), String> {
    let app = window.app_handle();
    let views = views_on_stage(app);
    let area = around(&views).ok_or("no player is on the preview yet")?;
    let mut state = drawing.0.lock().unwrap();
    if state.is_some() {
        return Err("a drawing is already open".into());
    }
    // Os ícones não podem sair na imagem. Dois quadros do DWM: o que já estava a caminho e um sem eles.
    for p in Player::ALL {
        hide_actions(app, p);
    }
    let frame = unsafe {
        let _ = DwmFlush();
        let _ = DwmFlush();
        capture(&area)
    };
    let frame = match frame {
        Ok(frame) => frame,
        Err(e) => {
            drop(state);
            show_actions(app);
            return Err(e);
        }
    };
    let places: Vec<DrawingView> = views
        .iter()
        .map(|(p, r)| DrawingView {
            player: *p as u8 + 1,
            x: r.left - area.left,
            y: r.top - area.top,
            width: r.right - r.left,
            height: r.bottom - r.top,
        })
        .collect();
    if ready.0.load(Ordering::Relaxed) {
        app.emit_to("draw", "draw-open", &places).map_err(|e| e.to_string())?;
    }
    *state = Some(DrawingState { places, views, frame });
    app.emit("draw-started", ()).map_err(|e| e.to_string())
}

/// A imagem congelada, em bytes crus (o JSON seria lento para uma tela inteira).
#[tauri::command]
fn drawing_frame(drawing: State<Drawing>) -> Result<tauri::ipc::Response, String> {
    let mut state = drawing.0.lock().unwrap();
    Ok(tauri::ipc::Response::new(std::mem::take(&mut state.as_mut().ok_or("no drawing open")?.frame)))
}

/// Mostra a janela de desenho sobre o palco e dá o foco a ela, para os atalhos e o texto.
#[tauri::command]
fn show_drawing(window: WebviewWindow, drawing: State<Drawing>) -> Result<(), String> {
    let main = window.app_handle().get_webview_window("main").ok_or("main window not found")?;
    let r = drawing.0.lock().unwrap().as_ref().and_then(|d| around(&d.views)).ok_or("no drawing open")?;
    let owner = main.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let draw = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as *mut _);
    unsafe {
        // Dono = a janela principal, e não o game: se o FiveM fechar, o Windows levaria esta janela junto.
        SetWindowLongPtrW(draw, GWLP_HWNDPARENT, owner);
        SetWindowPos(draw, Some(HWND_TOP), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE).map_err(|e| e.to_string())?;
    }
    // `show`, e não SWP_SHOWWINDOW: o `hide` do Tauri ignora uma janela que ele não sabe que está visível.
    window.show().and_then(|_| window.set_focus()).map_err(|e| e.to_string())
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct DrawingEnded {
    sent: bool,
    copied: bool,
    /// Conversa do Claude que recebeu o desenho na hora.
    sent_to: Option<String>,
    /// Por que o desenho não entrou em nenhum chat.
    problem: Option<String>,
}

/// Fecha a janela de desenho e avisa a interface se ele foi enviado e copiado.
fn close_drawing(app: &AppHandle, ended: DrawingEnded) {
    if app.state::<Drawing>().0.lock().unwrap().take().is_none() {
        return;
    }
    // O foco volta antes de esconder: senão o Windows ativaria outra janela qualquer.
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_focus();
    }
    if let Some(draw) = app.get_webview_window("draw") {
        let _ = draw.hide();
    }
    show_actions(app);
    let _ = app.emit("draw-ended", ended);
}

#[tauri::command]
fn end_drawing(app: AppHandle, sent: bool, copied: bool, sent_to: Option<String>, problem: Option<String>) {
    close_drawing(&app, DrawingEnded { sent, copied, sent_to, problem });
}

/// Janelas abertas do app do Claude, para a pessoa escolher o destino.
#[tauri::command]
fn chat_windows() -> Vec<chat::ChatWindow> {
    chat::windows()
}

/// Cola o recado, em partes, (com `image`, antes dele a imagem copiada) na janela escolhida do app do Claude e envia; devolve o título dela.
#[tauri::command]
async fn paste_in_chat(id: isize, title: String, parts: Vec<String>, image: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || chat::send(id, &title, &parts, image)).await.map_err(|e| e.to_string())?
}

/// Devolve a janela do game ao estilo, dono e posição originais.
#[tauri::command]
fn undock_game(app: AppHandle, player: Player) {
    restore(&app, player);
}

/// A tela do emulador que está no palco, de cada jogador.
#[derive(Default)]
struct Screens(Mutex<[Option<isize>; Player::ALL.len()]>);

/// Encaixa a tela de um jogador simulado (`rect` a partir da área interna, em pixels físicos).
#[tauri::command]
fn dock_screen(
    window: WebviewWindow,
    screens: State<Screens>,
    player: Player,
    screen: isize,
    rect: Rect,
    focus: bool,
) -> Result<(), String> {
    let app = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as *mut _);
    // Com outra janela em uso, o teclado fica nela.
    let focus = focus && unsafe { GetForegroundWindow() } == app;
    screen::dock(app, HWND(screen as *mut _), [rect.x, rect.y, rect.width, rect.height], focus)?;
    screens.0.lock().unwrap()[player as usize] = Some(screen);
    follow_screens(&window);
    Ok(())
}

/// Leva os ícones e o desenho para cima das telas do emulador. Elas são filhas da janela principal e andam
/// sozinhas com ela; o que fica por cima, não.
fn follow_screens(window: &WebviewWindow) {
    for player in Player::ALL {
        let Some(screen) = window.state::<Screens>().0.lock().unwrap()[player as usize] else { continue };
        let screen = HWND(screen as *mut _);
        let mut r = RECT::default();
        if unsafe { GetWindowRect(screen, &mut r) }.is_ok() {
            place_overlays(window, player, screen, &Rect { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top });
        }
    }
}

#[tauri::command]
fn undock_screen(app: AppHandle, player: Player, screen: isize) {
    // Se o jogador já tem outra tela no palco, os ícones e o desenho são dela.
    let last = app.state::<Screens>().0.lock().unwrap()[player as usize].take_if(|s| *s == screen).is_some();
    if last {
        // Um desenho em andamento perde o lugar.
        if app.state::<Drawing>().0.lock().unwrap().as_ref().is_some_and(|d| d.covers(player)) {
            close_drawing(&app, DrawingEnded::default());
        }
        hide_actions(&app, player);
    }
    screen::undock(HWND(screen as *mut _));
}

/// Solta todas as telas: como filhas da janela, morreriam com ela.
fn undock_screens(app: &AppHandle) {
    for screen in std::mem::take(&mut *app.state::<Screens>().0.lock().unwrap()).into_iter().flatten() {
        screen::undock(HWND(screen as *mut _));
    }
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
        // Ambiente (FXPILOT_CONFIG) e pasta atual são herdados; o --config é repassado.
        std::process::Command::new(exe)
            .args(std::env::args_os().skip(1))
            .creation_flags(0x0000_0008 | 0x0000_0200)
            .spawn()
            .map_err(|e| e.to_string())?;
        // Na thread principal, como o encaixe: solta o game antes de sair (exit não dispara CloseRequested).
        let main = handle.clone();
        handle
            .run_on_main_thread(move || {
                for player in Player::ALL {
                    restore(&main, player);
                }
                undock_screens(&main);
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
    if let Some((profile, browser_args)) = screen::requested() {
        // Sem console: o simulador lê o motivo e abre o navegador dele.
        return screen::run(profile, &browser_args).unwrap_or_else(|e| {
            eprintln!("{e}");
            std::process::exit(1)
        });
    }
    tauri::Builder::default()
        .manage(Dock::new())
        .manage(Preview::new())
        .manage(Drawing::default())
        .manage(DrawReady::default())
        .manage(Screens::default())
        .manage(ActionsReady::default())
        .manage(usage::LastUsage::default())
        .setup(|app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    free_cursor(&handle);
                    std::thread::sleep(Duration::from_millis(100));
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            daemon_info,
            usage::usage,
            preview_game,
            dock_game,
            undock_game,
            dock_screen,
            undock_screen,
            control_game,
            open_actions,
            actions_ready,
            open_draw,
            draw_ready,
            start_drawing,
            drawing_frame,
            show_drawing,
            end_drawing,
            chat_windows,
            paste_in_chat,
            restart_app
        ])
        .on_window_event(|window, event| {
            // Alt+F4 na janela de desenho só cancela o desenho; destruída, ela não abriria de novo.
            if window.label() == "draw"
                && let WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                close_drawing(window.app_handle(), DrawingEnded::default());
            }
            // Alt+F4 com o foco nos ícones: eles continuam sobre o game.
            if window.label().starts_with("actions-")
                && let WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
            }
            if window.label() == "main"
                && matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_))
                && let Some(main) = window.app_handle().get_webview_window("main")
            {
                follow_screens(&main);
            }
            // Fechar o fxpilot não pode levar o game junto. As janelas por cima dele fecham junto com a principal.
            if window.label() == "main" && matches!(event, WindowEvent::CloseRequested { .. }) {
                for player in Player::ALL {
                    restore(window.app_handle(), player);
                }
                undock_screens(window.app_handle());
                for label in Player::ALL.map(actions_label).into_iter().chain(["draw"]) {
                    if let Some(overlay) = window.app_handle().get_webview_window(label) {
                        let _ = overlay.destroy();
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o fxpilot");
}
