//! Lê no log do client por que o FiveM não chega ao servidor, para avisar na hora em vez de esperar o prazo inteiro.

/// O que o log mostra de errado na abertura.
#[derive(PartialEq, Debug)]
pub enum Trouble {
    /// A inicialização parou no passo que espera o serviço Áudio do Windows. Dura uma fração de segundo numa
    /// abertura normal: só é trava se continuar assim por `STUCK_SECS`.
    WaitingAudio,
    /// O FiveM recusou a abertura ("launched directly from the shell"): às vezes acontece mesmo pelo Explorer.
    RefusedLaunch,
    /// O FiveM mostrou um erro de conexão que só some reabrindo.
    NeedsRestart(String),
}

/// O passo do áudio levou no máximo 2,4 s em dezenas de aberturas boas; travado, de 16 s a para sempre.
pub const STUCK_SECS: u64 = 30;

impl std::fmt::Display for Trouble {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::WaitingAudio => f.write_str(
                "o FiveM travou ao abrir: parou no passo que espera o serviço Áudio do Windows (Audiosrv), que não está respondendo. \
                 Fechar e abrir o FiveM não resolve; reinicie o PC. Não é problema do servidor nem das resources",
            ),
            Self::RefusedLaunch => {
                f.write_str("o FiveM recusou a abertura (\"should be launched directly from the shell\"); feche-o e abra de novo")
            }
            Self::NeedsRestart(text) => write!(f, "o FiveM parou num erro de conexão e pede para ser reaberto: {text}"),
        }
    }
}

const STEP: &str = "RunInitFunctions: Invoking ";
const AUDIO_STEP: &str = "Invoking CStatsMgr INIT_CORE";
const REFUSED: &str = "should be launched directly from the shell";
const CONNECTION_ERROR: &str = "OnConnectionError: ";

/// Texto do último erro de conexão do log.
pub fn connection_error(log: &[String]) -> Option<&str> {
    log.iter().rev().find_map(|l| l.split_once(CONNECTION_ERROR)).map(|(_, text)| text.trim())
}

pub fn trouble(log: &[String]) -> Option<Trouble> {
    if log.iter().any(|l| l.contains(REFUSED)) {
        return Some(Trouble::RefusedLaunch);
    }
    if let Some(text) = connection_error(log).filter(|t| t.contains("restart FiveM")) {
        return Some(Trouble::NeedsRestart(text.to_string()));
    }
    // Outras threads seguem escrevendo durante a trava: o que vale é o último passo da inicialização.
    log.iter().rev().find(|l| l.contains(STEP)).filter(|l| l.contains(AUDIO_STEP)).map(|_| Trouble::WaitingAudio)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log(lines: &[&str]) -> Vec<String> {
        lines.iter().map(|l| l.to_string()).collect()
    }

    const AUDIO: &str = "[     29437] [b3258_GTAProce]             MainThrd/ rage::gameSkeleton::RunInitFunctions: Invoking CStatsMgr INIT_CORE init (32 out of 55)";
    const NEXT: &str = "[     48906] [b3258_GTAProce]             MainThrd/ rage::gameSkeleton::RunInitFunctions: Invoking CFrontendStatsMgr INIT_CORE init (33 out of 55)";
    const CONNECTED: &str = "[     39515] [b3258_GTAProce]                16444/ ^2Network connected, triggering initial game load...";

    #[test]
    fn trava_no_audio_mesmo_com_a_conexao_andando() {
        assert_eq!(trouble(&log(&[AUDIO, CONNECTED])), Some(Trouble::WaitingAudio));
        assert_eq!(trouble(&log(&[AUDIO, CONNECTED, NEXT])), None);
        assert_eq!(trouble(&log(&[CONNECTED])), None);
        assert_eq!(trouble(&[]), None);
    }

    #[test]
    fn abertura_recusada_pelo_fivem() {
        let refused = "[     19062] [         FiveM]                26092/ Error: This application should be launched directly from the shell or a web browser.";
        assert_eq!(trouble(&log(&[refused])), Some(Trouble::RefusedLaunch));
    }

    #[test]
    fn erro_de_conexao_que_pede_para_reabrir() {
        let version = "[    122922] [b3258_GTAProce]        UV loop: tcp0/ OnConnectionError: Authentication failure - invalid FiveM client version in ticket request. Please restart FiveM.";
        let other = "[    100000] [b3258_GTAProce]        UV loop: tcp0/ OnConnectionError: Failed to connect to server after 3 attempts.";
        assert!(matches!(trouble(&log(&[version])), Some(Trouble::NeedsRestart(t)) if t.starts_with("Authentication failure")));
        // Os outros podem passar na tentativa seguinte: só entram na mensagem do prazo.
        assert_eq!(trouble(&log(&[other])), None);
        assert_eq!(connection_error(&log(&[version, other])), Some("Failed to connect to server after 3 attempts."));
    }
}
