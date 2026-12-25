//! As telas dos jogadores simulados: a página das NUIs de cada um num WebView2, dentro de uma janela sem borda que o
//! simulador pede (`fxpilot-ui --screens`) no lugar de um navegador sem janela. O agente fala com a página pelo
//! DevTools, e a janela do fxpilot a encaixa no palco: é a mesma página para os dois, e o mouse, o teclado e o
//! arrastar chegam a ela direto do Windows. Fora do palco ela continua viva, fora da área visível do monitor.
//! Um processo só cuida de todas: elas dividem o navegador, e cada uma tem o próprio perfil, com a sua sessão.

use std::collections::HashMap;
use std::error::Error;
use std::ffi::OsString;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder};
use webview2_com::FocusChangedEventHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_8, ICoreWebView2Controller3};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GWL_EXSTYLE, GWL_STYLE, GetAncestor, GetParent, GetWindowLongPtrW, GetWindowTextW, HWND_TOP, IsWindow, PostMessageW,
    SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW, SetParent, SetWindowLongPtrW, SetWindowPos, WM_CLOSE, WS_CHILD,
    WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP, WS_VISIBLE,
};
use windows_core::Interface;
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

/// Título das janelas. O fxpilot o confere antes de encaixar e, ao procurar a própria interface entre os processos
/// (src/ui.rs), sabe que estas não são ela.
const TITLE: &str = "fxpilot screen";
/// Tamanho da tela simulada, o mesmo de SCREEN em sim/src/window.ts. Encaixada menor, a própria página encolhe as NUIs.
const SIZE: (i32, i32) = (1920, 1080);
/// Longe de qualquer monitor. Escondida de verdade, a página pararia de animar.
const AWAY: i32 = -20_000;

/// Uma linha da entrada, do simulador (sim/src/window.ts).
#[derive(Debug, PartialEq)]
enum Order {
    /// `open <nome> <url>`: uma tela nova.
    Open(String, String),
    /// `close <nome>`
    Close(String),
    /// `mute <nome> on|off`: cala a tela, ou a deixa soar de novo.
    Mute(String, bool),
}

impl Order {
    fn parse(line: &str) -> Option<Self> {
        let mut words = line.split_whitespace();
        match (words.next()?, words.next()?, words.next()) {
            ("open", name, Some(url)) => Some(Self::Open(name.into(), url.into())),
            ("close", name, None) => Some(Self::Close(name.into())),
            ("mute", name, Some(mute @ ("on" | "off"))) => Some(Self::Mute(name.into(), mute == "on")),
            _ => None,
        }
    }
}

struct Screen {
    core: ICoreWebView2_8,
    // Nesta ordem: a página fecha antes da janela dela.
    _webview: WebView,
    window: Window,
    /// Calada a pedido.
    muted: bool,
}

impl Screen {
    /// Som, só para quem está vendo e não a calou.
    fn mute(&self) {
        unsafe {
            let _ = self.core.SetIsMuted(self.muted || !is_docked(handle(&self.window)));
        }
    }
}

fn handle(window: &Window) -> HWND {
    HWND(window.hwnd() as *mut _)
}

/// `--screens <pasta do perfil> <argumentos do navegador>...`
pub fn requested() -> Option<(PathBuf, String)> {
    let mut args = std::env::args_os().skip(1);
    if args.next()? != "--screens" {
        return None;
    }
    let profile = PathBuf::from(args.next()?);
    Some((profile, args.collect::<Vec<OsString>>().join(" ".as_ref()).to_string_lossy().into_owned()))
}

/// Abre e fecha as telas que a entrada pede, até ela fechar: o simulador morreu. Na saída vai uma linha de JSON por
/// tela, com o número da janela ou o motivo de não ter aberto, e uma a cada vez que ela ganha ou perde o teclado.
pub fn run(profile: PathBuf, browser_args: &str) -> Result<(), Box<dyn Error>> {
    // Quem abriu o fxpilot pode ser outro programa de WebView2, que passa estas variáveis adiante. Mesmo vazias elas
    // valem mais do que o que se pede aqui: as telas cairiam na pasta da janela do fxpilot, e o WebView2 a recusa.
    for (name, _) in std::env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("WEBVIEW2_")) {
        // SAFETY: na partida, antes de qualquer outra thread.
        unsafe { std::env::remove_var(name) };
    }
    let events = EventLoopBuilder::<Order>::with_user_event().build();
    let orders = events.create_proxy();
    std::thread::spawn(move || {
        for order in std::io::stdin().lock().lines().map_while(Result::ok).filter_map(|line| Order::parse(&line)) {
            let _ = orders.send_event(order);
        }
        std::process::exit(0);
    });
    let browser_args = browser_args.to_string();
    let mut context = WebContext::new(Some(profile));
    let mut screens = HashMap::<String, Screen>::new();
    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Order::Open(name, url)) => {
                let told = match open(target, &mut context, &browser_args, &name, &url) {
                    Ok(screen) => {
                        let window = handle(&screen.window).0 as isize;
                        screens.insert(name.clone(), screen);
                        serde_json::json!({ "page": name, "window": window })
                    }
                    Err(e) => serde_json::json!({ "page": name, "error": e.to_string() }),
                };
                tell(&told);
            }
            Event::UserEvent(Order::Close(name)) => drop(screens.remove(&name)),
            Event::UserEvent(Order::Mute(name, muted)) => {
                if let Some(screen) = screens.get_mut(&name) {
                    screen.muted = muted;
                    screen.mute();
                }
            }
            Event::WindowEvent { window_id, event, .. } => {
                let Some(screen) = screens.values().find(|s| s.window.id() == window_id) else { return };
                match event {
                    WindowEvent::Resized(_) | WindowEvent::Moved(_) => screen.mute(),
                    // Alt+F4 com o teclado na tela é para o fxpilot, e não para o jogador simulado.
                    WindowEvent::CloseRequested => unsafe {
                        let hwnd = handle(&screen.window);
                        let root = GetAncestor(hwnd, GA_ROOT);
                        if root != hwnd {
                            let _ = PostMessageW(Some(root), WM_CLOSE, WPARAM(0), LPARAM(0));
                        }
                    },
                    _ => {}
                }
            }
            _ => {}
        }
    });
}

fn open(
    target: &EventLoopWindowTarget<Order>,
    context: &mut WebContext,
    browser_args: &str,
    name: &str,
    url: &str,
) -> Result<Screen, Box<dyn Error>> {
    let window = WindowBuilder::new()
        .with_title(TITLE)
        .with_decorations(false)
        .with_undecorated_shadow(false)
        .with_resizable(false)
        .with_visible(false)
        .with_focused(false)
        .with_skip_taskbar(true)
        .with_drag_and_drop(false)
        .with_inner_size(PhysicalSize::new(SIZE.0, SIZE.1))
        .with_position(PhysicalPosition::new(AWAY, AWAY))
        .build(target)?;
    let webview = WebViewBuilder::new_with_web_context(context)
        .with_additional_browser_args(browser_args)
        .with_profile_name(name)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_general_autofill_enabled(false)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_focused(false)
        .with_url(url)
        .build(&window)?;
    let controller: ICoreWebView2Controller3 = webview.controller().cast()?;
    let core: ICoreWebView2_8 = webview.webview().cast()?;
    unsafe {
        // Um pixel da página é um da tela, em qualquer escala do monitor.
        controller.SetShouldDetectMonitorScaleChanges(false)?;
        controller.SetRasterizationScale(1.0)?;
        for focused in [true, false] {
            let line = serde_json::json!({ "page": name, "focused": focused });
            let told = FocusChangedEventHandler::create(Box::new(move |_, _| {
                tell(&line);
                Ok(())
            }));
            let mut token = 0;
            if focused {
                controller.add_GotFocus(&told, &mut token)?
            } else {
                controller.add_LostFocus(&told, &mut token)?
            };
        }
        park(handle(&window));
    }
    let screen = Screen { core, _webview: webview, window, muted: false };
    screen.mute();
    Ok(screen)
}

fn tell(line: &serde_json::Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}").and_then(|()| out.flush());
}

unsafe fn is_docked(screen: HWND) -> bool {
    unsafe { GetWindowLongPtrW(screen, GWL_STYLE) & WS_CHILD.0 as isize != 0 }
}

/// É mesmo a janela de uma tela? O número pode ser de uma que já fechou.
unsafe fn is_screen(window: HWND) -> bool {
    let mut title = [0u16; 32];
    unsafe {
        let length = GetWindowTextW(window, &mut title);
        IsWindow(Some(window)).as_bool() && String::from_utf16_lossy(&title[..length as usize]) == TITLE
    }
}

/// Encaixa a tela em `app`, no retângulo dado (pixels físicos, a partir da área interna dela). Como janela
/// filha, ela acompanha a do fxpilot sem atraso. Com `focus`, recebe o teclado.
pub fn dock(app: HWND, screen: HWND, [x, y, width, height]: [i32; 4], focus: bool) -> Result<(), String> {
    unsafe {
        if !is_screen(screen) {
            return Err("the simulated screen is gone".into());
        }
        if GetParent(screen).ok() != Some(app) || !is_docked(screen) {
            let ex_style = GetWindowLongPtrW(screen, GWL_EXSTYLE);
            SetWindowLongPtrW(screen, GWL_EXSTYLE, ex_style & !((WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE).0 as isize));
            // O estilo vem antes: uma janela popup com pai continuaria sendo uma janela à parte.
            SetWindowLongPtrW(screen, GWL_STYLE, (WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN).0 as isize);
            SetParent(screen, Some(app)).map_err(|e| e.to_string())?;
        }
        SetWindowPos(screen, Some(HWND_TOP), x, y, width, height, SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW)
            .map_err(|e| e.to_string())?;
        if focus {
            let _ = SetFocus(Some(screen));
        }
        Ok(())
    }
}

/// Tira a tela do palco, sem fechá-la: o agente continua usando a página.
pub fn undock(screen: HWND) {
    unsafe {
        if is_screen(screen) && is_docked(screen) {
            let _ = SetParent(screen, None);
            park(screen);
        }
    }
}

/// Solta, no tamanho inteiro e fora do monitor, sem aparecer na barra de tarefas nem no Alt+Tab.
unsafe fn park(screen: HWND) {
    let flags = SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW;
    unsafe {
        SetWindowLongPtrW(screen, GWL_STYLE, (WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN).0 as isize);
        SetWindowLongPtrW(screen, GWL_EXSTYLE, (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE).0 as isize);
        let _ = SetWindowPos(screen, None, AWAY, AWAY, SIZE.0, SIZE.1, flags);
    }
}

#[cfg(test)]
mod tests {
    use super::Order;

    #[test]
    fn mute_so_aceita_on_ou_off() {
        assert_eq!(Order::parse("mute 1-1 on"), Some(Order::Mute("1-1".into(), true)));
        assert_eq!(Order::parse("mute 1-1 off"), Some(Order::Mute("1-1".into(), false)));
        assert_eq!(Order::parse("mute 1-1 sim"), None);
        assert_eq!(Order::parse("mute 1-1"), None);
    }
}
