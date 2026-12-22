//! Atualização vista pela interface: o daemon verifica o release e baixa quando o usuário pede.
//! A atualização silenciosa (`update::spawn_check`) segue à parte; as duas dividem a `update.lock`.

use crate::config::Config;
use crate::update::{self, Manifest};
use anyhow::Result;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Intervalo mínimo entre duas verificações disparadas por consultas.
const RECHECK: Duration = Duration::from_secs(30 * 60);
/// Quanto esperar a atualização de outro processo antes de desistir (o download dela leva até 5 min).
const LOCK_WAIT: Duration = Duration::from_secs(6 * 60);

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Disabled,
    Checking,
    UpToDate,
    Available,
    Downloading,
    /// Os executáveis novos estão em disco e valem na próxima partida.
    Ready,
    Error,
}

#[derive(Serialize)]
pub struct Status {
    current: &'static str,
    latest: Option<String>,
    state: Phase,
    error: Option<String>,
    reason: Option<&'static str>,
}

struct Inner {
    phase: Phase,
    latest: Option<String>,
    error: Option<String>,
    /// Verificação ou download em andamento.
    busy: bool,
    last_check: Option<Instant>,
}

pub struct Updater {
    /// Só existe quando a atualização se aplica a esta execução.
    exe: Option<PathBuf>,
    reason: Option<&'static str>,
    inner: Arc<Mutex<Inner>>,
}

/// Situação a partir da versão do release e do que já está em disco.
fn decide(latest: &str, current: &str, on_disk: bool) -> Phase {
    match (update::is_newer(latest, current), on_disk) {
        (false, _) => Phase::UpToDate,
        (true, true) => Phase::Ready,
        (true, false) => Phase::Available,
    }
}

/// Já é hora de verificar de novo?
fn due(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|last| now.saturating_duration_since(last) >= RECHECK)
}

fn lock(inner: &Mutex<Inner>) -> MutexGuard<'_, Inner> {
    inner.lock().unwrap_or_else(|e| e.into_inner())
}

fn phase_of(manifest: &Manifest, exe: &Path) -> Phase {
    decide(&manifest.version, env!("CARGO_PKG_VERSION"), update::on_disk(manifest, exe))
}

async fn run_check(exe: &Path) -> Result<(String, Phase)> {
    let manifest = update::fetch_latest().await?;
    let phase = phase_of(&manifest, exe);
    Ok((manifest.version, phase))
}

async fn run_download(exe: &Path, inner: &Mutex<Inner>) -> Result<(String, Phase)> {
    let _lock = update::wait_lock(exe, LOCK_WAIT).await?;
    // Consulta de novo já com a trava: pode ter saído um release mais novo (e a atualização silenciosa
    // tê-lo instalado); baixar o manifesto antigo faria o fxpilot voltar de versão.
    let manifest = update::fetch_latest().await?;
    lock(inner).latest = Some(manifest.version.clone());
    let phase = phase_of(&manifest, exe);
    if phase != Phase::Available {
        return Ok((manifest.version, phase));
    }
    update::download(&manifest, exe).await?;
    Ok((manifest.version, Phase::Ready))
}

impl Updater {
    pub fn new(cfg: &Config) -> Self {
        let exe = update::running_exe();
        let reason = update::disabled_reason(cfg, exe.as_deref());
        Self::with(exe.filter(|_| reason.is_none()), reason)
    }

    fn with(exe: Option<PathBuf>, reason: Option<&'static str>) -> Self {
        let phase = if exe.is_some() { Phase::Checking } else { Phase::Disabled };
        let inner = Inner { phase, latest: None, error: None, busy: false, last_check: None };
        Self { exe, reason, inner: Arc::new(Mutex::new(inner)) }
    }

    fn snapshot(&self) -> Status {
        let i = lock(&self.inner);
        Status { current: env!("CARGO_PKG_VERSION"), latest: i.latest.clone(), state: i.phase, error: i.error.clone(), reason: self.reason }
    }

    /// Situação atual, sem esperar a rede. Dispara a verificação em segundo plano quando for hora.
    pub fn status(&self) -> Status {
        if due(lock(&self.inner).last_check, Instant::now()) {
            self.start_check(false);
        }
        self.snapshot()
    }

    /// Verifica agora, em segundo plano.
    pub fn check(&self) -> Status {
        self.start_check(true);
        self.snapshot()
    }

    fn start_check(&self, forced: bool) {
        let Some(exe) = self.exe.clone() else { return };
        let previous = {
            let mut i = lock(&self.inner);
            if i.busy {
                return;
            }
            let previous = i.phase;
            i.busy = true;
            i.last_check = Some(Instant::now());
            // A reverificação periódica não esconde o que já foi oferecido ao usuário.
            if forced || !matches!(previous, Phase::Available | Phase::Ready) {
                i.phase = Phase::Checking;
                i.error = None;
            }
            previous
        };
        let inner = self.inner.clone();
        tokio::spawn(async move {
            let result = run_check(&exe).await;
            let mut i = lock(&inner);
            i.busy = false;
            match result {
                Ok((version, phase)) => {
                    i.latest = Some(version);
                    i.phase = phase;
                    i.error = None;
                }
                Err(e) => {
                    eprintln!("fxpilot: verificação de atualização falhou: {e:#}");
                    // Sem rede o que já foi baixado continua pronto.
                    if previous == Phase::Ready {
                        i.phase = Phase::Ready;
                    } else {
                        i.phase = Phase::Error;
                        i.error = Some(format!("{e:#}"));
                    }
                }
            }
        });
    }

    /// Baixa e instala em segundo plano; só quando há uma versão disponível.
    pub fn download(&self) -> Status {
        if let Some(exe) = self.exe.clone() {
            let start = {
                let mut i = lock(&self.inner);
                let start = !i.busy && i.phase == Phase::Available;
                if start {
                    i.busy = true;
                    i.phase = Phase::Downloading;
                    i.error = None;
                }
                start
            };
            if start {
                let inner = self.inner.clone();
                tokio::spawn(async move {
                    let result = run_download(&exe, &inner).await;
                    let mut i = lock(&inner);
                    i.busy = false;
                    match result {
                        Ok((version, phase)) => {
                            i.latest = Some(version);
                            i.phase = phase;
                        }
                        Err(e) => {
                            eprintln!("fxpilot: download da atualização falhou: {e:#}");
                            i.phase = Phase::Error;
                            i.error = Some(format!("{e:#}"));
                        }
                    }
                });
            }
        }
        self.snapshot()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn decide_a_situacao() {
        assert_eq!(decide("0.2.0", "0.1.4", false), Phase::Available);
        assert_eq!(decide("0.2.0", "0.1.4", true), Phase::Ready);
        assert_eq!(decide("0.1.4", "0.1.4", true), Phase::UpToDate);
        assert_eq!(decide("0.1.3", "0.1.4", false), Phase::UpToDate);
    }

    #[test]
    fn reverifica_so_depois_do_intervalo() {
        let start = Instant::now();
        assert!(due(None, start));
        assert!(!due(Some(start), start));
        assert!(!due(Some(start), start + RECHECK - Duration::from_secs(1)));
        assert!(due(Some(start), start + RECHECK));
    }

    #[test]
    fn desativado_nao_verifica_nem_baixa() {
        let updater = Updater::with(None, Some("this is a cargo build"));
        for status in [updater.status(), updater.check(), updater.download()] {
            assert_eq!(
                serde_json::to_value(status).unwrap(),
                json!({
                    "current": env!("CARGO_PKG_VERSION"),
                    "latest": null,
                    "state": "disabled",
                    "error": null,
                    "reason": "this is a cargo build",
                })
            );
        }
    }
}
