//! O simulador: um servidor e clients FiveM falsos, sem GTA nem FXServer, que rodam as mesmas resources.
//! É um processo Node (sim/, embutido no executável) que fala HTTP, RCON e DevTools como o jogo.

use crate::bridge::{Bridge, FILES};
use crate::config::Config;
use crate::players::Player;
use crate::proc::{NoWindow, tie};
use crate::supervisor::port_open;
use anyhow::{Context, Result, bail};
use rmcp::schemars::{self, JsonSchema};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::timeout;

static PACK: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/sim.pack"));

/// Quanto esperar o servidor simulado subir: um servidor grande lê centenas de resources e mapas.
const START: Duration = Duration::from_secs(280);

/// Onde a tool age.
#[derive(Deserialize, Serialize, JsonSchema, Default, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Env {
    /// O FiveM, o FXServer e o banco de verdade.
    Game,
    /// O emulador, sem abrir o jogo.
    #[default]
    #[serde(alias = "emulator")]
    Sim,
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

/// O script do simulador. Num build de debug, o que está montado no repositório: mudá-lo não recompila o fxpilot.
fn script() -> Result<PathBuf> {
    if cfg!(debug_assertions) {
        let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("sim/dist/fxpilot-sim.js");
        if !built.is_file() {
            bail!("o emulador ainda não foi montado: rode `node sim/build.mjs`");
        }
        return Ok(built);
    }
    extract(&crate::agents::home_dir().context("sem USERPROFILE nem HOME")?)
}

/// Extrai o simulador para `~/.fxpilot/sim/<hash>` (uma vez por versão) e devolve o script dele.
fn extract(home: &Path) -> Result<PathBuf> {
    if PACK.is_empty() {
        bail!("este fxpilot foi compilado sem o emulador: rode `node sim/build.mjs` e compile de novo");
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
                return Err(e).with_context(|| format!("não extraí o emulador em {}", dir.display()));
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
    bridge: OnceLock<Bridge>,
}

impl Simulator {
    pub fn new(cfg: Arc<Config>) -> Self {
        Self { cfg, child: Mutex::new(None), bridge: OnceLock::new() }
    }

    /// Uma só: a janela pergunta pela tela várias vezes por segundo, e um cliente HTTP novo a cada vez abriria outra
    /// conexão.
    fn bridge(&self) -> Result<&Bridge> {
        if self.bridge.get().is_none() {
            let _ = self.bridge.set(Bridge::new(Arc::new(self.cfg.simulated()))?);
        }
        Ok(self.bridge.get().unwrap())
    }

    pub async fn status(&self) -> Value {
        let mut status = self.running().await;
        // Quantos players cabem: a janela oferece criar outro até este número.
        status["max_players"] = Player::ALL.len().into();
        status
    }

    async fn running(&self) -> Value {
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

    /// A tela do player, para a interface pôr no palco: a janela dela, onde ele está e como a vista ficou; null se
    /// ele não entrou.
    pub async fn screen(&self, player: Player) -> Result<Value> {
        self.bridge()?.sim("screen", &json!({ "player": player.number() })).await
    }

    /// Uma escolha dos botões da interface para a vista do player.
    pub async fn view(&self, player: Player, view: &Value) -> Result<Value> {
        self.bridge()?.sim("view", &json!({ "player": player.number(), "view": view })).await
    }

    /// O relatório de desempenho do emulador, o mesmo da tool `perf_check`; com `reset`, zera as medidas depois de ler.
    pub async fn perf(&self, reset: bool) -> Result<Value> {
        self.bridge()?.sim("perf", &json!({ "full": true, "reset": reset })).await
    }

    /// `new_account`: sem a conta e os personagens que o player de teste já tinha.
    pub async fn connect(&self, player: Player, new_account: bool) -> Result<Value> {
        self.bridge()?.sim("connect", &json!({ "player": player.number(), "new_account": new_account })).await
    }

    pub async fn disconnect(&self, player: Player) -> Result<Value> {
        self.bridge()?.sim("disconnect", &json!({ "player": player.number() })).await
    }

    fn settings(&self, seed: &Seed, joining: Option<Player>, watched: bool) -> Result<Value> {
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
            "createTables": cfg.sim.create_tables,
            "identifiers": cfg.identifiers(),
            "map": cfg.sim.map,
            "peds": cfg.sim.peds.clone().or_else(|| Some(crate::agents::home_dir()?.join(".fxpilot").join("peds"))),
            "anims": cfg.sim.anims.clone().or_else(|| Some(crate::agents::home_dir()?.join(".fxpilot").join("anims"))),
            "bridge": bridge,
            "token": cfg.token()?,
            "listen": cfg.sim.listen,
            "devtools": cfg.sim_devtools_port(),
            "players": Player::ALL.len(),
            // A janela em que a interface mostra o player. No Windows, sem ela, só o navegador que a config apontar.
            "app": if cfg!(windows) { crate::ui::find(cfg).ok() } else { None },
            "browser": cfg.sim.browser,
            "daemon": cfg.daemon.listen,
            "work": cfg.dir.join(".sim"),
            "joining": joining.map(Player::number),
            "watched": watched,
        }))
    }

    /// `joining`: quem vai entrar assim que ele subir; com a do fxpilot aberta (`watched`), a
    /// dele já vai abrindo.
    pub async fn start(&self, seed: Seed, joining: Option<Player>, watched: bool) -> Result<String> {
        let mut guard = self.child.lock().await;
        if port_open(&self.cfg.sim.listen).await {
            return Ok("o emulador já estava rodando".into());
        }
        let script = script()?;
        std::fs::create_dir_all(self.cfg.dir.join("logs"))?;
        let errors = std::fs::File::create(self.cfg.dir.join("logs/sim.log"))?;
        let mut child = Command::new(&self.cfg.sim.node)
            // Um servidor grande passa do limite padrão de memória do Node.
            .arg("--max-old-space-size=6144")
            // A área dos objetos novos ia a 64 MB e ficava lá: no ecco com 2 players, o motor gastava uns 95 MB a mais.
            .arg("--max-semi-space-size=8")
            .arg(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(errors)
            // O simulador cai junto com o daemon.
            .kill_on_drop(true)
            .no_window()
            .spawn()
            .with_context(|| format!("não rodei {}: o emulador precisa do Node 22 ou mais novo (sim.node)", self.cfg.sim.node.display()))?;
        tie(&child);
        child.stdin.as_mut().unwrap().write_all(format!("{}\n", self.settings(&seed, joining, watched)?).as_bytes()).await?;
        let mut line = String::new();
        let mut out = BufReader::new(child.stdout.take().unwrap());
        let read = timeout(START, out.read_line(&mut line)).await;
        let Ok(ready) = serde_json::from_str::<Value>(&line) else {
            let _ = child.kill().await;
            let log = std::fs::read_to_string(self.cfg.dir.join("logs/sim.log")).unwrap_or_default();
            let tail: Vec<&str> = log.trim().lines().rev().take(12).collect();
            bail!(
                "o emulador não subiu{}: {}",
                if read.is_err() { format!(" em {} s", START.as_secs()) } else { String::new() },
                tail.into_iter().rev().collect::<Vec<_>>().join("\n")
            );
        };
        *guard = Some(child);
        let database = seed.problem.map(|p| format!("; banco emulado vazio: {p}")).unwrap_or_default();
        Ok(format!("emulador iniciado: {} resources em {} ms{database}", ready["resources"], ready["ms"]))
    }

    pub async fn stop(&self) -> Result<&'static str> {
        let mut guard = self.child.lock().await;
        if !port_open(&self.cfg.sim.listen).await {
            *guard = None;
            return Ok("o emulador já estava parado");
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
        Ok("emulador parado")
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
        assert!(serde_json::from_value::<Env>(json!("emulado")).is_err());
    }
}
