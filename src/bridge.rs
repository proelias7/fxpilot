//! Lado servidor da bridge: instala a resource, fala RCON e chama as rotas HTTP dela.

use crate::config::Config;
use anyhow::{Result, anyhow, bail};
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;
use tokio::sync::Mutex;
use tokio::time::timeout;

/// A resource vai embutida no binário e é copiada para o servidor na instalação.
pub const FILES: [(&str, &str); 5] = [
    ("fxmanifest.lua", include_str!("../bridge/agent_bridge/fxmanifest.lua")),
    ("shared.lua", include_str!("../bridge/agent_bridge/shared.lua")),
    ("server.lua", include_str!("../bridge/agent_bridge/server.lua")),
    ("client.lua", include_str!("../bridge/agent_bridge/client.lua")),
    ("ui.html", include_str!("../bridge/agent_bridge/ui.html")),
];

/// Prazo de um pedido comum à bridge.
const TIMEOUT: Duration = Duration::from_secs(30);

pub struct Bridge {
    cfg: Arc<Config>,
    http: reqwest::Client,
    token: String,
    last_install: Mutex<Option<Instant>>,
}

impl Bridge {
    pub fn new(cfg: Arc<Config>) -> Result<Self> {
        Ok(Self { http: reqwest::Client::builder().timeout(TIMEOUT).build()?, token: cfg.token()?, last_install: Mutex::new(None), cfg })
    }

    pub fn endpoint(&self) -> &str {
        &self.cfg.server.endpoint
    }

    /// Envia um comando ao console do servidor e devolve o que ele imprimiu.
    /// `first_wait` é quanto esperar pela primeira resposta (comandos como `set` não respondem).
    pub async fn rcon(&self, command: &str, first_wait: Duration) -> Result<String> {
        // O simulador usa o token no lugar da senha: o cfg do servidor pode nem ter RCON, e isso só importa a quem o usa.
        let password = if self.cfg.simulated { self.token.clone() } else { self.cfg.convar("rcon_password")? };
        let sock = UdpSocket::bind("127.0.0.1:0").await?;
        sock.connect(&self.cfg.server.endpoint).await?;
        let mut packet = vec![0xff; 4];
        packet.extend_from_slice(format!("rcon {} {}\n", password, command).as_bytes());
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

    /// O erro de quem chama o servidor, ou o simulador, com ele parado.
    pub fn stopped(&self) -> String {
        let at = &self.cfg.server.endpoint;
        if self.cfg.simulated {
            return format!(
                "o emulador em {at} não está no ar: chame game_connect, que o sobe e entra nele em segundos (ou env_control com sim, start, para subir só ele). Para agir no FiveM e no servidor de verdade, passe env \"game\""
            );
        }
        format!("o servidor em {at} não está no ar: suba-o com env_control (server, start)")
    }

    fn files_current(&self) -> bool {
        if self.cfg.simulated {
            return true;
        }
        let dir = self.cfg.server.dir.join(&self.cfg.server.bridge_dir).join("agent_bridge");
        FILES.iter().all(|(name, content)| std::fs::read_to_string(dir.join(name)).is_ok_and(|c| c == *content))
    }

    /// Copia a resource (se mudou), define o token e dá `ensure`. Chamadas em sequência são ignoradas por 5 s.
    pub async fn install(&self) -> Result<String> {
        // No simulador a bridge já sobe com ele: se não responde, ele é que não está no ar.
        if self.cfg.simulated {
            bail!("{}", self.stopped());
        }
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

    /// Só o pedido à resource, sem instalar nem reinstalar nada.
    pub async fn post(&self, route: &str, body: &Value, timeout: Duration) -> Result<Value> {
        self.send(&format!("agent_bridge/{route}"), body, timeout).await
    }

    /// Pedido ao próprio simulador (conectar player, banco, log do client), fora de qualquer resource.
    pub async fn sim(&self, route: &str, body: &Value) -> Result<Value> {
        // Entrar carrega todas as resources no client: num servidor grande passa do prazo comum.
        // Adiantar o relógio tem o prazo dele, de 60 s.
        // Uma foto espera os modelos e as texturas: são até 4, de até 8 s cada.
        let timeout = match route {
            "connect" | "film" => Duration::from_secs(90),
            "skip" => Duration::from_secs(75),
            // Uma ação pode andar até longe ou esperar uma condição.
            "act" => Duration::from_secs(120),
            _ => TIMEOUT,
        };
        self.send(&format!("sim/{route}"), body, timeout).await.map_err(|e| self.refused(route, e))
    }

    /// Por que o emulador não atendeu: ele está parado, ou respondeu com um erro.
    fn refused(&self, route: &str, e: anyhow::Error) -> anyhow::Error {
        match e.downcast_ref::<reqwest::Error>() {
            Some(cause) if cause.is_connect() => anyhow!("{}", self.stopped()),
            _ => e.context(format!("emulador ({route})")),
        }
    }

    async fn send(&self, path: &str, body: &Value, timeout: Duration) -> Result<Value> {
        let res = self
            .http
            .post(format!("http://{}/{path}", self.cfg.server.endpoint))
            .timeout(timeout)
            .header("x-agent-token", &self.token)
            .json(body)
            .send()
            .await?;
        if !res.status().is_success() {
            let status = res.status();
            let error = res.json::<Value>().await.ok().and_then(|v| v["error"].as_str().map(str::to_string));
            bail!("{}", error.unwrap_or_else(|| format!("a bridge respondeu {status}")));
        }
        Ok(res.json().await?)
    }

    /// Chama uma rota da bridge no servidor. Se falhar (servidor reiniciou, bridge parada), reinstala e tenta de novo.
    pub async fn server(&self, route: &str, body: &Value) -> Result<Value> {
        self.ensure_current().await?;
        match self.post(route, body, TIMEOUT).await {
            Ok(v) => Ok(v),
            // No emulador não há o que reinstalar.
            Err(e) if self.cfg.simulated => Err(self.refused(route, e)),
            Err(_) => {
                self.install().await?;
                self.post(route, body, TIMEOUT).await
            }
        }
    }
}
