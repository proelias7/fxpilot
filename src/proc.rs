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
