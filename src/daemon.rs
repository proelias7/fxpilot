//! Processo residente: dono dos processos do ambiente e fonte de logs para o MCP e para a interface.
//! API HTTP só em localhost, protegida pelo token do fxpilot (header x-fxpilot-token).

use crate::config::Config;
use crate::game::{Game, LogSource};
use crate::logbuf::clean;
use crate::proc::NoWindow;
use crate::supervisor::Supervisor;
use anyhow::{Context, Result};
use axum::extract::{Path, Query, Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tower_http::cors::CorsLayer;

struct App {
    cfg: Arc<Config>,
    token: String,
    game: Game,
    sup: Supervisor,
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

async fn status(State(app): State<Arc<App>>) -> Response {
    let mut status = app.sup.status().await;
    if let Ok(s) = &mut status {
        // Durante o carregamento só existem a página raiz e a tela de loading. A interface espera
        // este sinal para encaixar o game: mexer na janela dele antes disso trava o carregamento.
        let loaded = s["client"]["running"] == true
            && app
                .game
                .cdp
                .resources()
                .await
                .is_ok_and(|r| r.iter().any(|n| n == "agent_bridge") || r.iter().filter(|n| *n != "game").count() >= 2);
        s["client"]["loaded"] = loaded.into();
    }
    reply(status)
}

async fn control(State(app): State<Arc<App>>, Path((target, action)): Path<(String, String)>) -> Response {
    reply(app.sup.control(&target, &action).await)
}

/// Abre o HeidiSQL conectado no banco (botão "Banco de Dados" da interface).
async fn db_editor(State(app): State<Arc<App>>) -> Response {
    reply(crate::mariadb::open_editor(&app.cfg).await.map(|msg| json!({ "done": [msg] })))
}

async fn command(State(app): State<Arc<App>>, Json(body): Json<CommandBody>) -> Response {
    reply(app.game.server_command(&body.command).await)
}

/// Comando no console do client (o mesmo que digitar no F8).
async fn client_command(State(app): State<Arc<App>>, Json(body): Json<CommandBody>) -> Response {
    reply(app.game.client("command", serde_json::json!({ "command": body.command })).await)
}

async fn logs(State(app): State<Arc<App>>, Path(source): Path<String>, Query(q): Query<LogQuery>) -> Response {
    let limit = q.limit.unwrap_or(200);
    let source = match source.as_str() {
        "server" => LogSource::Server,
        "client" => LogSource::Client,
        "nui" => LogSource::Nui,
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
    reply(app.game.logs(source, q.since, q.contains.as_deref(), limit).await)
}

pub async fn run(cfg: Arc<Config>) -> Result<()> {
    // Sobra de uma queda: se o FiveM não está aberto, devolve as configurações gráficas do usuário.
    crate::profile::restore_if_closed().await;
    let app = Arc::new(App { cfg: cfg.clone(), token: cfg.token()?, game: Game::new(cfg.clone())?, sup: Supervisor::new(cfg.clone()) });
    let router = Router::new()
        .route("/status", get(status))
        .route("/control/{target}/{action}", post(control))
        .route("/logs/{source}", get(logs))
        .route("/command", post(command))
        .route("/db-editor", post(db_editor))
        .route("/client-command", post(client_command))
        .layer(middleware::from_fn_with_state(app.clone(), auth))
        .layer(CorsLayer::permissive())
        .with_state(app);
    let listener = tokio::net::TcpListener::bind(&cfg.daemon.listen).await.with_context(|| format!("não abri {}", cfg.daemon.listen))?;
    eprintln!("fxpilot daemon em http://{}", cfg.daemon.listen);
    axum::serve(listener, router).await?;
    Ok(())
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
            return Ok(());
        }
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
