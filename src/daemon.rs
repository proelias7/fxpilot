//! Processo residente: dono dos processos do ambiente e fonte de logs para o MCP e para a interface.
//! API HTTP só em localhost, protegida pelo token do fxpilot (header x-fxpilot-token).

use crate::agents::{self, Agents, Message};
use crate::config::Config;
use crate::drawing::{self, Drawings};
use crate::game::LogSource;
use crate::logbuf::clean;
use crate::players::{Player, Players};
use crate::proc::NoWindow;
use crate::supervisor::Supervisor;
use crate::updater::Updater;
use anyhow::{Context, Result};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tower_http::cors::CorsLayer;

/// Um desenho leva a tela inteira em base64: passa dos 2 MB padrão do axum.
const DRAWING_LIMIT: usize = 16 * 1024 * 1024;

struct App {
    cfg: Arc<Config>,
    token: String,
    game: Players,
    sup: Supervisor,
    updater: Updater,
    agents: Agents,
    /// Arquivo de descoberta gravado na partida, apagado no `/shutdown`.
    discovery: OnceLock<PathBuf>,
}

#[derive(Deserialize)]
struct LogQuery {
    since: Option<u64>,
    contains: Option<String>,
    limit: Option<usize>,
    /// 1 = mantém as cores ANSI (para a interface). Sem isso as linhas vêm limpas.
    raw: Option<u8>,
}

#[derive(Deserialize)]
struct CommandBody {
    command: String,
}

#[derive(Deserialize)]
struct DrawingBody {
    /// JPEG em base64, sem o prefixo `data:`.
    image: String,
    #[serde(default)]
    note: String,
}

#[derive(Deserialize)]
struct PollBody {
    session: String,
    title: String,
    active_at: i64,
}

#[derive(Deserialize)]
struct ResultBody {
    id: String,
    delivered: bool,
}

#[derive(Deserialize)]
struct PlayerQuery {
    #[serde(default)]
    player: Player,
}

fn reply(result: Result<Value>) -> Response {
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("{e:#}") }))).into_response(),
    }
}

async fn auth(State(app): State<Arc<App>>, req: Request, next: Next) -> Response {
    // O preflight de CORS não carrega o header.
    if req.method() == Method::OPTIONS || req.headers().get("x-fxpilot-token").is_some_and(|t| t.as_bytes() == app.token.as_bytes()) {
        return next.run(req).await;
    }
    StatusCode::FORBIDDEN.into_response()
}

/// Versão do fxpilot que este daemon está rodando; o MCP a compara com a dele para reiniciar um daemon velho.
async fn version() -> Response {
    Json(json!({ "version": env!("CARGO_PKG_VERSION") })).into_response()
}

/// Encerra o daemon (usado pelo MCP quando a versão dele mudou). Responde antes de sair.
async fn shutdown(State(app): State<Arc<App>>) -> Response {
    if let Some(path) = app.discovery.get() {
        let _ = std::fs::remove_file(path);
    }
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        std::process::exit(0);
    });
    Json(json!({ "ok": true })).into_response()
}

async fn status(State(app): State<Arc<App>>) -> Response {
    let mut status = app.sup.status().await;
    if let Ok(s) = &mut status {
        s["version"] = env!("CARGO_PKG_VERSION").into();
        // Durante o carregamento só existem a página raiz e a tela de loading. A interface espera
        // este sinal para encaixar o game: mexer na janela dele antes disso trava o carregamento.
        for player in Player::ALL {
            let name = player.client_name();
            let loaded = s[name]["running"] == true
                && app
                    .game
                    .get(player)
                    .cdp
                    .resources()
                    .await
                    .is_ok_and(|r| r.iter().any(|n| n == "agent_bridge") || r.iter().filter(|n| *n != "game").count() >= 2);
            s[name]["loaded"] = loaded.into();
        }
    }
    reply(status)
}

async fn control(State(app): State<Arc<App>>, Path((target, action)): Path<(String, String)>) -> Response {
    reply(app.sup.control(&target, &action).await)
}

/// Passa a vigiar o perfil leve aplicado por um processo que já vai sair (comando `call`).
async fn watch_profile(State(app): State<Arc<App>>) -> Response {
    crate::profile::restore_if_closed(&app.cfg).await;
    Json(json!({ "ok": true })).into_response()
}

/// Abre o HeidiSQL conectado no banco (botão "Banco de Dados" da interface).
async fn db_editor(State(app): State<Arc<App>>) -> Response {
    reply(crate::mariadb::open_editor(&app.cfg).await.map(|msg| json!({ "done": [msg] })))
}

async fn command(State(app): State<Arc<App>>, Json(body): Json<CommandBody>) -> Response {
    reply(app.game.one.server_command(&body.command).await)
}

/// Comando no console do client (o mesmo que digitar no F8). `?player=2` vai para o segundo FiveM.
async fn client_command(State(app): State<Arc<App>>, Query(q): Query<PlayerQuery>, Json(body): Json<CommandBody>) -> Response {
    reply(app.game.get(q.player).client("command", serde_json::json!({ "command": body.command })).await)
}

/// Desenho feito na interface por cima do jogo; o MCP o entrega pela tool `user_drawing`.
async fn save_drawing(State(app): State<Arc<App>>, Query(q): Query<PlayerQuery>, Json(body): Json<DrawingBody>) -> Response {
    let jpeg = match drawing::decode(&body.image) {
        Ok(jpeg) => jpeg,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("{e:#}") }))).into_response(),
    };
    let drawings = Drawings::new(&app.cfg.dir);
    let path = match drawings.save(q.player, &body.note, &jpeg) {
        Ok(path) => path,
        Err(e) => return reply(Err(e)),
    };
    let id = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let sent_to = match drawings.meta(&id) {
        Some(meta) => {
            let message = Message { id, player: meta.player, note: meta.note, path: agents::slashed(&path), at: meta.at };
            app.agents.send(message).await
        }
        None => None,
    };
    reply(Ok(json!({ "ok": true, "path": path, "sent_to": sent_to })))
}

/// Chamado a cada ~1 s por cada conversa aberta: registra a conversa e entrega o que for dela.
async fn agent_poll(State(app): State<Arc<App>>, Json(body): Json<PollBody>) -> Response {
    Json(json!({ "message": app.agents.poll(body.session, body.title, body.active_at) })).into_response()
}

/// A conversa avisa se o prompt entrou; entregue, o desenho deixa de ser pendente.
async fn agent_result(State(app): State<Arc<App>>, Json(body): Json<ResultBody>) -> Response {
    let drawings = Drawings::new(&app.cfg.dir);
    let found = if body.delivered { drawings.mark_seen(&body.id) } else { Ok(drawings.meta(&body.id).is_some()) };
    reply(found.map(|ok| json!({ "ok": ok })))
}

async fn logs(State(app): State<Arc<App>>, Path(source): Path<String>, Query(q): Query<LogQuery>) -> Response {
    let limit = q.limit.unwrap_or(200);
    let (source, player) = match source.as_str() {
        "server" => (LogSource::Server, Player::One),
        "client" => (LogSource::Client, Player::One),
        "nui" => (LogSource::Nui, Player::One),
        "client2" => (LogSource::Client, Player::Two),
        "nui2" => (LogSource::Nui, Player::Two),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    // Servidor iniciado pelo fxpilot: log completo da saída do processo. Senão, o buffer da bridge.
    if matches!(source, LogSource::Server) && (app.sup.server_owned().await || app.sup.server_log.lock().unwrap().seq > 0) {
        let (mut lines, cursor) = app.sup.server_log.lock().unwrap().since(q.since.unwrap_or(0));
        if let Some(needle) = q.contains.as_deref().map(str::to_lowercase) {
            lines.retain(|l| clean(l).to_lowercase().contains(&needle));
        }
        if q.raw != Some(1) {
            lines = lines.iter().map(|l| clean(l)).collect();
        }
        let skip = lines.len().saturating_sub(limit);
        return Json(json!({ "lines": &lines[skip..], "cursor": cursor, "omitted": skip, "from": "process" })).into_response();
    }
    reply(app.game.get(player).logs(source, q.since, q.contains.as_deref(), limit).await)
}

/// Situação da atualização; a primeira consulta do processo já dispara a verificação em segundo plano.
async fn update_status(State(app): State<Arc<App>>) -> Response {
    Json(app.updater.status()).into_response()
}

async fn update_check(State(app): State<Arc<App>>) -> Response {
    Json(app.updater.check()).into_response()
}

async fn update_download(State(app): State<Arc<App>>) -> Response {
    Json(app.updater.download()).into_response()
}

pub async fn run(cfg: Arc<Config>) -> Result<()> {
    // Sobra de uma queda: se o FiveM não está aberto, devolve as configurações gráficas do usuário.
    crate::profile::restore_if_closed(&cfg).await;
    // Criado na partida: guarda o caminho do executável antes de qualquer troca.
    let updater = Updater::new(&cfg);
    let app = Arc::new(App {
        cfg: cfg.clone(),
        token: cfg.token()?,
        game: Players::new(cfg.clone())?,
        sup: Supervisor::new(cfg.clone()),
        updater,
        agents: Agents::default(),
        discovery: OnceLock::new(),
    });
    let router = Router::new()
        .route("/status", get(status))
        .route("/version", get(version))
        .route("/shutdown", post(shutdown))
        .route("/control/{target}/{action}", post(control))
        .route("/logs/{source}", get(logs))
        .route("/command", post(command))
        .route("/db-editor", post(db_editor))
        .route("/watch-profile", post(watch_profile))
        .route("/client-command", post(client_command))
        .route("/drawing", post(save_drawing).layer(DefaultBodyLimit::max(DRAWING_LIMIT)))
        .route("/update", get(update_status))
        .route("/update/check", post(update_check))
        .route("/update/download", post(update_download))
        .route("/agent/poll", post(agent_poll))
        .route("/agent/result", post(agent_result))
        .layer(middleware::from_fn_with_state(app.clone(), auth))
        .layer(CorsLayer::permissive())
        .with_state(app.clone());
    let listener = tokio::net::TcpListener::bind(&cfg.daemon.listen).await.with_context(|| format!("não abri {}", cfg.daemon.listen))?;
    eprintln!("fxpilot daemon em http://{}", cfg.daemon.listen);
    publish(&app, &listener);
    axum::serve(listener, router).await?;
    Ok(())
}

/// Grava o arquivo de descoberta; sem ele o daemon funciona, só as conversas não o acham.
fn publish(app: &App, listener: &tokio::net::TcpListener) {
    let written = agents::home_dir()
        .context("sem USERPROFILE nem HOME")
        .and_then(|home| agents::write_discovery(&home, listener.local_addr()?, &app.token, &app.cfg.dir, &app.cfg.server.dir));
    match written {
        Ok(path) => drop(app.discovery.set(path)),
        Err(e) => eprintln!("fxpilot: não gravei o arquivo de descoberta: {e:#}"),
    }
}

/// Cliente da API do daemon, usado pelo processo MCP. Sobe o daemon em segundo plano se ele não estiver no ar.
pub struct DaemonClient {
    cfg: Arc<Config>,
    http: reqwest::Client,
    token: String,
}

impl DaemonClient {
    pub fn new(cfg: Arc<Config>) -> Result<Self> {
        Ok(Self { token: cfg.token()?, http: reqwest::Client::builder().timeout(Duration::from_secs(300)).build()?, cfg })
    }

    pub async fn running(&self) -> bool {
        tokio::net::TcpStream::connect(&self.cfg.daemon.listen).await.is_ok()
    }

    async fn ensure(&self) -> Result<()> {
        if self.running().await {
            // Daemon residente de uma versão anterior (ex.: sem o perfil leve) seguiria atendendo o MCP novo.
            match self.remote_version().await {
                RemoteVersion::Unreachable => return Ok(()),
                // De outra config: derrubá-lo mataria o dono do servidor que está rodando.
                RemoteVersion::Forbidden => anyhow::bail!(self.forbidden()),
                RemoteVersion::Reported(v) if version_matches(Some(&v)) => return Ok(()),
                _ => {}
            }
            eprintln!("fxpilot: daemon em execução é de outra versão, reiniciando");
            self.stop_daemon().await?;
        }
        self.spawn_daemon().await
    }

    /// Pergunta a versão ao daemon. Daemon antigo não tem `/version` (404) ou não responde com o campo.
    async fn remote_version(&self) -> RemoteVersion {
        let res =
            match self.http.get(format!("http://{}/version", self.cfg.daemon.listen)).header("x-fxpilot-token", &self.token).send().await {
                Ok(r) => r,
                Err(_) => return RemoteVersion::Unreachable,
            };
        let status = res.status();
        classify_version(status, res.json::<Value>().await.ok().as_ref())
    }

    fn forbidden(&self) -> String {
        format!(
            "outro fxpilot, com outro fxpilot.toml (token diferente), já está usando {}. Use a mesma config dele (o --config \
             na linha de comando do fxpilot.exe daemon em execução) ou outro daemon.listen nesta. Nada foi encerrado.",
            self.cfg.daemon.listen
        )
    }

    /// Derruba o daemon velho: pede `/shutdown` e, se ele não suporta (versões antigas), mata quem escuta na porta.
    /// Os filhos dele (FXServer, banco) podem continuar de pé sem dono; o daemon novo os detecta pela porta.
    async fn stop_daemon(&self) -> Result<()> {
        let _ = self.send(self.http.post(format!("http://{}/shutdown", self.cfg.daemon.listen))).await;
        if self.wait_port_free(Duration::from_secs(5)).await {
            return Ok(());
        }
        if let Some(port) = listen_port(&self.cfg.daemon.listen) {
            let out = tokio::process::Command::new("netstat")
                .args(["-ano", "-p", "tcp"])
                .no_window()
                .output()
                .await
                .context("não rodei o netstat")?;
            if let Some(pid) = parse_netstat_pid(&String::from_utf8_lossy(&out.stdout), port).filter(|p| *p != std::process::id()) {
                tokio::process::Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/F"])
                    .no_window()
                    .output()
                    .await
                    .context("não rodei o taskkill")?;
            }
        }
        if !self.wait_port_free(Duration::from_secs(10)).await {
            anyhow::bail!("não consegui encerrar o daemon antigo do fxpilot em {}", self.cfg.daemon.listen);
        }
        Ok(())
    }

    async fn wait_port_free(&self, max: Duration) -> bool {
        let deadline = std::time::Instant::now() + max;
        while self.running().await {
            if std::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        true
    }

    async fn spawn_daemon(&self) -> Result<()> {
        // Start-Process não repassa os handles herdados: com spawn direto o daemon seguraria o
        // stdin/stdout do MCP e a sessão que o iniciou não conseguiria encerrar.
        let quote = |p: &std::path::Path| format!("'{}'", p.display().to_string().replace('\'', "''"));
        let script = format!(
            "Start-Process -WindowStyle Hidden -FilePath {} -ArgumentList '--config', '\"{}\"', 'daemon'",
            quote(&std::env::current_exe()?),
            self.cfg.path.display().to_string().replace('\'', "''")
        );
        tokio::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .no_window()
            .status()
            .await
            .context("não iniciei o daemon do fxpilot")?;
        for _ in 0..50 {
            if self.running().await {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        anyhow::bail!("o daemon do fxpilot não subiu em {}", self.cfg.daemon.listen)
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<Value> {
        let res = req.header("x-fxpilot-token", &self.token).send().await?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if status == reqwest::StatusCode::FORBIDDEN {
            anyhow::bail!(self.forbidden());
        }
        if !status.is_success() {
            anyhow::bail!("{}", body["error"].as_str().unwrap_or(status.as_str()));
        }
        Ok(body)
    }

    pub async fn status(&self) -> Result<Value> {
        self.ensure().await?;
        self.send(self.http.get(format!("http://{}/status", self.cfg.daemon.listen))).await
    }

    pub async fn control(&self, target: &str, action: &str) -> Result<Value> {
        self.ensure().await?;
        self.send(self.http.post(format!("http://{}/control/{target}/{action}", self.cfg.daemon.listen))).await
    }

    /// Entrega ao daemon a restauração do perfil leve; um daemon que sobe agora já faz isso na partida.
    pub async fn watch_profile(&self) -> Result<()> {
        self.ensure().await?;
        self.send(self.http.post(format!("http://{}/watch-profile", self.cfg.daemon.listen))).await.map(drop)
    }

    /// Log do servidor pelo daemon (só quando ele já está no ar; não o inicia).
    pub async fn server_logs(&self, since: Option<u64>, contains: Option<&str>, limit: usize) -> Result<Value> {
        let mut query: Vec<(&str, String)> = vec![("limit", limit.to_string())];
        if let Some(s) = since {
            query.push(("since", s.to_string()));
        }
        if let Some(c) = contains {
            query.push(("contains", c.to_string()));
        }
        self.send(self.http.get(format!("http://{}/logs/server", self.cfg.daemon.listen)).query(&query)).await
    }
}

enum RemoteVersion {
    /// Respondeu com a versão.
    Reported(String),
    /// Está de pé mas não informa versão (daemon antigo, sem a rota): é reiniciado.
    Unknown,
    /// Recusou o token: é o daemon de outro fxpilot.toml. Não mexe.
    Forbidden,
    /// Não deu para falar com ele; não mexe.
    Unreachable,
}

/// Resposta de `/version`. A autenticação roda antes das rotas, então token errado dá 403 mesmo num daemon
/// antigo sem a rota; 404 só chega com o token certo.
fn classify_version(status: reqwest::StatusCode, body: Option<&Value>) -> RemoteVersion {
    if status == reqwest::StatusCode::FORBIDDEN {
        return RemoteVersion::Forbidden;
    }
    match body.filter(|_| status.is_success()).and_then(parse_version) {
        Some(v) => RemoteVersion::Reported(v),
        None => RemoteVersion::Unknown,
    }
}

fn parse_version(body: &Value) -> Option<String> {
    body["version"].as_str().map(str::to_string)
}

/// Serve a mesma versão do binário atual ou uma mais nova; sem versão (daemon antigo) não serve.
/// Mais nova: depois da atualização automática o MCP ainda aberto sobe o daemon já pelo executável novo,
/// e exigir igualdade o faria reiniciar o daemon a cada chamada.
fn version_matches(reported: Option<&str>) -> bool {
    let current = env!("CARGO_PKG_VERSION");
    reported.is_some_and(|v| v == current || crate::update::is_newer(v, current))
}

fn listen_port(listen: &str) -> Option<u16> {
    listen.rsplit_once(':')?.1.parse().ok()
}

/// PID que escuta (LISTENING) na porta, a partir da saída de `netstat -ano`.
fn parse_netstat_pid(out: &str, port: u16) -> Option<u32> {
    let suffix = format!(":{port}");
    out.lines().find_map(|l| {
        let cols: Vec<&str> = l.split_whitespace().collect();
        // TCP  127.0.0.1:30125  0.0.0.0:0  LISTENING  1234
        // O estado vem traduzido (LISTENING, ESCUTANDO...): a linha de escuta é a de endereço externo ":0".
        if cols.len() >= 5 && cols[0].eq_ignore_ascii_case("tcp") && cols[1].ends_with(&suffix) && cols[2].ends_with(":0") {
            cols[4].parse().ok()
        } else {
            None
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compara_versao() {
        assert!(version_matches(Some(env!("CARGO_PKG_VERSION"))));
        assert!(!version_matches(Some("0.0.1")));
        assert!(version_matches(Some("999.0.0")));
        assert!(!version_matches(None));
    }

    #[test]
    fn status_do_version_vira_variante() {
        use reqwest::StatusCode as S;
        let body = json!({ "version": "0.1.4" });
        assert!(matches!(classify_version(S::OK, Some(&body)), RemoteVersion::Reported(v) if v == "0.1.4"));
        assert!(matches!(classify_version(S::FORBIDDEN, None), RemoteVersion::Forbidden));
        assert!(matches!(classify_version(S::NOT_FOUND, None), RemoteVersion::Unknown));
        assert!(matches!(classify_version(S::OK, Some(&json!({}))), RemoteVersion::Unknown));
    }

    /// Config mínima numa pasta própria (cada uma ganha o seu token).
    fn config(name: &str, listen: &str) -> Arc<Config> {
        let dir = std::env::temp_dir().join(format!("fxpilot-daemon-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("server.cfg"), "set rcon_password x\n").unwrap();
        let toml = format!(
            "[server]\ndir = '{d}'\nexe = 'FXServer.exe'\nargs = []\ncfg = 'server.cfg'\nendpoint = '127.0.0.1:1'\nbridge_dir = 'resources'\n[db]\n[client]\nexe = '{d}/FiveM.exe'\ndevtools = '127.0.0.1:1'\n[daemon]\nlisten = '{listen}'\n",
            d = dir.display()
        );
        std::fs::write(dir.join("fxpilot.toml"), toml).unwrap();
        Arc::new(Config::load(&dir.join("fxpilot.toml")).unwrap())
    }

    /// Daemon sem a rota /version (como os antigos) e com a mesma camada de autenticação.
    #[tokio::test]
    async fn daemon_de_outra_config_nao_e_derrubado() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let listen = listener.local_addr().unwrap().to_string();
        let cfg = config("dono", &listen);
        let app = Arc::new(App {
            cfg: cfg.clone(),
            token: cfg.token().unwrap(),
            game: Players::new(cfg.clone()).unwrap(),
            sup: Supervisor::new(cfg.clone()),
            updater: Updater::new(&cfg),
            agents: Agents::default(),
            discovery: OnceLock::new(),
        });
        let router =
            Router::new().route("/status", get(|| async { "{}" })).layer(middleware::from_fn_with_state(app.clone(), auth)).with_state(app);
        tokio::spawn(async move { axum::serve(listener, router).await });

        let owner = DaemonClient::new(cfg).unwrap();
        assert!(matches!(owner.remote_version().await, RemoteVersion::Unknown));
        let other = DaemonClient::new(config("outro", &listen)).unwrap();
        assert!(matches!(other.remote_version().await, RemoteVersion::Forbidden));
        let error = other.control("server", "stop").await.unwrap_err().to_string();
        assert!(error.contains("outro fxpilot") && error.contains(&listen), "{error}");
        assert!(owner.running().await);
    }

    #[test]
    fn le_versao_do_corpo() {
        assert_eq!(parse_version(&json!({ "version": "0.1.4" })).as_deref(), Some("0.1.4"));
        assert_eq!(parse_version(&json!({ "error": "x" })), None);
    }

    #[test]
    fn acha_pid_na_saida_do_netstat() {
        let out = "Conexões ativas\n\n  Proto  Endereço local          Endereço externo       Estado           PID\n  \
            TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1000\n  \
            TCP    127.0.0.1:30125        0.0.0.0:0              LISTENING       4321\n  \
            TCP    127.0.0.1:30125        127.0.0.1:50000        ESTABLISHED     4321\n  \
            TCP    127.0.0.1:130125       0.0.0.0:0              LISTENING       77\n";
        assert_eq!(parse_netstat_pid(out, 30125), Some(4321));
        assert_eq!(parse_netstat_pid(out, 135), Some(1000));
        let pt = "  TCP    127.0.0.1:30125        0.0.0.0:0              ESCUTANDO       555\n";
        assert_eq!(parse_netstat_pid(pt, 30125), Some(555));
        assert_eq!(parse_netstat_pid(out, 9999), None);
        assert_eq!(listen_port("127.0.0.1:30125"), Some(30125));
        assert_eq!(listen_port("abc"), None);
    }
}
