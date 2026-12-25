//! Cliente do DevTools Protocol da NUI do FiveM. Uma conexão com a página raiz dá acesso ao
//! contexto JS de cada resource, a clique/tecla sintéticos e a screenshot, tudo sem foco na janela.

use crate::logbuf::LogBuf;
use anyhow::{Context, Result, anyhow, bail};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::{Mutex, mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

struct Conn {
    tx: mpsc::UnboundedSender<String>,
    pending: Arc<StdMutex<HashMap<u64, oneshot::Sender<Value>>>>,
    /// (id do contexto, nome da resource), na ordem de criação.
    contexts: Arc<StdMutex<Vec<(i64, String)>>>,
    next_id: AtomicU64,
    alive: Arc<AtomicBool>,
}

impl Conn {
    async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        self.tx
            .send(json!({ "id": id, "method": method, "params": params }).to_string())
            .map_err(|_| anyhow!("o DevTools da NUI desconectou"))?;
        let reply = rx.await.map_err(|_| anyhow!("o DevTools da NUI desconectou durante a chamada"))?;
        if let Some(e) = reply.get("error") {
            bail!("DevTools: {}", e["message"].as_str().unwrap_or("erro"));
        }
        Ok(reply["result"].clone())
    }

    fn context(&self, resource: &str) -> Option<i64> {
        self.contexts.lock().unwrap().iter().find(|(_, name)| name == resource).map(|(id, _)| *id)
    }
}

pub enum Place {
    InServer,
    /// URL do WebSocket do DevTools da página do menu.
    Menu(String),
    Closed,
}

/// Troca o host e a porta da URL de WebSocket pelos do endereço consultado, mantendo o caminho.
/// Os dois FiveM usam a mesma porta: uma URL que voltasse com 127.0.0.1 levaria o player 2 ao player 1.
fn on_addr(url: &str, addr: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else { return url.to_string() };
    let path = rest.find('/').map_or("", |i| &rest[i..]);
    format!("{scheme}://{addr}{path}")
}

pub struct Cdp {
    addr: String,
    /// URL da página raiz da NUI (Config::nui_root).
    root: String,
    /// O que dizer quando nada responde em `addr`.
    closed: String,
    http: reqwest::Client,
    conn: Mutex<Option<Arc<Conn>>>,
    pub console: Arc<StdMutex<LogBuf>>,
}

/// "nui://painel" e "https://cfx-nui-painel" viram "painel".
fn resource_of(origin: &str) -> String {
    origin.trim_start_matches("nui://").trim_start_matches("https://cfx-nui-").to_string()
}

/// O emulador guarda as NUIs que ninguém usou (`__wake`, em sim/src/page/root.js): traz a da resource de volta e a
/// espera carregar. None se não há o que esperar, como no jogo de verdade.
async fn wake(conn: &Conn, resource: &str) -> Result<Option<i64>> {
    let expression = format!("window.__wake?.({}) ?? false", json!(resource));
    let r = conn.call("Runtime.evaluate", json!({ "expression": expression, "returnByValue": true })).await?;
    if r["result"]["value"] != true {
        // Ela pode ter acabado de carregar entre a procura do contexto e esta resposta.
        return Ok(conn.context(resource));
    }
    for _ in 0..100 {
        if let Some(ctx) = conn.context(resource) {
            let ready = json!({ "expression": "document.readyState === 'complete' && location.href !== 'about:blank'", "contextId": ctx, "returnByValue": true });
            // O contexto pode ser o da página vazia, que some quando a de verdade chega.
            if conn.call("Runtime.evaluate", ready).await.is_ok_and(|r| r["result"]["value"] == true) {
                return Ok(Some(ctx));
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    Ok(conn.context(resource))
}

impl Cdp {
    pub fn new(addr: String, root: String, closed: String) -> Self {
        Self {
            addr,
            root,
            closed,
            http: reqwest::Client::new(),
            conn: Mutex::new(None),
            console: Arc::new(StdMutex::new(LogBuf::new(2000))),
        }
    }

    async fn targets(&self) -> Result<Vec<Value>> {
        Ok(self.http.get(format!("http://{}/json/list", self.addr)).send().await.map_err(|_| anyhow!("{}", self.closed))?.json().await?)
    }

    /// Onde o client está: dentro de um servidor, no menu inicial ou fechado.
    pub async fn place(&self) -> Place {
        match self.targets().await {
            Err(_) => Place::Closed,
            Ok(t) if t.iter().any(|t| t["url"] == self.root) => Place::InServer,
            Ok(t) => t
                .iter()
                .find(|t| t["url"].as_str().is_some_and(|u| u.contains("nui-game-internal")))
                .and_then(|t| t["webSocketDebuggerUrl"].as_str())
                .map_or(Place::Closed, |ws| Place::Menu(on_addr(ws, &self.addr))),
        }
    }

    /// Avalia JS numa página fora da conexão principal (o menu inicial) e fecha.
    pub async fn eval_once(ws_url: &str, expression: &str) -> Result<()> {
        let (mut ws, _) = tokio_tungstenite::connect_async(ws_url).await?;
        ws.send(Message::text(json!({ "id": 1, "method": "Runtime.evaluate", "params": { "expression": expression } }).to_string()))
            .await?;
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), ws.next()).await;
        Ok(())
    }

    async fn connect(&self) -> Result<Conn> {
        let targets = self.targets().await?;
        let url = targets
            .iter()
            .find(|t| t["url"] == self.root)
            .and_then(|t| t["webSocketDebuggerUrl"].as_str())
            .context("o client não está dentro de um servidor (tela inicial do FiveM); use game_connect")?;
        let (ws, _) = tokio_tungstenite::connect_async(on_addr(url, &self.addr)).await.context("não conectei no DevTools da NUI")?;
        let (mut sink, mut stream) = ws.split();

        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(text) = rx.recv().await {
                if sink.send(Message::text(text)).await.is_err() {
                    break;
                }
            }
        });

        let pending: Arc<StdMutex<HashMap<u64, oneshot::Sender<Value>>>> = Default::default();
        let contexts: Arc<StdMutex<Vec<(i64, String)>>> = Default::default();
        let alive = Arc::new(AtomicBool::new(true));
        let (pending2, contexts2, alive2, console) = (pending.clone(), contexts.clone(), alive.clone(), self.console.clone());
        tokio::spawn(async move {
            while let Some(Ok(msg)) = stream.next().await {
                let Message::Text(text) = msg else { continue };
                let Ok(v) = serde_json::from_str::<Value>(text.as_str()) else {
                    continue;
                };
                if let Some(id) = v["id"].as_u64() {
                    if let Some(reply) = pending2.lock().unwrap().remove(&id) {
                        let _ = reply.send(v);
                    }
                    continue;
                }
                let p = &v["params"];
                let name_of = |id: i64| {
                    contexts2.lock().unwrap().iter().find(|(c, _)| *c == id).map(|(_, n)| n.clone()).unwrap_or_else(|| "?".into())
                };
                match v["method"].as_str() {
                    Some("Runtime.executionContextCreated") => {
                        let c = &p["context"];
                        contexts2.lock().unwrap().push((c["id"].as_i64().unwrap_or(0), resource_of(c["origin"].as_str().unwrap_or(""))));
                    }
                    Some("Runtime.executionContextDestroyed") => {
                        let id = p["executionContextId"].as_i64().unwrap_or(0);
                        contexts2.lock().unwrap().retain(|(c, _)| *c != id);
                    }
                    Some("Runtime.executionContextsCleared") => contexts2.lock().unwrap().clear(),
                    Some("Runtime.consoleAPICalled") => {
                        let args: Vec<String> = p["args"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|a| match &a["value"] {
                                Value::Null => a["description"].as_str().unwrap_or("").to_string(),
                                Value::String(s) => s.clone(),
                                other => other.to_string(),
                            })
                            .collect();
                        let line = format!(
                            "[{}] {}: {}",
                            name_of(p["executionContextId"].as_i64().unwrap_or(0)),
                            p["type"].as_str().unwrap_or("log"),
                            args.join(" ")
                        );
                        console.lock().unwrap().push(line);
                    }
                    Some("Runtime.exceptionThrown") => {
                        let d = &p["exceptionDetails"];
                        let text = d["exception"]["description"].as_str().or(d["text"].as_str()).unwrap_or("exceção");
                        let line = format!("[{}] error: {}", name_of(d["executionContextId"].as_i64().unwrap_or(0)), text);
                        console.lock().unwrap().push(line);
                    }
                    _ => {}
                }
            }
            alive2.store(false, Ordering::Relaxed);
            pending2.lock().unwrap().clear();
        });

        let conn = Conn { tx, pending, contexts, next_id: AtomicU64::new(1), alive };
        // Os contextos existentes chegam como eventos antes da resposta do enable.
        conn.call("Runtime.enable", json!({})).await?;
        Ok(conn)
    }

    async fn conn(&self) -> Result<Arc<Conn>> {
        let mut guard = self.conn.lock().await;
        if let Some(c) = guard.as_ref().filter(|c| c.alive.load(Ordering::Relaxed)) {
            return Ok(c.clone());
        }
        let c = Arc::new(self.connect().await?);
        *guard = Some(c.clone());
        Ok(c)
    }

    /// Se já há uma conexão com a página.
    pub async fn connected(&self) -> bool {
        self.conn.lock().await.as_ref().is_some_and(|c| c.alive.load(Ordering::Relaxed))
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value> {
        self.conn().await?.call(method, params).await
    }

    pub async fn has_context(&self, resource: &str) -> Result<bool> {
        Ok(self.conn().await?.context(resource).is_some())
    }

    /// Nomes das resources com NUI carregada, sem repetição.
    pub async fn resources(&self) -> Result<Vec<String>> {
        let conn = self.conn().await?;
        let mut names: Vec<String> = conn.contexts.lock().unwrap().iter().map(|(_, n)| n.clone()).collect();
        names.sort();
        names.dedup();
        Ok(names)
    }

    /// Avalia JS no contexto da NUI da resource e devolve o valor (promises são aguardadas).
    pub async fn eval(&self, resource: &str, expression: &str) -> Result<Value> {
        let conn = self.conn().await?;
        let ctx = match conn.context(resource) {
            Some(ctx) => Some(ctx),
            None => wake(&conn, resource).await?,
        };
        let ctx = ctx.with_context(|| format!("a resource '{resource}' não tem NUI carregada"))?;
        let r = conn
            .call("Runtime.evaluate", json!({ "expression": expression, "contextId": ctx, "awaitPromise": true, "returnByValue": true }))
            .await?;
        if let Some(e) = r.get("exceptionDetails") {
            bail!("JS em '{resource}': {}", e["exception"]["description"].as_str().or(e["text"].as_str()).unwrap_or("erro"));
        }
        Ok(r["result"]["value"].clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn websocket_vai_para_o_endereco_consultado() {
        let path = "/devtools/page/ABC";
        for (host, addr) in [("127.0.0.1:13172", "[::1]:13172"), ("localhost:13172", "127.0.0.1:13172"), ("[::1]:13172", "[::1]:13172")] {
            assert_eq!(on_addr(&format!("ws://{host}{path}"), addr), format!("ws://{addr}{path}"));
        }
    }
}
