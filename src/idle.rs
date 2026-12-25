//! Nada do fxpilot fica rodando sem uso: fechada a janela, o emulador (com a tela de cada player) para, e o daemon
//! sai quando não cuida de mais nada. O agente pode usar o emulador sem janela; parado de usar, ele também para.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A janela que recarrega ou reabre volta antes disto.
const REOPEN: Duration = Duration::from_secs(5);
/// Um agente que usou uma tool há menos que isto ainda está no meio do trabalho.
const WORKING: Duration = Duration::from_secs(2 * 60);
/// Entre uma tool e outra o agente pensa, edita e compila: só depois disto ele acabou.
const QUIET: Duration = Duration::from_secs(10 * 60);

/// Muda a cada tool que um agente usa. É um arquivo porque quase nenhuma passa pelo daemon.
fn used_file(dir: &Path) -> PathBuf {
    dir.join(".sim/used")
}

pub fn mark_used(dir: &Path) {
    let file = used_file(dir);
    // Escreve algo: no Windows, gravar nada num arquivo já vazio não muda a data dele.
    if let Err(e) = std::fs::create_dir_all(file.parent().unwrap()).and_then(|()| std::fs::write(&file, ".")) {
        eprintln!("fxpilot: não marquei o uso do emulador: {e}");
    }
}

/// Há quanto tempo um agente usou uma tool.
pub fn since_used(dir: &Path) -> Option<Duration> {
    // Um relógio que andou para trás conta como agora.
    std::fs::metadata(used_file(dir)).and_then(|m| m.modified()).ok().map(|at| at.elapsed().unwrap_or_default())
}

/// As janelas abertas: cada uma segura uma conexão, que cai com ela, feche como fechar.
#[derive(Default)]
pub struct Windows(Mutex<(usize, Option<Instant>)>);

impl Windows {
    pub fn opened(&self) {
        self.0.lock().unwrap().0 += 1;
    }

    pub fn closed(&self) {
        let mut state = self.0.lock().unwrap();
        *state = (state.0 - 1, Some(Instant::now()));
    }

    /// Há quanto tempo a última janela fechou; zero com alguma aberta, None se nenhuma abriu.
    pub fn since(&self) -> Option<Duration> {
        let (open, closed) = *self.0.lock().unwrap();
        if open > 0 { Some(Duration::ZERO) } else { closed.map(|at| at.elapsed()) }
    }
}

/// Há quanto tempo cada um usou o fxpilot; None = nunca.
#[derive(Clone, Copy)]
pub struct Use {
    pub window: Option<Duration>,
    pub agent: Option<Duration>,
    /// Desde o último pedido de qualquer um ao daemon, ou desde que ele subiu.
    pub daemon: Duration,
}

impl Use {
    /// O emulador pode parar?
    pub fn emulator_done(self) -> bool {
        match (self.window, self.agent) {
            (Some(window), _) if window < REOPEN => false,
            // Quem estava usando era a janela, e não um agente que por acaso já tinha acabado.
            (Some(window), agent) if agent.is_none_or(|agent| agent > window + WORKING) => true,
            (_, agent) => agent.is_none_or(|agent| agent > QUIET) && self.daemon > QUIET,
        }
    }

    /// O daemon, que já não cuida de nada, pode sair? Qualquer um que precise dele o sobe de novo.
    pub fn daemon_done(self) -> bool {
        self.window.is_none_or(|window| window > QUIET) && self.agent.is_none_or(|agent| agent > QUIET) && self.daemon > QUIET
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn used(window: Option<u64>, agent: Option<u64>, daemon: u64) -> Use {
        Use { window: window.map(Duration::from_secs), agent: agent.map(Duration::from_secs), daemon: Duration::from_secs(daemon) }
    }

    #[test]
    fn com_janela_aberta_nada_para() {
        assert!(!used(Some(0), None, 9999).emulator_done());
        assert!(!used(Some(0), Some(9999), 9999).daemon_done());
    }

    #[test]
    fn fechar_a_janela_para_o_emulador() {
        // Recarregar a página não.
        assert!(!used(Some(2), None, 0).emulator_done());
        assert!(used(Some(6), None, 0).emulator_done());
        assert!(used(Some(6), Some(3600), 0).emulator_done());
        // O daemon fica mais um pouco: abrir a janela de novo é na hora.
        assert!(!used(Some(6), None, 6).daemon_done());
    }

    #[test]
    fn o_agente_segue_sem_a_janela_ate_terminar() {
        assert!(!used(Some(6), Some(60), 60).emulator_done());
        // Usou depois de a janela fechar, e agora está pensando.
        assert!(!used(Some(600), Some(300), 300).emulator_done());
        assert!(used(Some(1200), Some(601), 601).emulator_done());
    }

    #[test]
    fn sem_janela_o_emulador_para_quando_o_agente_termina() {
        assert!(!used(None, Some(599), 700).emulator_done());
        assert!(used(None, Some(601), 700).emulator_done());
        assert!(!used(None, None, 30).emulator_done());
        assert!(!used(None, Some(601), 30).daemon_done());
        assert!(used(None, Some(601), 601).daemon_done());
    }

    #[test]
    fn a_ultima_janela_e_que_conta() {
        let windows = Windows::default();
        assert_eq!(windows.since(), None);
        windows.opened();
        windows.opened();
        windows.closed();
        assert_eq!(windows.since(), Some(Duration::ZERO));
        windows.closed();
        assert!(windows.since().is_some_and(|since| since > Duration::ZERO));
    }

    #[test]
    fn o_uso_fica_no_disco() {
        let dir = std::env::temp_dir().join(format!("fxpilot-idle-{}", std::process::id()));
        assert!(since_used(&dir).is_none());
        mark_used(&dir);
        assert!(since_used(&dir).is_some_and(|since| since < Duration::from_secs(30)));
        // O uso seguinte conta de novo, e não só o que criou o arquivo.
        let hour_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
        std::fs::File::options().write(true).open(used_file(&dir)).unwrap().set_modified(hour_ago).unwrap();
        mark_used(&dir);
        assert!(since_used(&dir).is_some_and(|since| since < Duration::from_secs(30)));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
