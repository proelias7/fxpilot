//! Lado servidor da bridge: instala a resource, fala RCON e chama as rotas HTTP dela.

use crate::config::Config;
use anyhow::{Result, bail};
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;
use tokio::sync::Mutex;
use tokio::time::timeout;

/// A resource vai embutida no binário e é copiada para o servidor na instalação.
const FILES: [(&str, &str); 5] = [
    ("fxmanifest.lua", include_str!("../bridge/agent_bridge/fxmanifest.lua")),
    ("shared.lua", include_str!("../bridge/agent_bridge/shared.lua")),
    ("server.lua", include_str!("../bridge/agent_bridge/server.lua")),
    ("client.lua", include_str!("../bridge/agent_bridge/client.lua")),
    ("ui.html", include_str!("../bridge/agent_bridge/ui.html")),
];

pub struct Bridge {
    cfg: Arc<Config>,
    http: reqwest::Client,
    token: String,
    rcon_password: String,
    last_install: Mutex<Option<Instant>>,
}

impl Bridge {
    pub fn new(cfg: Arc<Config>) -> Result<Self> {
        Ok(Self {
            http: reqwest::Client::builder().timeout(Duration::from_secs(30)).build()?,
            token: cfg.token()?,
            rcon_password: cfg.convar("rcon_password")?,
            last_install: Mutex::new(None),
            cfg,
        })
    }

    pub fn endpoint(&self) -> &str {
        &self.cfg.server.endpoint
    }

    /// Envia um comando ao console do servidor e devolve o que ele imprimiu.
    /// `first_wait` é quanto esperar pela primeira resposta (comandos como `set` não respondem).
    pub async fn rcon(&self, command: &str, first_wait: Duration) -> Result<String> {
        let sock = UdpSocket::bind("127.0.0.1:0").await?;
        sock.connect(&self.cfg.server.endpoint).await?;
        let mut packet = vec![0xff; 4];
        packet.extend_from_slice(format!("rcon {} {}\n", self.rcon_password, command).as_bytes());
        sock.send(&packet).await?;

        let mut out = String::new();
        let mut buf = vec![0u8; 65536];
        let mut wait = first_wait;
        while let Ok(Ok(n)) = timeout(wait, sock.recv(&mut buf)).await {
            let text = String::from_utf8_lossy(&buf[n.min(4)..n]);
            out.push_str(text.strip_prefix("print ").unwrap_or(&text));
            // A resposta sai inteira quando o comando termina; uma saída grande vem em pacotes seguidos.
            wait = Duration::from_millis(60);
        }
        Ok(out)
    }

    fn files_current(&self) -> bool {
        let dir = self.cfg.server.dir.join(&self.cfg.server.bridge_dir).join("agent_bridge");
        FILES.iter().all(|(name, content)| std::fs::read_to_string(dir.join(name)).is_ok_and(|c| c == *content))
    }

    /// Copia a resource (se mudou), define o token e dá `ensure`. Chamadas em sequência são ignoradas por 5 s.
    pub async fn install(&self) -> Result<String> {
        let mut last = self.last_install.lock().await;
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(5)) {
            return Ok("instalada há instantes".into());
        }
        let dir = self.cfg.server.dir.join(&self.cfg.server.bridge_dir).join("agent_bridge");
        std::fs::create_dir_all(&dir)?;
        for (name, content) in FILES {
            if !std::fs::read_to_string(dir.join(name)).is_ok_and(|c| c == content) {
                std::fs::write(dir.join(name), content)?;
            }
        }
        // Um servidor que acabou de subir ainda está carregando resources e não responde ao RCON:
        // insiste por até 90 s.
        let deadline = Instant::now() + Duration::from_secs(90);
        let mut out = String::new();
        while out.trim().is_empty() && Instant::now() < deadline {
            self.rcon(&format!("set agent_bridge_token {}", self.token), Duration::from_millis(300)).await?;
            self.rcon("refresh", Duration::from_millis(1500)).await?;
            out = self.rcon("ensure agent_bridge", Duration::from_secs(4)).await?;
        }
        *last = Some(Instant::now());
        if out.trim().is_empty() {
            bail!("o servidor em {} não respondeu ao RCON; ele está ligado?", self.cfg.server.endpoint);
        }
        Ok(out.trim().to_string())
    }

    /// Reinstala se os arquivos no servidor estiverem diferentes dos embutidos neste binário.
    pub async fn ensure_current(&self) -> Result<()> {
        if !self.files_current() {
            self.install().await?;
        }
        Ok(())
    }

    async fn post(&self, route: &str, body: &Value) -> Result<Value> {
        let res = self
            .http
            .post(format!("http://{}/agent_bridge/{route}", self.cfg.server.endpoint))
            .header("x-agent-token", &self.token)
            .json(body)
            .send()
            .await?;
        if !res.status().is_success() {
            bail!("a bridge respondeu {}", res.status());
        }
        Ok(res.json().await?)
    }

    /// Chama uma rota da bridge no servidor. Se falhar (servidor reiniciou, bridge parada), reinstala e tenta de novo.
    pub async fn server(&self, route: &str, body: &Value) -> Result<Value> {
        self.ensure_current().await?;
        match self.post(route, body).await {
            Ok(v) => Ok(v),
            Err(_) => {
                self.install().await?;
                self.post(route, body).await
            }
        }
    }
}
