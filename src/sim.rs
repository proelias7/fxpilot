//! O simulador: um servidor e clients FiveM falsos, sem GTA nem FXServer, que rodam as mesmas resources.
//! É um processo Node (sim/, embutido no executável) que fala HTTP, RCON e DevTools como o jogo.

use crate::bridge::{Bridge, FILES};
use crate::config::Config;
use crate::players::Player;
use crate::proc::NoWindow;
use crate::supervisor::port_open;
use anyhow::{Context, Result, bail};
use rmcp::schemars::{self, JsonSchema};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::timeout;

static PACK: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/sim.pack"));

/// Quanto esperar o servidor simulado subir: um servidor grande lê centenas de resources e mapas.
const START: Duration = Duration::from_secs(280);

/// Onde a tool age.
#[derive(Deserialize, JsonSchema, Default, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Env {
    /// O FiveM, o FXServer e o banco de verdade.
    Game,
    /// O simulador, sem abrir o jogo.
    #[default]
    Sim,
}

/// Como a janela está mostrando a planta.
#[derive(Deserialize, Default)]
pub struct View {
    /// Pixels por metro, numa tela de 1920 x 1080.
    scale: Option<f64>,
    /// x,y,z do lugar das paredes que ela já recebeu.
    known: Option<String>,
}

/// O que enche o banco simulado.
#[derive(Default)]
pub struct Seed {
    pub path: Option<PathBuf>,
    /// Por que não há cópia, e o que fazer; vai no erro de quem não consegue entrar.
    pub problem: Option<String>,
}

/// Os arquivos embutidos por build.rs.
fn unpack(mut pack: &[u8]) -> Vec<(&str, &[u8])> {
    let mut files = Vec::new();
    while pack.len() >= 8 {
        let size = |at: usize| u32::from_le_bytes(pack[at..at + 4].try_into().unwrap()) as usize;
        let (name, data) = (size(0), size(4));
        files.push((std::str::from_utf8(&pack[8..8 + name]).unwrap(), &pack[8 + name..8 + name + data]));
        pack = &pack[8 + name + data..];
    }
    files
}

/// Extrai o simulador para `~/.fxpilot/sim/<hash>` (uma vez por versão) e devolve o script dele.
fn extract(home: &Path) -> Result<PathBuf> {
    if PACK.is_empty() {
        bail!("este fxpilot foi compilado sem o simulador: rode `node sim/build.mjs` e compile de novo");
    }
    let hash: String = Sha256::digest(PACK).iter().take(8).map(|b| format!("{b:02x}")).collect();
    let root = home.join(".fxpilot").join("sim");
    let dir = root.join(&hash);
    if !dir.is_dir() {
        // Numa pasta ao lado e renomeada no fim: outro fxpilot nunca vê a extração pela metade.
        let partial = root.join(format!("{hash}.{}", std::process::id()));
        std::fs::create_dir_all(&partial)?;
        for (name, data) in unpack(PACK) {
            std::fs::write(partial.join(name), data)?;
        }
        if let Err(e) = std::fs::rename(&partial, &dir) {
            let _ = std::fs::remove_dir_all(&partial);
            if !dir.is_dir() {
                return Err(e).with_context(|| format!("não extraí o simulador em {}", dir.display()));
            }
        }
        // As versões anteriores não servem mais; um fxpilot que ainda as use extrai de novo.
        for old in std::fs::read_dir(&root)?.flatten().filter(|e| e.path() != dir) {
            let _ = std::fs::remove_dir_all(old.path());
        }
    }
    Ok(dir.join("fxpilot-sim.js"))
}

pub struct Simulator {
    cfg: Arc<Config>,
    child: Mutex<Option<Child>>,
}

impl Simulator {
    pub fn new(cfg: Arc<Config>) -> Self {
        Self { cfg, child: Mutex::new(None) }
    }

    fn bridge(&self) -> Result<Bridge> {
        Bridge::new(Arc::new(self.cfg.simulated()))
    }

    pub async fn status(&self) -> Value {
        if !port_open(&self.cfg.sim.listen).await {
            return json!({ "running": false });
        }
        let Ok(bridge) = self.bridge() else { return json!({ "running": false }) };
        match timeout(Duration::from_secs(5), bridge.sim("status", &json!({}))).await {
            Ok(Ok(mut status)) => {
                status["running"] = true.into();
                status
            }
            Ok(Err(e)) => json!({ "running": true, "error": format!("{e:#}") }),
            Err(_) => json!({ "running": true, "error": "ocupado: não respondeu em 5 s" }),
        }
    }

    /// O que está em volta do player, para a planta 2D da interface; null se ele não entrou. `view` traz a escala
    /// da janela e o lugar das paredes que ela já tem.
    pub async fn world(&self, player: Player, view: &View) -> Result<Value> {
        let known: Option<Vec<f64>> = view.known.as_deref().map(|k| k.split(',').filter_map(|n| n.parse().ok()).collect());
        let body = json!({ "player": player.number(), "radius": 200, "scale": view.scale, "known": known });
        self.bridge()?.sim("world", &body).await
    }

    /// O próximo quadro das NUIs do player depois do `since` (veja Bridge::sim_screen).
    pub async fn screen(&self, player: Player, since: u32) -> Result<Vec<u8>> {
        self.bridge()?.sim_screen(&json!({ "player": player.number(), "since": since })).await
    }

    /// Mouse e teclado de quem testa pela janela.
    pub async fn input(&self, player: Player, events: &Value) -> Result<Value> {
        self.bridge()?.sim("input", &json!({ "player": player.number(), "events": events })).await
    }

    pub async fn connect(&self, player: Player) -> Result<Value> {
        self.bridge()?.sim("connect", &json!({ "player": player.number() })).await
    }

    pub async fn disconnect(&self, player: Player) -> Result<Value> {
        self.bridge()?.sim("disconnect", &json!({ "player": player.number() })).await
    }

    fn settings(&self, seed: &Seed) -> Result<Value> {
        let cfg = &self.cfg;
        let bridge: Map<String, Value> = FILES.iter().map(|(name, text)| (name.to_string(), json!(text))).collect();
        Ok(json!({
            "dir": cfg.server.dir,
            "cfg": cfg.server.cfg,
            "args": cfg.server.args,
            "only": cfg.sim.resources,
            "http": cfg.sim.http,
            "seed": seed.path,
            "seedProblem": seed.problem,
            "map": cfg.sim.map,
            "bridge": bridge,
            "token": cfg.token()?,
            "listen": cfg.sim.listen,
            "devtools": Player::ALL.map(|p| cfg.sim_port(p)),
            "browser": cfg.sim.browser,
            "work": cfg.dir.join(".sim"),
        }))
    }

    pub async fn start(&self, seed: Seed) -> Result<String> {
        let mut guard = self.child.lock().await;
        if port_open(&self.cfg.sim.listen).await {
            return Ok("o simulador já estava rodando".into());
        }
        let script = extract(&crate::agents::home_dir().context("sem USERPROFILE nem HOME")?)?;
        std::fs::create_dir_all(self.cfg.dir.join("logs"))?;
        let errors = std::fs::File::create(self.cfg.dir.join("logs/sim.log"))?;
        let mut child = Command::new(&self.cfg.sim.node)
            // Um servidor grande passa do limite padrão de memória do Node.
            .arg("--max-old-space-size=6144")
            .arg(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(errors)
            // O simulador cai junto com o daemon.
            .kill_on_drop(true)
            .no_window()
            .spawn()
            .with_context(|| {
                format!("não rodei {}: o simulador precisa do Node 22 ou mais novo (sim.node)", self.cfg.sim.node.display())
            })?;
        child.stdin.as_mut().unwrap().write_all(format!("{}\n", self.settings(&seed)?).as_bytes()).await?;
        let mut line = String::new();
        let mut out = BufReader::new(child.stdout.take().unwrap());
        let read = timeout(START, out.read_line(&mut line)).await;
        let Ok(ready) = serde_json::from_str::<Value>(&line) else {
            let _ = child.kill().await;
            let log = std::fs::read_to_string(self.cfg.dir.join("logs/sim.log")).unwrap_or_default();
            let tail: Vec<&str> = log.trim().lines().rev().take(12).collect();
            bail!(
                "o simulador não subiu{}: {}",
                if read.is_err() { format!(" em {} s", START.as_secs()) } else { String::new() },
                tail.into_iter().rev().collect::<Vec<_>>().join("\n")
            );
        };
        *guard = Some(child);
        let database = seed.problem.map(|p| format!("; banco simulado vazio: {p}")).unwrap_or_default();
        Ok(format!("simulador iniciado: {} resources em {} ms{database}", ready["resources"], ready["ms"]))
    }

    pub async fn stop(&self) -> Result<&'static str> {
        let mut guard = self.child.lock().await;
        if !port_open(&self.cfg.sim.listen).await {
            *guard = None;
            return Ok("o simulador já estava parado");
        }
        let asked = self.bridge()?.sim("shutdown", &json!({})).await;
        match guard.take() {
            Some(mut child) => {
                if timeout(Duration::from_secs(5), child.wait()).await.is_err() {
                    child.kill().await?;
                }
            }
            // Deixado por um daemon anterior: só ele mesmo pode sair.
            None => drop(asked?),
        }
        Ok("simulador parado")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pacote_volta_aos_arquivos() {
        let mut pack = Vec::new();
        for (name, data) in [("a.js", &b"abc"[..]), ("b.wasm", &[]), ("c", &[0, 1])] {
            pack.extend((name.len() as u32).to_le_bytes());
            pack.extend((data.len() as u32).to_le_bytes());
            pack.extend(name.as_bytes());
            pack.extend(data);
        }
        assert_eq!(unpack(&pack), [("a.js", &b"abc"[..]), ("b.wasm", &[][..]), ("c", &[0, 1][..])]);
        assert!(unpack(&[]).is_empty());
    }

    #[test]
    fn env_padrao_e_o_simulador() {
        assert_eq!(serde_json::from_value::<Env>(json!("game")).unwrap(), Env::Game);
        assert_eq!(Env::default(), Env::Sim);
        assert!(serde_json::from_value::<Env>(json!("simulado")).is_err());
    }
}
