//! Processos filhos sem janela de console (no Windows). Fora do Windows não faz nada,
//! o que permite compilar e testar o fxpilot em Linux (CI).

use tokio::process::Command;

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
