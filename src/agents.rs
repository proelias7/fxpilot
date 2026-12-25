//! Conversas abertas do Claude Code (plugin do fxpilot) que recebem o desenho ou o trecho de log com o recado, e o
//! arquivo de descoberta pelo qual elas acham o daemon. Tudo em memória: cada conversa se registra ao pedir mensagens.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::net::{SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

/// Sem pedir mensagens por este tempo, a conversa sumiu.
const TTL: Duration = Duration::from_secs(5);
/// Quanto o envio espera a conversa escolhida buscar a mensagem.
const WAIT: Duration = Duration::from_secs(4);
/// Por quanto tempo vale uma conversa que só pergunta de vez em quando (`hold`), como um agente que usa `fxpilot call`.
const HOLD: Duration = Duration::from_secs(5 * 60);

#[derive(Serialize, Clone, Debug)]
pub struct Message {
    /// Nome do arquivo do desenho ou do log, sem extensão.
    pub id: String,
    /// "drawing" ou "log".
    pub kind: &'static str,
    pub player: u8,
    pub note: String,
    pub path: String,
    pub at: String,
    /// O prompt inteiro, só nos logs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// Conversa aberta, como a interface a mostra na escolha do destino.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Conversation {
    pub session: String,
    pub title: String,
}

struct Listener {
    title: String,
    /// Último prompt da pessoa naquela conversa (ms desde a época).
    active_at: i64,
    heard: Instant,
    /// Entende mensagens de log: o plugin 0.1.1 perderia em silêncio uma mensagem sem imagem.
    logs: bool,
    /// Continua aberta entre um pedido e outro: um pedido de ajuda espera por ela.
    hold: bool,
}

struct Pending {
    session: String,
    message: Message,
    taken: oneshot::Sender<()>,
}

#[derive(Default)]
struct Outbox {
    listeners: HashMap<String, Listener>,
    pending: Vec<Pending>,
}

/// Uma mensagem guardada para uma conversa `hold` que está ocupada.
pub struct Held {
    id: String,
    session: String,
    pub title: String,
    taken: oneshot::Receiver<()>,
}

pub enum Delivery {
    /// A conversa a levou; é o título dela.
    Taken(String),
    /// Ela está ocupada: a mensagem continua na caixa, até `wait_held`.
    Busy(Held),
    Closed,
}

pub struct Agents {
    state: Mutex<Outbox>,
    ttl: Duration,
    wait: Duration,
    hold: Duration,
}

impl Default for Agents {
    fn default() -> Self {
        Self::new(TTL, WAIT)
    }
}

impl Agents {
    pub fn new(ttl: Duration, wait: Duration) -> Self {
        Self { state: Mutex::default(), ttl, wait, hold: HOLD }
    }

    #[cfg(test)]
    pub fn holding_for(mut self, hold: Duration) -> Self {
        self.hold = hold;
        self
    }

    /// Estado já sem as conversas mortas. Nunca segurar através de um await.
    fn lock(&self) -> MutexGuard<'_, Outbox> {
        let mut state = self.state.lock().unwrap();
        state.listeners.retain(|_, l| l.heard.elapsed() < if l.hold { self.hold } else { self.ttl });
        state
    }

    /// Registra (ou renova) a conversa e entrega a mensagem endereçada a ela, se houver.
    pub fn poll(&self, session: String, title: String, active_at: i64, logs: bool, hold: bool) -> Option<Message> {
        let mut state = self.lock();
        // Outro mod pode perguntar pela mesma conversa sem entender logs: um "sim" anterior continua valendo.
        let knows = logs || state.listeners.get(&session).is_some_and(|l| l.logs);
        state.listeners.insert(session.clone(), Listener { title, active_at, heard: Instant::now(), logs: knows, hold });
        // Um log nunca sai num poll que não o entende: fica para o próximo.
        while let Some(i) = state.pending.iter().position(|p| p.session == session && (logs || p.message.kind != "log")) {
            let pending = state.pending.remove(i);
            // Falha = quem enviou desistiu (pedido cancelado): a mensagem é descartada.
            if pending.taken.send(()).is_ok() {
                return Some(pending.message);
            }
        }
        None
    }

    /// Conversas abertas, da usada por último para a mais antiga.
    pub fn open(&self) -> Vec<Conversation> {
        let state = self.lock();
        let mut found: Vec<_> = state.listeners.iter().collect();
        found.sort_by_key(|(_, l)| std::cmp::Reverse(l.active_at));
        found.into_iter().map(|(session, l)| Conversation { session: session.clone(), title: l.title.clone() }).collect()
    }

    /// Conversas abertas que não recebem um log nem um pedido de ajuda: as do plugin de antes do 0.1.2.
    pub fn outdated(&self) -> Vec<String> {
        self.lock().listeners.iter().filter(|(_, l)| !l.logs).map(|(session, _)| session.clone()).collect()
    }

    /// Endereça à conversa `session`, a que a pessoa escolheu, e espera ela buscar. Devolve o título dela, ou None se
    /// ela fechou, não entende o log ou não buscou a tempo (a mensagem é retirada e nunca será entregue). Nunca cai para outra conversa.
    pub async fn send(&self, session: &str, message: Message) -> Option<String> {
        let mut held = self.push(session, message)?;
        if let Ok(Ok(())) = tokio::time::timeout(self.wait, &mut held.taken).await {
            return Some(held.title);
        }
        self.withdraw(held)
    }

    /// Como `send`, mas a mensagem para uma conversa `hold` que não a buscou a tempo fica guardada.
    pub async fn send_or_hold(&self, session: &str, message: Message) -> Delivery {
        let Some(mut held) = self.push(session, message) else { return Delivery::Closed };
        if let Ok(Ok(())) = tokio::time::timeout(self.wait, &mut held.taken).await {
            return Delivery::Taken(held.title);
        }
        if self.lock().listeners.get(session).is_some_and(|l| l.hold) {
            return Delivery::Busy(held);
        }
        self.withdraw(held).map_or(Delivery::Closed, Delivery::Taken)
    }

    /// Espera a conversa ocupada buscar, enquanto ela valer. False = o prazo dela acabou e a mensagem foi retirada.
    pub async fn wait_held(&self, mut held: Held) -> bool {
        loop {
            let left = self.lock().listeners.get(&held.session).filter(|l| l.hold).map(|l| self.hold.saturating_sub(l.heard.elapsed()));
            let Some(left) = left else { break };
            if let Ok(taken) = tokio::time::timeout(left, &mut held.taken).await {
                return taken.is_ok();
            }
        }
        self.withdraw(held).is_some()
    }

    /// Põe a mensagem na caixa de saída, se a conversa está aberta e a entende.
    fn push(&self, session: &str, message: Message) -> Option<Held> {
        let mut state = self.lock();
        let listener = state.listeners.get(session)?;
        if message.kind == "log" && !listener.logs {
            return None;
        }
        let title = listener.title.clone();
        let (tx, taken) = oneshot::channel();
        let id = message.id.clone();
        state.pending.push(Pending { session: session.to_string(), message, taken: tx });
        Some(Held { id, session: session.to_string(), title, taken })
    }

    /// Retira a mensagem. Sob o mesmo lock do poll: ou ele já a levou (e avisou, e vem o título), ou não leva mais.
    fn withdraw(&self, mut held: Held) -> Option<String> {
        let mut state = self.lock();
        state.pending.retain(|p| p.message.id != held.id);
        held.taken.try_recv().ok().map(|()| held.title)
    }
}

/// Caminho absoluto com barras normais, como as conversas o recebem.
pub fn slashed(path: &Path) -> String {
    std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf()).to_string_lossy().replace('\\', "/")
}

pub fn home_dir() -> Option<PathBuf> {
    ["USERPROFILE", "HOME"].iter().find_map(|name| std::env::var_os(name).filter(|v| !v.is_empty())).map(PathBuf::from)
}

/// URL do daemon para quem está nesta máquina (escutando em todas as interfaces, vale o localhost).
fn local_url(mut addr: SocketAddr) -> String {
    if addr.ip().is_unspecified() {
        addr.set_ip(if addr.is_ipv4() { std::net::Ipv4Addr::LOCALHOST.into() } else { std::net::Ipv6Addr::LOCALHOST.into() });
    }
    format!("http://{addr}")
}

/// Pasta em forma comparável: absoluta, barras normais, sem a barra final; no Windows, sem diferenciar maiúsculas.
fn folder(path: &Path) -> String {
    let text = slashed(path).trim_end_matches('/').to_string();
    if cfg!(windows) { text.to_lowercase() } else { text }
}

/// Daemon do mesmo servidor aberto com outro fxpilot.toml.
pub struct Shared {
    pub token: String,
    /// Pasta do fxpilot.toml dele, onde ficam os desenhos.
    pub config_dir: PathBuf,
}

/// O daemon anunciado na porta de `listen`, se for do servidor `server_dir` e tiver token ou pasta de config
/// diferentes dos nossos. O arquivo pode ser velho: quem usa confere se o token é aceito.
pub fn shared_daemon(home: &Path, listen: &str, server_dir: &Path, token: &str, config_dir: &Path) -> Option<Shared> {
    let addrs: Vec<SocketAddr> = listen.to_socket_addrs().ok()?.collect();
    let file = home.join(".fxpilot").join("daemons").join(format!("{}.json", addrs.first()?.port()));
    let info: serde_json::Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let url = info["url"].as_str()?;
    let same = addrs.iter().any(|a| local_url(*a) == url) && folder(Path::new(info["server_dir"].as_str()?)) == folder(server_dir);
    let shared = Shared { token: info["token"].as_str()?.to_string(), config_dir: PathBuf::from(info["config_dir"].as_str()?) };
    (same && (shared.token != token || folder(&shared.config_dir) != folder(config_dir))).then_some(shared)
}

/// Grava `<home>/.fxpilot/daemons/<porta>.json` (atômico) e devolve o caminho dele.
pub fn write_discovery(home: &Path, addr: SocketAddr, token: &str, config_dir: &Path, server_dir: &Path) -> Result<PathBuf> {
    let dir = home.join(".fxpilot").join("daemons");
    std::fs::create_dir_all(&dir).with_context(|| format!("não criei {}", dir.display()))?;
    let info = json!({
        "url": local_url(addr),
        "token": token,
        "pid": std::process::id(),
        "version": env!("CARGO_PKG_VERSION"),
        "config_dir": slashed(config_dir),
        "server_dir": slashed(server_dir),
    });
    let path = dir.join(format!("{}.json", addr.port()));
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, serde_json::to_vec(&info)?).with_context(|| format!("não gravei {}", tmp.display()))?;
    std::fs::rename(&tmp, &path).with_context(|| format!("não gravei {}", path.display()))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const LONG: Duration = Duration::from_secs(60);
    const SHORT: Duration = Duration::from_millis(50);

    fn message(id: &str) -> Message {
        let (note, path, at) = ("aqui".into(), "x.jpg".into(), "agora".into());
        Message { id: id.into(), kind: "drawing", player: 1, note, path, at, text: None }
    }

    fn log_message(id: &str) -> Message {
        Message { kind: "log", text: Some("linhas".into()), ..message(id) }
    }

    fn poll(agents: &Agents, session: &str, active_at: i64) -> Option<String> {
        agents.poll(session.into(), format!("conversa {session}"), active_at, false, false).map(|m| m.id)
    }

    fn poll_logs(agents: &Agents, session: &str, active_at: i64) -> Option<String> {
        agents.poll(session.into(), format!("conversa {session}"), active_at, true, false).map(|m| m.id)
    }

    async fn start_send(agents: &Arc<Agents>, session: &'static str, id: &str) -> tokio::task::JoinHandle<Option<String>> {
        start(agents, session, message(id)).await
    }

    /// Começa o envio e espera a mensagem entrar na caixa de saída.
    async fn start(agents: &Arc<Agents>, session: &'static str, message: Message) -> tokio::task::JoinHandle<Option<String>> {
        let shared = agents.clone();
        let send = tokio::spawn(async move { shared.send(session, message).await });
        while agents.lock().pending.is_empty() {
            tokio::task::yield_now().await;
        }
        send
    }

    #[tokio::test]
    async fn vai_so_para_a_conversa_escolhida() {
        let agents = Arc::new(Agents::new(LONG, LONG));
        poll(&agents, "velha", 1);
        poll(&agents, "nova", 3);
        poll(&agents, "meio", 2);
        let order: Vec<_> = agents.open().into_iter().map(|c| c.session).collect();
        assert_eq!(order, ["nova", "meio", "velha"]);
        let send = start_send(&agents, "meio", "1").await;
        assert_eq!(poll(&agents, "velha", 1), None);
        assert_eq!(poll(&agents, "nova", 3), None);
        assert_eq!(poll(&agents, "meio", 2).as_deref(), Some("1"));
        assert_eq!(poll(&agents, "meio", 2), None);
        assert_eq!(send.await.unwrap().as_deref(), Some("conversa meio"));
    }

    #[tokio::test]
    async fn log_para_conversa_que_nao_o_entende_nao_cai_para_uma_mais_antiga() {
        let agents = Agents::new(LONG, LONG);
        poll_logs(&agents, "antiga", 1);
        poll(&agents, "recente", 2);
        let got = tokio::time::timeout(Duration::from_secs(1), agents.send("recente", log_message("1"))).await.unwrap();
        assert_eq!(got, None);
        assert_eq!(agents.outdated(), ["recente"]);
        assert_eq!(poll_logs(&agents, "antiga", 1), None);
        assert_eq!(poll_logs(&agents, "recente", 2), None);
    }

    #[tokio::test]
    async fn poll_sem_logs_nao_leva_o_log() {
        let agents = Arc::new(Agents::new(LONG, LONG));
        poll_logs(&agents, "a", 1);
        // Outro mod na mesma conversa: não apaga o que ela já entende.
        poll(&agents, "a", 1);
        let send = start(&agents, "a", log_message("1")).await;
        assert_eq!(poll(&agents, "a", 1), None);
        assert_eq!(poll_logs(&agents, "a", 1).as_deref(), Some("1"));
        assert_eq!(send.await.unwrap().as_deref(), Some("conversa a"));
    }

    #[tokio::test]
    async fn conversa_escolhida_que_fechou_nao_cai_para_outra() {
        let agents = Agents::new(LONG, LONG);
        poll(&agents, "b", 9);
        let got = tokio::time::timeout(Duration::from_secs(1), agents.send("a", message("1"))).await.unwrap();
        assert_eq!(got, None);
        assert_eq!(poll(&agents, "a", 1), None);
        assert_eq!(poll(&agents, "b", 9), None);
    }

    #[tokio::test]
    async fn mensagem_nao_buscada_e_retirada() {
        let agents = Agents::new(LONG, SHORT);
        poll(&agents, "a", 1);
        assert_eq!(agents.send("a", message("1")).await, None);
        assert_eq!(poll(&agents, "a", 1), None);
    }

    #[tokio::test]
    async fn envio_cancelado_nao_e_entregue() {
        let agents = Arc::new(Agents::new(LONG, LONG));
        poll(&agents, "a", 1);
        let send = start_send(&agents, "a", "1").await;
        send.abort();
        assert!(send.await.unwrap_err().is_cancelled());
        assert_eq!(poll(&agents, "a", 1), None);
    }

    #[tokio::test]
    async fn conversa_morta_e_ignorada() {
        let agents = Arc::new(Agents::new(Duration::from_millis(500), LONG));
        poll(&agents, "morta", 9);
        tokio::time::sleep(Duration::from_millis(600)).await;
        poll(&agents, "viva", 1);
        assert_eq!(agents.open().len(), 1);
        assert_eq!(agents.send("morta", message("1")).await, None);
        assert!(!agents.lock().listeners.contains_key("morta"));
    }

    /// Um agente que só pergunta de vez em quando.
    fn poll_held(agents: &Agents, session: &str) -> Option<String> {
        agents.poll(session.into(), format!("conversa {session}"), 1, true, true).map(|m| m.id)
    }

    #[tokio::test]
    async fn conversa_ocupada_recebe_quando_volta_a_perguntar() {
        let agents = Arc::new(Agents::new(SHORT, SHORT).holding_for(LONG));
        poll_held(&agents, "a");
        tokio::time::sleep(SHORT * 2).await;
        // Passou o prazo comum e ela continua aberta.
        assert_eq!(agents.open().len(), 1);
        let Delivery::Busy(held) = agents.send_or_hold("a", log_message("1")).await else { panic!("não ficou guardada") };
        let shared = agents.clone();
        let wait = tokio::spawn(async move { shared.wait_held(held).await });
        assert_eq!(poll_held(&agents, "b"), None);
        assert_eq!(poll_held(&agents, "a").as_deref(), Some("1"));
        assert_eq!(poll_held(&agents, "a"), None);
        assert!(wait.await.unwrap());
    }

    #[tokio::test]
    async fn guardada_some_com_o_prazo_da_conversa() {
        let agents = Agents::new(SHORT, SHORT).holding_for(Duration::from_millis(300));
        poll_held(&agents, "a");
        let Delivery::Busy(held) = agents.send_or_hold("a", log_message("1")).await else { panic!("não ficou guardada") };
        assert!(!agents.wait_held(held).await);
        assert_eq!(agents.open(), []);
        assert_eq!(poll_held(&agents, "a"), None);
    }

    #[tokio::test]
    async fn desenho_e_conversa_comum_nao_ficam_guardados() {
        let agents = Agents::new(LONG, SHORT).holding_for(LONG);
        poll_held(&agents, "a");
        assert_eq!(agents.send("a", log_message("1")).await, None);
        assert_eq!(poll_held(&agents, "a"), None);
        poll_logs(&agents, "comum", 1);
        assert!(matches!(agents.send_or_hold("comum", log_message("2")).await, Delivery::Closed));
        assert_eq!(poll_logs(&agents, "comum", 1), None);
    }

    #[test]
    fn grava_o_arquivo_de_descoberta() {
        let home = std::env::temp_dir().join(format!("fxpilot-home-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let addr = "0.0.0.0:30125".parse().unwrap();
        let path = write_discovery(&home, addr, "abc", Path::new("cfg"), &home.join("server")).unwrap();
        assert_eq!(path, home.join(".fxpilot").join("daemons").join("30125.json"));
        let info: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(info["url"], "http://127.0.0.1:30125");
        assert_eq!(info["token"], "abc");
        assert_eq!(info["pid"], std::process::id());
        assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(info["config_dir"], slashed(&std::env::current_dir().unwrap().join("cfg")));
        assert_eq!(info["server_dir"], slashed(&home.join("server")));
        assert!(!info["config_dir"].as_str().unwrap().contains('\\'));
        // Regravar por cima do arquivo velho funciona.
        write_discovery(&home, addr, "def", &home, &home).unwrap();
        assert_eq!(std::fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }
}
