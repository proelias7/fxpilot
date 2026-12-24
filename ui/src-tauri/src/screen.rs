//! A tela de um jogador simulado: a página das NUIs dele num WebView2, dentro de uma janela sem borda que o
//! simulador abre (`fxpilot-ui --screen`) no lugar de um navegador sem janela. O agente fala com a página pelo
//! DevTools, e a janela do fxpilot a encaixa no palco: é a mesma página para os dois, e o mouse, o teclado e o
//! arrastar chegam a ela direto do Windows. Fora do palco ela continua viva, fora da área visível do monitor.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::WindowBuilder;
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
use wry::{NewWindowResponse, WebContext, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

/// Título da janela. O fxpilot o confere antes de encaixar e, ao procurar a própria interface entre os processos
/// (src/ui.rs), sabe que esta não é ela.
const TITLE: &str = "fxpilot screen";
/// Tamanho da tela simulada, o mesmo de SCREEN em sim/src/drawn.ts. Encaixada menor, a própria página encolhe as NUIs.
const SIZE: (i32, i32) = (1920, 1080);
/// Longe de qualquer monitor. Escondida de verdade, a página pararia de animar.
const AWAY: i32 = -20_000;

/// `--screen <pasta do perfil> <argumentos do navegador>...`
pub fn requested() -> Option<(PathBuf, String)> {
    let mut args = std::env::args_os().skip(1);
    if args.next()? != "--screen" {
        return None;
    }
    let profile = PathBuf::from(args.next()?);
    Some((profile, args.collect::<Vec<OsString>>().join(" ".as_ref()).to_string_lossy().into_owned()))
}

/// Abre a tela e vive até a entrada fechar: o simulador morreu. Na saída vai uma linha de JSON com o número da
/// janela e, depois, uma a cada vez que ela ganha ou perde o teclado.
pub fn run(profile: PathBuf, browser_args: &str) -> Result<(), Box<dyn std::error::Error>> {
    // Quem abriu o fxpilot pode ser outro programa de WebView2, que passa estas variáveis adiante. Mesmo vazias elas
    // valem mais do que o que se pede aqui: a tela cairia na pasta da janela do fxpilot, e o WebView2 a recusa.
    for (name, _) in std::env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("WEBVIEW2_")) {
        // SAFETY: na partida, antes de qualquer outra thread.
        unsafe { std::env::remove_var(name) };
    }
    let events = EventLoop::new();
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
        .build(&events)?;
    let hwnd = HWND(window.hwnd() as *mut _);
    let mut context = WebContext::new(Some(profile));
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_additional_browser_args(browser_args)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_general_autofill_enabled(false)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_focused(false)
        .with_url("about:blank")
        .build(&window)?;
    let controller: ICoreWebView2Controller3 = webview.controller().cast()?;
    let core: ICoreWebView2_8 = webview.webview().cast()?;
    unsafe {
        // Um pixel da página é um da tela, em qualquer escala do monitor.
        controller.SetShouldDetectMonitorScaleChanges(false)?;
        controller.SetRasterizationScale(1.0)?;
        for focused in [true, false] {
            let told = FocusChangedEventHandler::create(Box::new(move |_, _| {
                tell(&format!("{{\"focused\":{focused}}}"));
                Ok(())
            }));
            let mut token = 0;
            if focused {
                controller.add_GotFocus(&told, &mut token)?
            } else {
                controller.add_LostFocus(&told, &mut token)?
            };
        }
        park(hwnd);
    }
    // Som, só para quem está vendo.
    let mute = move || unsafe {
        let _ = core.SetIsMuted(!is_docked(hwnd));
    };
    mute();
    tell(&format!("{{\"window\":{}}}", hwnd.0 as isize));
    std::thread::spawn(|| {
        let _ = std::io::stdin().read_to_end(&mut Vec::new());
        std::process::exit(0);
    });
    events.run(move |event, _, flow| {
        // Vivos enquanto a janela estiver.
        let _ = (&webview, &window);
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::Resized(_) | WindowEvent::Moved(_), .. } => mute(),
            // Alt+F4 com o teclado na tela é para o fxpilot, e não para o jogador simulado.
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => unsafe {
                let root = GetAncestor(hwnd, GA_ROOT);
                if root != hwnd {
                    let _ = PostMessageW(Some(root), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
            },
            _ => {}
        }
    });
}

fn tell(line: &str) {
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
