//! Processos filhos sem janela de console (no Windows). Fora do Windows não faz nada,
//! o que permite compilar e testar o fxpilot em Linux (CI).

use tokio::process::{Child, Command};

pub trait NoWindow {
    /// Aplica CREATE_NO_WINDOW no Windows; no-op nas outras plataformas.
    fn no_window(&mut self) -> &mut Self;
}

impl NoWindow for Command {
    #[cfg(windows)]
    fn no_window(&mut self) -> &mut Self {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        self.creation_flags(CREATE_NO_WINDOW)
    }

    #[cfg(not(windows))]
    fn no_window(&mut self) -> &mut Self {
        self
    }
}

/// Amarra a este processo o filho e tudo o que ele abrir: caem juntos, mesmo que este seja morto à força ou que o
/// filho tenha travado.
#[cfg(windows)]
pub fn tie(child: &Child) {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    /// JOBOBJECT_EXTENDED_LIMIT_INFORMATION; só o `flags` importa.
    #[repr(C)]
    #[derive(Default)]
    struct Limits {
        times: [i64; 2],
        flags: u32,
        sets: [usize; 2],
        processes: u32,
        affinity: usize,
        classes: [u32; 2],
        io: [u64; 6],
        memory: [usize; 4],
    }
    const EXTENDED_LIMITS: i32 = 9;
    const KILL_ON_JOB_CLOSE: u32 = 0x2000;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(security: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(job: *mut c_void, class: i32, info: *const c_void, length: u32) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
    }
    /// O Windows fecha o job quando este processo acaba, e com ele quem estiver dentro.
    static JOB: OnceLock<isize> = OnceLock::new();
    let job = *JOB.get_or_init(|| {
        let limits = Limits { flags: KILL_ON_JOB_CLOSE, ..Limits::default() };
        // SAFETY: os limites têm o tamanho que a classe pede e vivem durante a chamada.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            SetInformationJobObject(job, EXTENDED_LIMITS, (&raw const limits).cast(), size_of::<Limits>() as u32);
            job as isize
        }
    });
    // SAFETY: o handle do filho vale enquanto `child` existir. Se falhar, resta o aviso pela entrada dele.
    let tied = child.raw_handle().is_some_and(|process| unsafe { AssignProcessToJobObject(job as *mut c_void, process) } != 0);
    if !tied {
        eprintln!("fxpilot: não amarrei o emulador ao daemon: {}", std::io::Error::last_os_error());
    }
}

#[cfg(not(windows))]
pub fn tie(_child: &Child) {}

/// Algum processo cujo nome de imagem começa com `prefix` (sem diferenciar maiúsculas) está de pé?
/// None se não deu para saber (ex.: fora do Windows). Pergunta direto ao Windows: o `tasklist` escreve a lista de
/// poucos em poucos bytes, e lê-la a cada 3 s, com o FiveM aberto, custava 40% de um núcleo.
#[cfg(windows)]
pub fn process_running(prefix: &str) -> Option<bool> {
    use std::ffi::c_void;

    /// PROCESSENTRY32W.
    #[repr(C)]
    struct Entry {
        size: u32,
        usage: u32,
        pid: u32,
        heap: usize,
        module: u32,
        threads: u32,
        parent: u32,
        priority: i32,
        flags: u32,
        name: [u16; 260],
    }
    const PROCESSES: u32 = 2;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> *mut c_void;
        fn Process32FirstW(snapshot: *mut c_void, entry: *mut Entry) -> i32;
        fn Process32NextW(snapshot: *mut c_void, entry: *mut Entry) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    let prefix = prefix.to_lowercase();
    let mut entry = Entry {
        size: size_of::<Entry>() as u32,
        usage: 0,
        pid: 0,
        heap: 0,
        module: 0,
        threads: 0,
        parent: 0,
        priority: 0,
        flags: 0,
        name: [0; 260],
    };
    // SAFETY: `entry` tem o formato e o tamanho que as chamadas pedem, e o handle só é usado até o CloseHandle.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(PROCESSES, 0);
        // INVALID_HANDLE_VALUE
        if snapshot as isize == -1 {
            return None;
        }
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        let listed = more;
        let mut found = false;
        while more && !found {
            let end = entry.name.iter().position(|c| *c == 0).unwrap_or(entry.name.len());
            found = String::from_utf16_lossy(&entry.name[..end]).to_lowercase().starts_with(&prefix);
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
        listed.then_some(found)
    }
}

#[cfg(not(windows))]
pub fn process_running(_prefix: &str) -> Option<bool> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn acha_um_processo_pelo_comeco_do_nome() {
        assert_eq!(process_running("EXPLORER"), Some(true));
        assert_eq!(process_running("fxpilot-nao-existe"), Some(false));
    }
}
