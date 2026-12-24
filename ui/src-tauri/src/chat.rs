//! Último recurso do desenho ou do trecho de log com recado, quando nenhuma conversa do Claude Code nesta máquina o pegou (conversa na
//! nuvem, sem plugin): cola a imagem e o recado na janela do app do Claude que a pessoa escolheu e envia. Nunca escolhe
//! sozinho: com várias janelas abertas, a da frente ou a usada por último pode ser de outro projeto. O campo do chat é achado e conferido por UI Automation; o teclado só é usado com essa janela e esse campo em foco.

use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, HWND, LPARAM};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTextPattern, TreeScope_Descendants, UIA_ControlTypePropertyId,
    UIA_EditControlTypeId, UIA_TextPatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY, VK_CONTROL,
    VK_RETURN, VK_V,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    SetForegroundWindow,
};
use windows::core::{BOOL, PWSTR};

/// CF_UNICODETEXT.
const UNICODE_TEXT: u32 = 13;
/// A imagem sobe para a conversa antes de o app aceitar o envio.
const UPLOAD: Duration = Duration::from_secs(20);

type Outcome<T> = Result<T, String>;

fn text_of(read: impl Fn(&mut [u16]) -> i32) -> String {
    let mut buffer = [0u16; 512];
    let len = read(&mut buffer).max(0) as usize;
    String::from_utf16_lossy(&buffer[..len.min(buffer.len())])
}

/// Nome do executável da janela, em minúsculas.
fn image_name(window: HWND) -> Option<String> {
    let mut pid = 0;
    let mut name = [0u16; 1024];
    let mut len = name.len() as u32;
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut pid));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let read = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(name.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        read.ok()?;
    }
    String::from_utf16_lossy(&name[..len as usize]).to_lowercase().rsplit('\\').next().map(str::to_string)
}

/// Janela do app do Claude e o título dela.
struct Chat {
    window: HWND,
    title: String,
}

fn title_of(window: HWND) -> String {
    text_of(|b| unsafe { GetWindowTextW(window, b) }).trim_end_matches(" — Claude").to_string()
}

/// Uma janela aberta do app do Claude, para a pessoa escolher.
#[derive(serde::Serialize)]
pub struct ChatWindow {
    id: isize,
    title: String,
}

/// As janelas abertas (não minimizadas) do app do Claude.
pub fn windows() -> Vec<ChatWindow> {
    open_chats().into_iter().map(|c| ChatWindow { id: c.window.0 as isize, title: c.title }).collect()
}

fn open_chats() -> Vec<Chat> {
    unsafe extern "system" fn visit(window: HWND, found: LPARAM) -> BOOL {
        let found = unsafe { &mut *(found.0 as *mut Vec<Chat>) };
        let shown = unsafe { IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() };
        // O CLI também se chama claude.exe, mas não tem janela do Chromium.
        if shown
            && text_of(|b| unsafe { GetClassNameW(window, b) }) == "Chrome_WidgetWin_1"
            && image_name(window).as_deref() == Some("claude.exe")
        {
            let title = title_of(window);
            if !title.is_empty() {
                found.push(Chat { window, title });
            }
        }
        true.into()
    }
    let mut found = Vec::new();
    let _ = unsafe { EnumWindows(Some(visit), LPARAM(&raw mut found as isize)) };
    found
}

/// Campos de mensagem da janela (o editor ProseMirror do app; pode haver um por painel aberto).
fn composers(automation: &IUIAutomation, window: HWND) -> windows::core::Result<Vec<IUIAutomationElement>> {
    let mut found = Vec::new();
    unsafe {
        let edit = automation.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(UIA_EditControlTypeId.0))?;
        let all = automation.ElementFromHandle(window)?.FindAll(TreeScope_Descendants, &edit)?;
        for i in 0..all.Length()? {
            let element = all.GetElement(i)?;
            if element.CurrentClassName()?.to_string().contains("ProseMirror") {
                found.push(element);
            }
        }
    }
    Ok(found)
}

/// Texto do campo sem o que o editor vazio devolve (quebra de linha, espaço de largura zero, objeto).
fn typed(composer: &IUIAutomationElement) -> windows::core::Result<String> {
    let pattern: IUIAutomationTextPattern = unsafe { composer.GetCurrentPatternAs(UIA_TextPatternId)? };
    let text = unsafe { pattern.DocumentRange()?.GetText(-1)? }.to_string();
    Ok(text.replace(['\u{200b}', '\u{feff}', '\u{fffc}'], "").trim().to_string())
}

fn wait<T>(limit: Duration, mut ready: impl FnMut() -> Option<T>) -> Option<T> {
    let start = Instant::now();
    loop {
        if let Some(value) = ready() {
            return Some(value);
        }
        if start.elapsed() > limit {
            return None;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn press(keys: &[VIRTUAL_KEY]) {
    let key = |vk: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: flags, ..Default::default() } },
    };
    let down = keys.iter().map(|k| key(*k, KEYBD_EVENT_FLAGS(0)));
    let up = keys.iter().rev().map(|k| key(*k, KEYEVENTF_KEYUP));
    let inputs: Vec<INPUT> = down.chain(up).collect();
    unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
}

fn copy_text(text: &str) -> windows::core::Result<()> {
    let wide: Vec<u16> = text.encode_utf16().chain([0]).collect();
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2)?;
        let target = GlobalLock(memory) as *mut u16;
        if target.is_null() {
            return Err(GetLastError().into());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), target, wide.len());
        let _ = GlobalUnlock(memory);
        // Outro programa pode estar com a área de transferência aberta por um instante.
        wait(Duration::from_secs(1), || OpenClipboard(None).ok()).ok_or_else(|| GetLastError())?;
        let set = EmptyClipboard().and_then(|()| SetClipboardData(UNICODE_TEXT, Some(HANDLE(memory.0))));
        let _ = CloseClipboard();
        set.map(|_| ())
    }
}

/// Cola no chat da janela `id` a imagem que já está na área de transferência (com `image`) e cada parte do texto, e envia. Devolve o título dela.
/// `title` é o que a pessoa viu ao escolher: se a janela já mostra outra conversa, nada é colado.
/// Um rascunho da pessoa nunca é enviado nem alterado. Bloqueia por alguns segundos: fora da thread principal.
pub fn send(id: isize, title: &str, parts: &[String], image: bool) -> Outcome<String> {
    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let result = open_chats()
        .into_iter()
        .find(|c| c.window.0 as isize == id && c.title == title)
        .ok_or_else(|| format!("the Claude window \"{title}\" is no longer open on that conversation"))
        .and_then(|chat| deliver(chat, parts, image));
    if com.is_ok() {
        unsafe { CoUninitialize() };
    }
    result
}

fn deliver(chat: Chat, parts: &[String], image: bool) -> Outcome<String> {
    let failed = |e: windows::core::Error| e.message();
    let automation: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(failed)?;
    // O Chromium só monta a árvore de acessibilidade depois do primeiro pedido.
    let find = || composers(&automation, chat.window).ok().filter(|c| !c.is_empty());
    wait(Duration::from_secs(10), find).ok_or("no chat is open in the Claude app")?;

    let in_front = || unsafe { GetForegroundWindow() } == chat.window;
    let bring = || {
        let _ = unsafe { SetForegroundWindow(chat.window) };
        wait(Duration::from_secs(1), || in_front().then_some(()))
    };
    // O Windows só deixa trocar a janela da frente quem recebeu a última entrada. Se o foco já voltou ao jogo, um
    // evento de mouse vazio (não move nem clica) cumpre essa regra.
    bring()
        .or_else(|| {
            unsafe { SendInput(&[INPUT { r#type: INPUT_MOUSE, ..Default::default() }], size_of::<INPUT>() as i32) };
            bring()
        })
        .ok_or("could not bring the Claude app to the front")?;
    // O app devolve o foco ao último campo usado; com dois chats abertos, é ele que diz qual é o certo.
    let focused = |c: &IUIAutomationElement| unsafe { c.CurrentHasKeyboardFocus() }.is_ok_and(|f| f.as_bool());
    let composer = wait(Duration::from_secs(1), || composers(&automation, chat.window).ok()?.into_iter().find(focused));
    let composer = match composer {
        Some(composer) => composer,
        None => {
            let mut all = composers(&automation, chat.window).map_err(failed)?;
            if all.len() != 1 {
                return Err("more than one chat is open in the Claude app: click in the one you want first".into());
            }
            all.remove(0)
        }
    };
    if !typed(&composer).map_err(failed)?.is_empty() {
        return Err("there is an unsent message in the Claude chat".into());
    }
    unsafe { composer.SetFocus() }.map_err(failed)?;
    let ours = || in_front() && title_of(chat.window) == chat.title && focused(&composer);
    wait(Duration::from_secs(1), || ours().then_some(())).ok_or("could not focus the Claude chat")?;

    const LEFT: &str = "it is in the Claude chat but was not sent: press Enter there";
    if image {
        press(&[VK_CONTROL, VK_V]);
    }
    let mut pasted = image;
    for part in parts {
        // O app lê a área de transferência ao receber a tecla: trocar o conteúdo cedo demais perderia o anterior.
        if pasted {
            std::thread::sleep(Duration::from_millis(800));
        }
        copy_text(part).map_err(failed)?;
        if !ours() {
            let left = if pasted { "part of the message was pasted but not sent" } else { "nothing was pasted" };
            return Err(format!("the Claude chat lost focus: {left}"));
        }
        press(&[VK_CONTROL, VK_V]);
        pasted = true;
    }
    let has_text = || typed(&composer).is_ok_and(|t| !t.is_empty());
    wait(Duration::from_secs(3), || has_text().then_some(())).ok_or(LEFT)?;
    // Enquanto a imagem (ou o texto que virou anexo) sobe, o app ignora o Enter. Num campo já vazio ele não faz nada, então repetir é seguro.
    let start = Instant::now();
    while start.elapsed() < UPLOAD {
        if !ours() {
            return Err(LEFT.into());
        }
        press(&[VK_RETURN]);
        if wait(Duration::from_millis(900), || typed(&composer).is_ok_and(|t| t.is_empty()).then_some(())).is_some() {
            return Ok(chat.title);
        }
    }
    Err(LEFT.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::FindWindowW;
    use windows::core::{PCWSTR, w};

    /// Só lê, sem foco nem teclado: `cargo test -- --ignored --nocapture` com o app do Claude aberto.
    #[test]
    #[ignore = "precisa do app do Claude aberto"]
    fn finds_the_chat() {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.unwrap();
        let automation: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.unwrap();
        for chat in open_chats() {
            let found =
                wait(Duration::from_secs(4), || composers(&automation, chat.window).ok().filter(|c| !c.is_empty())).unwrap_or_default();
            println!("{}: {} campo(s)", chat.title, found.len());
            for c in &found {
                println!("  foco={:?} vazio={}", unsafe { c.CurrentHasKeyboardFocus() }, typed(c).unwrap().is_empty());
            }
        }
    }

    /// Janela de `ui/test/chat.mjs`, que imita o campo do app: o teste nunca toca numa conversa de verdade.
    fn test_window(title: &str) -> Chat {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.unwrap();
        let name: Vec<u16> = title.encode_utf16().chain([0]).collect();
        let window = unsafe { FindWindowW(w!("Chrome_WidgetWin_1"), PCWSTR(name.as_ptr())) }.expect("janela de teste");
        Chat { window, title: title.to_string() }
    }

    /// Cola e envia de verdade, com o teclado; precisa de uma imagem já na área de transferência.
    #[test]
    #[ignore = "precisa da janela / de ui/test/chat.mjs e usa o teclado"]
    fn sends_to_the_test_window() {
        let sent = deliver(test_window("fxpilot chat test"), &["coloque isso nas estatísticas\nlinha 2 \u{1f3a8}".into()], true);
        assert_eq!(sent, Ok("fxpilot chat test".into()));
    }

    #[test]
    #[ignore = "precisa da janela /?draft de ui/test/chat.mjs e usa o foco"]
    fn refuses_a_draft() {
        let sent = deliver(test_window("fxpilot chat draft"), &["não pode sair".into()], true);
        assert_eq!(sent, Err("there is an unsent message in the Claude chat".into()));
    }
}
