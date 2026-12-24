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
/// None se não deu para saber (ex.: fora do Windows, sem `tasklist`).
pub async fn process_running(prefix: &str) -> Option<bool> {
    let out = Command::new("tasklist").args(["/FO", "CSV", "/NH"]).no_window().output().await.ok()?;
    if !out.status.success() {
        return None;
    }
    let prefix = prefix.to_lowercase();
    Some(String::from_utf8_lossy(&out.stdout).to_lowercase().lines().any(|l| l.trim_start_matches('"').starts_with(&prefix)))
}
