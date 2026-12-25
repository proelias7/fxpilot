//! Operações sobre o game: ações no client (canal NUI), Lua no servidor, NUI pelo DevTools e logs.
//! Nada aqui usa teclado, mouse ou foco da janela.

use crate::bridge::Bridge;
use crate::cdp::{Cdp, Place};
use crate::config::Config;
use crate::logbuf::clean;
use crate::players::Player;
use crate::supervisor::port_open;
use anyhow::{Context, Result, anyhow, bail, ensure};
use rmcp::schemars::{self, JsonSchema};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::time::{sleep, timeout};

#[derive(Deserialize, Serialize, JsonSchema, Default, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    #[default]
    Client,
    Server,
}

#[derive(Deserialize, JsonSchema, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum LogSource {
    Server,
    Client,
    Nui,
    /// Só no emulador: o que ele finge. Natives sem efeito aqui, que devolvem zero.
    #[serde(alias = "emulator")]
    Simulator,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub struct Control {
    /// Id do controle do GTA. 30 = andar esquerda/direita, 31 = andar frente/trás (-1.0 = frente),
    /// 1/2 = câmera horizontal/vertical, 22 = pular, 21 = correr, 23 = entrar no veículo, 24 = atacar.
    pub id: u32,
    /// Valor de -1.0 a 1.0.
    pub value: f64,
}

/// Um passo de `game_run`. O campo `do` escolhe o tipo.
#[derive(Deserialize, JsonSchema)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum Step {
    /// Executa Lua (expressão ou bloco com `return`). Falha se o Lua der erro.
    Lua {
        code: String,
        #[serde(default)]
        side: Side,
    },
    /// Executa um comando como se digitado no F8/chat (ExecuteCommand). Serve para comandos de client, de server e keymappings (`+comando`).
    Command { command: String },
    /// Segura controles do jogo por `ms` milissegundos.
    Controls { controls: Vec<Control>, ms: u32 },
    /// Anda a pé até a coordenada (x, y, z) ou até um ponto relativo ao ped (dx = direita, dy = frente). Falha se não chegar.
    GoTo {
        x: Option<f64>,
        y: Option<f64>,
        z: Option<f64>,
        dx: Option<f64>,
        dy: Option<f64>,
        /// 1.0 = andar, 2.0 = correr (padrão), 3.0 = sprint.
        speed: Option<f64>,
        /// Padrão 15000.
        timeout_ms: Option<u32>,
    },
    /// Só no emulador: aperta uma tecla como o jogador (nome do FiveM: "E", "F6", "LMENU", "MOUSE_LEFT"), o que dispara controles
    /// e RegisterKeyMapping. Segura por `ms` (padrão 80). Com a NUI com o foco, a tecla vai para a página, como no teclado.
    Key { key: String, ms: Option<u32> },
    /// Gira a câmera do jogador até a mira passar pelo ponto (x, y, z) ou pela entidade (`entity`: handle no client), para
    /// raycast e alvo (ox_target). Devolve o erro que sobrou em graus e falha acima de 3. Padrão do timeout: 3000.
    LookAt { x: Option<f64>, y: Option<f64>, z: Option<f64>, entity: Option<i64>, timeout_ms: Option<u32> },
    /// Só no emulador: adianta o relógio em `seconds` (até 7200) com todos os Wait/SetTimeout rodando, e junto os.time e NOW()
    /// (salário, fome, cooldown, prisão). Vale para todos os players. Leva no máximo 60 s reais.
    Skip { seconds: f64 },
    /// Espera uma expressão Lua do client ficar verdadeira (conferida a cada frame). Falha no timeout (padrão 5000).
    WaitUntil { code: String, timeout_ms: Option<u32> },
    /// Pausa fixa. Prefira wait_until ou nui_wait.
    Sleep { ms: u64 },
    /// Clica num elemento da NUI da resource, achado por texto visível ou seletor CSS. Espera o elemento aparecer (padrão 2000 ms).
    NuiClick { resource: String, text: Option<String>, selector: Option<String>, timeout_ms: Option<u64> },
    /// Espera um elemento da NUI ficar visível, sem clicar (padrão 5000 ms).
    NuiWait { resource: String, text: Option<String>, selector: Option<String>, timeout_ms: Option<u64> },
    /// Acrescenta texto a um campo da NUI: o do seletor, ou o último clicado com nui_click.
    NuiType { text: String, resource: Option<String>, selector: Option<String> },
    /// Envia uma tecla à NUI que está com o foco do jogo (não edita campos de texto; para isso use nui_type): Escape, Enter, Tab, Backspace, Delete, Space, ArrowUp/Down/Left/Right ou um caractere.
    NuiKey { key: String },
    /// Avalia JS no contexto da NUI da resource.
    NuiEval { resource: String, code: String },
}

impl Step {
    pub fn name(&self) -> &'static str {
        match self {
            Step::Lua { .. } => "lua",
            Step::Command { .. } => "command",
            Step::Controls { .. } => "controls",
            Step::GoTo { .. } => "go_to",
            Step::Key { .. } => "key",
            Step::LookAt { .. } => "look_at",
            Step::Skip { .. } => "skip",
            Step::WaitUntil { .. } => "wait_until",
            Step::Sleep { .. } => "sleep",
            Step::NuiClick { .. } => "nui_click",
            Step::NuiWait { .. } => "nui_wait",
            Step::NuiType { .. } => "nui_type",
            Step::NuiKey { .. } => "nui_key",
            Step::NuiEval { .. } => "nui_eval",
        }
    }
}

/// Visível de verdade: tem área, está dentro da tela e nenhum ancestral está oculto ou transparente.
const SHOWN: &str = r#"const shown = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false; }
    return true;
  };
  const visibleText = () => { const out = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode()); ) { const t = n.textContent.trim().replace(/\s+/g, ' '); if (t && shown(n.parentElement)) out.push(t); } return out; };"#;

const LOCATE: &str = r#"
  let el = null;
  if (args.selector) el = [...document.querySelectorAll(args.selector)].find(shown);
  else {
    const want = args.text.trim().toLowerCase();
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode()); ) if (n.textContent.toLowerCase().includes(want) && shown(n.parentElement)) found.push(n.parentElement);
    for (const e of document.querySelectorAll('input, textarea')) if (shown(e) && ((e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || '')).toLowerCase().includes(want)) found.push(e);
    el = found.find((e) => e.textContent.trim().toLowerCase() === want) || found[0];
  }
  if (!el) return null;
  window.__fxpilotLast = el;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), tag: el.tagName.toLowerCase(), text: (el.innerText || el.placeholder || '').trim().slice(0, 80) };"#;

/// Quanto a página raiz encolhe a NUI da resource. Outros iframes não servem: as telas no mundo (CreateDui) não encolhem.
const FIT: &str = "const f = [...document.querySelectorAll('iframe')].find((f) => f.name === args.resource); return f?.offsetWidth ? f.getBoundingClientRect().width / f.offsetWidth : 1;";

const SNAPSHOT: &str = r#"
  const elements = [];
  for (const e of document.querySelectorAll('*')) {
    if (elements.length >= 80) break;
    const tag = e.tagName.toLowerCase();
    const native = ['button', 'a', 'input', 'select', 'textarea'].includes(tag) || ['button', 'tab', 'checkbox', 'menuitem', 'option', 'switch'].includes(e.getAttribute('role'));
    const pointer = getComputedStyle(e).cursor === 'pointer' && (!e.parentElement || getComputedStyle(e.parentElement).cursor !== 'pointer');
    if (!(native || pointer) || !shown(e)) continue;
    const r = e.getBoundingClientRect();
    const label = (e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    elements.push({ tag, label, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), ...(e.disabled ? { disabled: true } : {}), ...(tag === 'input' || tag === 'textarea' ? { value: e.value } : {}) });
  }
  return { text: visibleText().join('\n').slice(0, 4000), elements, size: { w: innerWidth, h: innerHeight } };"#;

// Com o game sem foco a página NUI não tem foco e ignora texto "digitado": o valor é escrito
// direto no campo, com os eventos que React e Vue escutam.
const TYPE: &str = r#"
  const el = args.selector ? [...document.querySelectorAll(args.selector)].find(shown) : (window.__fxpilotLast ?? document.activeElement);
  if (!el || !(el.isContentEditable || 'value' in el)) return { ok: false, error: 'nenhum campo de texto: clique no campo antes (nui_click) ou informe selector' };
  if (el.isContentEditable) el.textContent += args.text;
  else Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(el, el.value + args.text);
  el.dispatchEvent(new InputEvent('input', { bubbles: true, data: args.text, inputType: 'insertText' }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, value: el.isContentEditable ? el.textContent : el.value };"#;

/// A câmera anda ao girar (ela orbita o ped): o ângulo é corrigido em alguns frames.
const LOOK_AT: &str = r#"
if a.entity then
    local exists = DoesEntityExist(a.entity)
    if not exists or exists == 0 then error('no entity ' .. a.entity .. ' on this client', 0) end
end
local deadline, off = GetGameTimer() + a.timeout, 180.0
repeat
    local at = a.entity and GetEntityCoords(a.entity) or vector3(a.x, a.y, a.z)
    local from, rot = GetGameplayCamCoord(), GetGameplayCamRot(2)
    local dx, dy, dz = at.x - from.x, at.y - from.y, at.z - from.z
    local flat, far = math.sqrt(dx * dx + dy * dy), math.sqrt(dx * dx + dy * dy + dz * dz)
    local pitch, yaw = math.rad(rot.x), math.rad(rot.z)
    local dot = (-math.sin(yaw) * math.cos(pitch) * dx + math.cos(yaw) * math.cos(pitch) * dy + math.sin(pitch) * dz) / far
    off = math.deg(math.acos(math.max(-1.0, math.min(1.0, dot))))
    if off <= 0.5 then break end
    local turn = (math.deg(math.atan(-dx, dy)) - rot.z + 180.0) % 360.0 - 180.0
    SetGameplayCamRelativeHeading(GetGameplayCamRelativeHeading() + turn)
    SetGameplayCamRelativePitch(GetGameplayCamRelativePitch() + math.deg(math.atan(dz, flat)) - rot.x, 1.0)
    Wait(0)
    Wait(0)
until GetGameTimer() > deadline
local out = { ok = off <= 3.0, errorDeg = math.floor(off * 10 + 0.5) / 10 }
if not out.ok then out.error = 'the camera could not point there (too high, too low, too close, or a script camera is rendering)' end
return out
"#;

const VISIBLE_TEXT: &str = r#"
  if (!document.body) return null;
  const text = visibleText().join(' ');
  return text ? { chars: text.length, preview: text.slice(0, 80) } : null;"#;

// Conta as mutações do DOM da página (o observador fica instalado) e diz há quantos ms foi a última.
const WATCH: &str = r#"
  const w = window.__fxpilotWatch || (window.__fxpilotWatch = { n: 0, at: performance.now() });
  if (!w.obs && document.documentElement) {
    w.obs = new MutationObserver(() => { w.n++; w.at = performance.now(); });
    w.obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  return { n: w.n, idle: Math.round(performance.now() - w.at) };"#;

/// Quanto esperar a NUI reagir depois de uma ação, por padrão.
pub const SETTLE_MS: u64 = 1000;
/// Sem mutações por este tempo, a página terminou de reagir.
const QUIET: Duration = Duration::from_millis(120);
/// Intervalo das conferências feitas daqui (no lado da página os timers podem estar estrangulados).
const POLL: Duration = Duration::from_millis(20);

/// Monta uma função JS autoexecutável com os helpers de visibilidade e os argumentos dados.
fn js(body: &str, args: &Value) -> String {
    format!("((args) => {{ {SHOWN} {body} }})({args})")
}

/// Posições de leitura dos três logs, para devolver só o que apareceu depois.
pub struct Marks {
    server: Option<u64>,
    client: Option<u64>,
    nui: u64,
}

/// Um dos clients FiveM: o do player 1 ou o do player 2.
pub struct Game {
    cfg: Arc<Config>,
    player: Player,
    pub bridge: Arc<Bridge>,
    pub cdp: Cdp,
    /// Resource do último nui_click: é onde nui_type escreve quando não recebe resource.
    last_nui: std::sync::Mutex<Option<String>>,
}

/// Linha do log do client que só sai depois de o FiveM criar a NetLibrary.
const INIT_CORE_MARKER: &str = "RunInitFunctions: Running INIT_CORE";

/// Tempo no menu a partir do qual conecta mesmo sem o marcador (log ausente ou em outro formato).
const MENU_READY_FALLBACK: Duration = Duration::from_secs(60);

/// O menu abre antes da NetLibrary: um connectTo cedo demais derruba o FiveM (glue.dll+96E1C).
fn menu_ready(log: &[String], in_menu_for: Duration) -> bool {
    in_menu_for >= MENU_READY_FALLBACK || log.iter().any(|l| l.contains(INIT_CORE_MARKER))
}

fn is_error(line: &str) -> bool {
    let l = line.to_lowercase();
    ["error", "exception", "traceback", "failed"].iter().any(|k| l.contains(k))
}

/// Quanto do começo de um log do client basta para saber de qual instância ele é.
const LOG_HEAD: u64 = 8 * 1024;

/// De qual player é o log, pelo começo dele: o segundo FiveM mostra `-cl2` nos argumentos e `cl2_`
/// nos nomes de processo. None se ainda não há nada escrito.
fn log_player(head: &str) -> Option<Player> {
    if head.is_empty() {
        return None;
    }
    Some(if head.contains("-cl2") || head.contains("cl2_") { Player::Two } else { Player::One })
}

/// Log mais recente do player em `dir`. Os dois clients escrevem na mesma pasta.
fn newest_log(dir: &Path, player: Player) -> Result<PathBuf> {
    let mut logs: Vec<PathBuf> = std::fs::read_dir(dir)?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("CitizenFX_log_")))
        .collect();
    // O nome leva a data e a hora: do mais novo para o mais velho.
    logs.sort_unstable_by(|a, b| b.cmp(a));
    logs.into_iter()
        .find(|path| {
            let mut head = Vec::new();
            std::fs::File::open(path).and_then(|f| f.take(LOG_HEAD).read_to_end(&mut head)).is_ok()
                && log_player(&String::from_utf8_lossy(&head)) == Some(player)
        })
        .with_context(|| match player {
            Player::One => format!("nenhum log do client em {}", dir.display()),
            _ => {
                format!("nenhum log do player 2 (FiveM -cl2) em {}; abra-o com game_connect com player 2", dir.display())
            }
        })
}

/// Lê o log mais recente do client FiveM do player a partir do byte `since` (ou os últimos 128 KB).
fn client_log(player: Player, since: Option<u64>) -> Result<(Vec<String>, u64)> {
    let dir = PathBuf::from(std::env::var("LOCALAPPDATA")?).join("FiveM/FiveM.app/logs");
    let mut file = std::fs::File::open(newest_log(&dir, player)?)?;
    let len = file.metadata()?.len();
    let start = match since {
        Some(s) if s <= len => s,
        Some(_) => 0,
        None => len.saturating_sub(128 * 1024),
    };
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let lines = String::from_utf8_lossy(&bytes).lines().map(str::to_string).collect();
    Ok((lines, start + bytes.len() as u64))
}

impl Game {
    pub fn new(cfg: Arc<Config>, bridge: Arc<Bridge>, player: Player) -> Result<Self> {
        let devtools = cfg.devtools(player);
        let closed = if cfg.simulated {
            format!(
                "o player {} não está no emulador: chame game_connect, que sobe o emulador e entra em segundos. Para agir no FiveM de verdade, passe env \"game\"",
                player.number()
            )
        } else {
            format!("o FiveM não está aberto (o DevTools da NUI em {devtools} não responde)")
        };
        Ok(Self { cdp: Cdp::new(devtools, cfg.nui_root(player), closed), bridge, cfg, player, last_nui: Default::default() })
    }

    /// Se há uma página de NUIs para o DevTools. No emulador ela só abre quando alguém precisa: com `open`, abre já.
    async fn page(&self, open: bool) -> Result<bool> {
        if !self.cfg.simulated || self.cdp.connected().await {
            return Ok(true);
        }
        let page = self.bridge.sim("page", &json!({ "player": self.player.number(), "open": open })).await?;
        Ok(page["open"] == true)
    }

    /// O DevTools das NUIs, com a página delas aberta.
    async fn nui(&self) -> Result<&Cdp> {
        self.page(true).await?;
        Ok(&self.cdp)
    }

    /// Avalia JavaScript na NUI de uma resource.
    pub async fn nui_eval(&self, resource: &str, code: &str) -> Result<Value> {
        self.nui().await?.eval(resource, code).await
    }

    /// Executa uma ação da bridge no client, pelo NUI callback (não passa pelo servidor).
    pub async fn client(&self, action: &str, args: Value) -> Result<Value> {
        if self.cfg.simulated {
            // Direto ao emulador: sem isto, cada player precisaria de um navegador aberto só para receber as ações.
            let body = json!({ "player": self.player.number(), "action": action, "args": args });
            return self.bridge.sim("act", &body).await;
        }
        self.bridge.ensure_current().await?;
        if !self.cdp.has_context("agent_bridge").await? {
            self.bridge.install().await?;
            for _ in 0..80 {
                if self.cdp.has_context("agent_bridge").await? {
                    break;
                }
                sleep(Duration::from_millis(100)).await;
            }
        }
        self.peek(action, args).await
    }

    /// Como `client`, sem instalar nem atualizar a bridge: falha se o client não a tem carregada.
    pub async fn peek(&self, action: &str, args: Value) -> Result<Value> {
        let body = json!({ "action": action, "args": args }).to_string();
        let expr =
            format!("fetch('https://agent_bridge/run', {{ method: 'POST', body: {} }}).then(r => r.json())", serde_json::to_string(&body)?);
        timeout(Duration::from_secs(120), self.cdp.eval("agent_bridge", &expr))
            .await
            .map_err(|_| anyhow!("a ação '{action}' não respondeu em 120 s"))?
    }

    /// O id deste player no servidor; None se ele não está nele. Não instala nada nem espera um client fechado.
    pub async fn server_id(&self) -> Result<Option<i64>> {
        if !self.cdp.has_context("agent_bridge").await? {
            return Ok(None);
        }
        let answer = self.peek("eval", json!({ "code": "GetPlayerServerId(PlayerId())" })).await?;
        Ok(answer["result"].as_i64())
    }

    /// Comando no console do servidor (RCON local), com a saída sem códigos de cor.
    pub async fn server_command(&self, command: &str) -> Result<Value> {
        // O FXServer responde quando o comando termina; comandos sem saída não respondem e custam só esta espera.
        let out = self.bridge.rcon(command, Duration::from_millis(1500)).await?;
        if out.trim().is_empty() && !port_open(self.bridge.endpoint()).await {
            bail!("{}", self.bridge.stopped());
        }
        Ok(json!({ "output": clean(out.trim()) }))
    }

    pub async fn lua(&self, side: Side, code: &str) -> Result<Value> {
        match side {
            Side::Client => self.client("eval", json!({ "code": code })).await,
            Side::Server => self.bridge.server("eval", &json!({ "code": code })).await,
        }
    }

    /// Acha um elemento visível na NUI, esperando até `timeout_ms`. Devolve centro, tag e texto.
    async fn nui_locate(&self, resource: &str, text: &Option<String>, selector: &Option<String>, timeout_ms: u64) -> Result<Value> {
        if text.is_none() && selector.is_none() {
            bail!("informe text ou selector");
        }
        let expr = js(LOCATE, &json!({ "text": text, "selector": selector }));
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            let found = self.nui().await?.eval(resource, &expr).await?;
            if !found.is_null() {
                return Ok(found);
            }
            if Instant::now() >= deadline {
                bail!("elemento não encontrado na NUI '{resource}' ({})", text.as_deref().or(selector.as_deref()).unwrap_or(""));
            }
            sleep(POLL).await;
        }
    }

    /// Contador de mutações do DOM da NUI e ms desde a última. Instala o observador na primeira vez.
    async fn watch(&self, resource: &str) -> Result<(u64, u64)> {
        let v = self.nui().await?.eval(resource, &js(WATCH, &Value::Null)).await?;
        Ok((v["n"].as_u64().unwrap_or(0), v["idle"].as_u64().unwrap_or(0)))
    }

    /// Espera a NUI de `resource` reagir a uma ação (o DOM mudar e ficar quieto), até `settle_ms`,
    /// e devolve o snapshot novo. Sem mudança, diz isso: o agente não precisa pedir outro snapshot.
    async fn settle(&self, resource: &str, before: u64, settle_ms: u64) -> Value {
        let started = Instant::now();
        let deadline = started + Duration::from_millis(settle_ms);
        let mut changed;
        loop {
            match self.watch(resource).await {
                Ok((n, idle)) => {
                    changed = n != before;
                    if changed && idle >= QUIET.as_millis() as u64 {
                        break;
                    }
                }
                // A página recarregou ou a NUI saiu: também é reação.
                Err(_) => {
                    changed = true;
                    break;
                }
            }
            if Instant::now() >= deadline {
                break;
            }
            sleep(POLL).await;
        }
        let ms = started.elapsed().as_millis() as u64;
        if !changed {
            return json!({ "resource": resource, "changed": false, "ms": ms, "note": format!("nada mudou na NUI de '{resource}' em {settle_ms} ms") });
        }
        match self.nui_snapshot(resource).await {
            Ok(snapshot) => json!({ "resource": resource, "changed": true, "ms": ms, "snapshot": snapshot }),
            Err(e) => json!({ "resource": resource, "changed": true, "ms": ms, "error": format!("{e:#}") }),
        }
    }

    /// Resources com texto visível agora, e quantos caracteres.
    async fn visible(&self) -> Result<Vec<(String, Value)>> {
        if !self.page(false).await? {
            return Ok(Vec::new());
        }
        let names = self.cdp.resources().await?;
        let expr = js(VISIBLE_TEXT, &Value::Null);
        let results = futures_util::future::join_all(names.iter().map(|n| self.cdp.eval(n, &expr))).await;
        Ok(names.into_iter().zip(results).filter_map(|(n, r)| r.ok().filter(|v| !v.is_null()).map(|v| (n, v))).collect())
    }

    /// Depois de um comando: espera alguma interface abrir ou fechar (até `settle_ms`) e devolve o
    /// snapshot das que abriram. HUDs que só mudam de texto não contam.
    async fn settle_any(&self, before: &[String], settle_ms: u64) -> Value {
        let started = Instant::now();
        let deadline = started + Duration::from_millis(settle_ms);
        let (mut opened, mut closed) = (Vec::new(), Vec::new());
        loop {
            if let Ok(now) = self.visible().await {
                let names: Vec<String> = now.into_iter().map(|(n, _)| n).collect();
                opened = names.iter().filter(|n| !before.contains(n)).cloned().collect();
                closed = before.iter().filter(|n| !names.contains(n)).cloned().collect();
                if !opened.is_empty() || !closed.is_empty() {
                    break;
                }
            }
            if Instant::now() >= deadline {
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
        if opened.is_empty() && closed.is_empty() {
            let ms = started.elapsed().as_millis() as u64;
            return json!({ "changed": false, "ms": ms, "note": format!("nenhuma interface abriu ou fechou em {settle_ms} ms") });
        }
        // A interface acabou de aparecer: dá um instante para ela terminar de montar.
        sleep(QUIET).await;
        let mut snapshots = serde_json::Map::new();
        for name in opened.iter().take(2) {
            if let Ok(snap) = self.nui_snapshot(name).await {
                snapshots.insert(name.clone(), snap);
            }
        }
        json!({ "changed": true, "ms": started.elapsed().as_millis() as u64, "opened": opened, "closed": closed, "snapshots": snapshots })
    }

    async fn visible_names(&self) -> Vec<String> {
        self.visible().await.map(|v| v.into_iter().map(|(n, _)| n).collect()).unwrap_or_default()
    }

    /// Clica no elemento. Com `settle_ms` > 0, espera a NUI reagir e devolve a tela nova em `screen`.
    pub async fn nui_click(
        &self,
        resource: &str,
        text: &Option<String>,
        selector: &Option<String>,
        timeout_ms: u64,
        settle_ms: u64,
    ) -> Result<Value> {
        let el = self.nui_locate(resource, text, selector, timeout_ms).await?;
        let before = if settle_ms > 0 { self.watch(resource).await.ok().map(|(n, _)| n) } else { None };
        // O clique é na página raiz. A tela do simulador encaixada na janela do fxpilot mostra as NUIs menores.
        let fit = self
            .cdp
            .call("Runtime.evaluate", json!({ "expression": js(FIT, &json!({ "resource": resource })), "returnByValue": true }))
            .await?;
        let fit = fit["result"]["value"].as_f64().unwrap_or(1.0);
        let [x, y] = ["x", "y"].map(|side| el[side].as_f64().unwrap_or_default() * fit);
        self.cdp.call("Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y })).await?;
        self.cdp
            .call("Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1 }))
            .await?;
        self.cdp
            .call("Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1 }))
            .await?;
        *self.last_nui.lock().unwrap() = Some(resource.to_string());
        match before {
            Some(n) => Ok(json!({ "clicked": el, "screen": self.settle(resource, n, settle_ms).await })),
            None => Ok(json!({ "clicked": el })),
        }
    }

    /// Acrescenta texto a um campo da NUI: o do seletor, ou o último clicado.
    pub async fn nui_type(&self, resource: &Option<String>, selector: &Option<String>, text: &str) -> Result<Value> {
        let resource = resource
            .clone()
            .or_else(|| self.last_nui.lock().unwrap().clone())
            .context("informe resource ou clique no campo antes com nui_click")?;
        self.nui().await?.eval(&resource, &js(TYPE, &json!({ "selector": selector, "text": text }))).await
    }

    /// Tecla na NUI. Com `settle_ms` > 0 e uma NUI já clicada, espera ela reagir e devolve a tela nova em `screen`.
    pub async fn nui_key(&self, key: &str, settle_ms: u64) -> Result<Value> {
        let resource = self.last_nui.lock().unwrap().clone().filter(|_| settle_ms > 0);
        let before = match &resource {
            Some(r) => self.watch(r).await.ok().map(|(n, _)| n),
            None => None,
        };
        let mut result = self.key_event(key).await?;
        if let (Some(r), Some(n)) = (resource, before) {
            result["screen"] = self.settle(&r, n, settle_ms).await;
        }
        Ok(result)
    }

    async fn key_event(&self, key: &str) -> Result<Value> {
        // No emulador, a tecla que nenhuma interface espera chega ao jogo: um ESC a mais abriria o menu de pausa.
        if self.cfg.simulated && self.client("state", Value::Null).await?["nuiFocused"] == false {
            return Ok(
                json!({ "ok": true, "note": "nenhuma interface está com o foco: a tecla não foi enviada (para o jogo, use controls ou command no game_run)" }),
            );
        }
        let (code, vk, text): (&str, u32, Option<String>) = match key {
            "Escape" => ("Escape", 27, None),
            "Enter" => ("Enter", 13, Some("\r".into())),
            "Tab" => ("Tab", 9, None),
            "Backspace" => ("Backspace", 8, None),
            "Delete" => ("Delete", 46, None),
            "Space" => ("Space", 32, Some(" ".into())),
            "ArrowUp" => ("ArrowUp", 38, None),
            "ArrowDown" => ("ArrowDown", 40, None),
            "ArrowLeft" => ("ArrowLeft", 37, None),
            "ArrowRight" => ("ArrowRight", 39, None),
            k if k.chars().count() == 1 => ("", k.to_uppercase().chars().next().unwrap() as u32, Some(k.into())),
            other => bail!("tecla desconhecida: {other}"),
        };
        let key_name = if key == "Space" { " " } else { key };
        let base = json!({ "key": key_name, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk });
        let mut down = base.clone();
        down["type"] = json!(if text.is_some() { "keyDown" } else { "rawKeyDown" });
        if let Some(t) = text {
            down["text"] = json!(t);
        }
        let mut up = base;
        up["type"] = json!("keyUp");
        self.nui().await?.call("Input.dispatchKeyEvent", down).await?;
        self.cdp.call("Input.dispatchKeyEvent", up).await?;
        Ok(json!({ "ok": true }))
    }

    pub async fn nui_snapshot(&self, resource: &str) -> Result<Value> {
        self.nui().await?.eval(resource, &js(SNAPSHOT, &Value::Null)).await
    }

    /// Resources cuja NUI tem texto visível agora (inclui HUDs).
    pub async fn nui_list(&self) -> Result<Value> {
        let loaded = if self.page(false).await? { self.cdp.resources().await?.len() } else { 0 };
        let visible: Vec<Value> = self
            .visible()
            .await?
            .into_iter()
            .map(|(n, v)| json!({ "resource": n, "chars": v["chars"], "preview": v["preview"] }))
            .collect();
        Ok(json!({ "visible": visible, "loaded": loaded }))
    }

    /// JPEG em base64 do cenário do jogo, via screenshot-basic (a NUI não entra na captura), e o que o emulador diz dela.
    pub async fn screenshot_game(&self) -> Result<(String, String)> {
        if self.cfg.simulated {
            return self.shoot(false).await;
        }
        let r = self.client("screenshot", json!({})).await?;
        let data = r["data"].as_str().with_context(|| format!("screenshot falhou: {r}"))?;
        Ok((data.split_once(',').map(|(_, b64)| b64).unwrap_or(data).to_string(), String::new()))
    }

    /// JPEG em base64 da tela emulada, com ou sem as NUIs, e a legenda dela.
    async fn shoot(&self, interfaces: bool) -> Result<(String, String)> {
        let r = self.bridge.sim("shoot", &json!({ "player": self.player.number(), "interfaces": interfaces })).await?;
        Ok((r["data"].as_str().context("o emulador não devolveu imagem")?.to_string(), r["note"].as_str().unwrap_or_default().to_string()))
    }

    /// JPEG em base64 só da camada NUI (fundo preto onde seria o jogo; no emulador, o cenário dele).
    pub async fn screenshot_nui(&self) -> Result<(String, String)> {
        if self.cfg.simulated {
            return self.shoot(true).await;
        }
        let r = self.cdp.call("Page.captureScreenshot", json!({ "format": "jpeg", "quality": 70 })).await?;
        Ok((r["data"].as_str().context("o DevTools não devolveu imagem")?.to_string(), String::new()))
    }

    /// Guarda os identificadores do player que está no servidor de verdade; ver `Config::identity_file`.
    pub async fn remember_identity(&self) -> Result<()> {
        let id = self.client("state", Value::Null).await?["serverId"].as_u64().context("o player ainda não tem id no servidor")?;
        let read = self.lua(Side::Server, &format!("GetPlayerIdentifiers({id})")).await?;
        let identifiers: Vec<String> =
            serde_json::from_value(read["result"].clone()).with_context(|| format!("sem identificadores: {read}"))?;
        if !identifiers.is_empty() {
            let file = self.cfg.identity_file();
            std::fs::create_dir_all(file.parent().unwrap())?;
            std::fs::write(file, serde_json::to_string(&identifiers)?)?;
        }
        Ok(())
    }

    /// Leva o client para dentro do servidor configurado e espera a bridge responder. `new_account`: só no simulador.
    pub async fn connect(&self, new_account: bool) -> Result<Value> {
        if self.cfg.simulated {
            let joined = self.bridge.sim("connect", &json!({ "player": self.player.number(), "new_account": new_account })).await?;
            let state = self.client("state", Value::Null).await?;
            let how = if joined["already"] == true { "já estava no servidor emulado" } else { "entrou no servidor emulado" };
            return Ok(json!({ "ok": true, "how": how, "state": state }));
        }
        let endpoint = self.bridge.endpoint();
        // Garante a bridge rodando no servidor antes de o client carregar as resources.
        self.bridge.server("eval", &json!({ "code": "true" })).await?;
        // A interface vem antes do FiveM, para o game já abrir encaixado nela.
        let interface = crate::ui::open_with_game(&self.cfg).await;
        let mut light_profile: Option<String> = None;
        let how = match self.cdp.place().await {
            Place::InServer => "já estava no servidor",
            Place::Menu(_) => "conectou pelo menu do FiveM",
            // O player 2 ainda carregando: abrir de novo criaria outra instância.
            Place::Closed if self.player == Player::Two && port_open(&self.cfg.devtools(self.player)).await => "o FiveM já estava abrindo",
            Place::Closed => {
                light_profile = Some(crate::launch::open_client(&self.cfg, self.player).await?);
                "abriu o FiveM"
            }
        };
        let deadline = Instant::now() + Duration::from_secs(420);
        let mut asked: Option<Instant> = None;
        let mut menu_since: Option<Instant> = None;
        loop {
            match self.cdp.place().await {
                // FiveM fechado: se reiniciar, espera a inicialização de novo.
                Place::Closed => menu_since = None,
                // No menu: com o FiveM inicializado, pede a conexão, e de novo se em 45 s ele continuar no menu.
                Place::Menu(ws) => {
                    let since = *menu_since.get_or_insert_with(Instant::now);
                    if asked.is_none_or(|t| t.elapsed() > Duration::from_secs(45))
                        && menu_ready(&client_log(self.player, Some(0)).map(|(lines, _)| lines).unwrap_or_default(), since.elapsed())
                    {
                        Cdp::eval_once(&ws, &format!("window.invokeNative('connectTo', {})", json!(endpoint))).await?;
                        asked = Some(Instant::now());
                    }
                }
                Place::InServer if self.cdp.has_context("agent_bridge").await.unwrap_or(false) => {
                    if let Ok(state) = self.client("state", Value::Null).await {
                        if let Err(e) = self.remember_identity().await {
                            eprintln!("fxpilot: o emulador vai usar um player novo: {e:#}");
                        }
                        let mut result = json!({ "ok": true, "how": how, "state": state, "interface": interface });
                        if let Some(l) = light_profile {
                            result["light_profile"] = l.into();
                        }
                        return Ok(result);
                    }
                }
                _ => {}
            }
            if Instant::now() >= deadline {
                bail!("o client não entrou no servidor em 420 s ({how})");
            }
            sleep(Duration::from_secs(2)).await;
        }
    }

    async fn client_log(&self, since: Option<u64>) -> Result<(Vec<String>, u64)> {
        if !self.cfg.simulated {
            return client_log(self.player, since);
        }
        let r = self.bridge.sim("logs", &json!({ "player": self.player.number(), "since": since.unwrap_or(0) })).await?;
        let lines = r["lines"].as_array().into_iter().flatten().filter_map(|l| l.as_str().map(str::to_string)).collect();
        Ok((lines, r["cursor"].as_u64().unwrap_or(0)))
    }

    async fn log_lines(&self, source: LogSource, since: Option<u64>) -> Result<(Vec<String>, u64)> {
        match source {
            LogSource::Server => {
                let r = self.bridge.server("logs", &json!({ "since": since.unwrap_or(0) })).await?;
                let lines = r["lines"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|l| format!("[{}] {}", l["channel"].as_str().unwrap_or(""), clean(l["message"].as_str().unwrap_or(""))))
                    .collect();
                Ok((lines, r["cursor"].as_u64().unwrap_or(0)))
            }
            LogSource::Client => {
                let (lines, cursor) = self.client_log(since).await?;
                Ok((lines.iter().map(|l| clean(l)).collect(), cursor))
            }
            LogSource::Simulator => {
                if !self.cfg.simulated {
                    bail!("a fonte simulator só existe com env \"sim\"");
                }
                let r = self.bridge.sim("logs", &json!({ "source": "notes", "since": since.unwrap_or(0) })).await?;
                let lines = r["lines"].as_array().into_iter().flatten().filter_map(|l| l.as_str().map(str::to_string)).collect();
                Ok((lines, r["cursor"].as_u64().unwrap_or(0)))
            }
            LogSource::Nui => {
                // Garante a conexão: é ela que alimenta o buffer.
                if self.page(false).await? {
                    self.cdp.resources().await?;
                }
                Ok(self.cdp.console.lock().unwrap().since(since.unwrap_or(0)))
            }
        }
    }

    pub async fn logs(&self, source: LogSource, since: Option<u64>, contains: Option<&str>, limit: usize) -> Result<Value> {
        let (mut lines, cursor) = self.log_lines(source, since).await?;
        if let Some(needle) = contains.map(str::to_lowercase) {
            lines.retain(|l| l.to_lowercase().contains(&needle));
        }
        let skip = lines.len().saturating_sub(limit);
        Ok(json!({ "lines": &lines[skip..], "cursor": cursor, "omitted": skip }))
    }

    /// O console emulado como a janela o mostra: com a hora, as cores e o prefixo do FXServer.
    pub async fn colored_logs(&self, source: &str, since: u64, contains: Option<&str>, limit: usize) -> Result<Value> {
        let body = json!({ "player": self.player.number(), "source": source, "since": since, "colored": true });
        let r = self.bridge.sim("logs", &body).await?;
        let mut lines: Vec<&str> = r["lines"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        if let Some(needle) = contains.map(str::to_lowercase) {
            lines.retain(|l| clean(l).to_lowercase().contains(&needle));
        }
        let skip = lines.len().saturating_sub(limit);
        Ok(json!({ "lines": &lines[skip..], "cursor": r["cursor"], "omitted": skip }))
    }

    /// Cursores atuais dos logs; o do servidor só com `server`.
    pub async fn marks(&self, server: bool) -> Marks {
        // Conecta antes de ler o cursor: ao conectar, o DevTools reenvia mensagens antigas do console.
        // O servidor (HTTP) corre em paralelo com o DevTools e o arquivo do client.
        let server = async {
            // "since" enorme: a rota devolve só o cursor atual.
            if !server {
                return None;
            }
            self.bridge.server("logs", &json!({ "since": 1_000_000_000_000_000u64 })).await.ok().and_then(|r| r["cursor"].as_u64())
        };
        let local = async {
            if self.page(false).await.unwrap_or(false) {
                let _ = self.cdp.resources().await;
            }
            (self.client_log(None).await.ok().map(|(_, cursor)| cursor), self.cdp.console.lock().unwrap().seq)
        };
        let (server, (client, nui)) = tokio::join!(server, local);
        Marks { server, client, nui }
    }

    /// Linhas com cara de erro que apareceram nos logs depois de `marks`.
    pub async fn errors_since(&self, marks: &Marks) -> serde_json::Map<String, Value> {
        let sources = [
            ("server", LogSource::Server, marks.server),
            (self.player.client_name(), LogSource::Client, marks.client),
            (self.player.nui_name(), LogSource::Nui, Some(marks.nui)),
        ];
        let reads = futures_util::future::join_all(sources.iter().map(|&(name, source, since)| async move {
            let since = since?;
            let (lines, _) = self.log_lines(source, Some(since)).await.ok()?;
            let errors: Vec<String> = lines.into_iter().filter(|l| is_error(l)).take(20).map(|l| l.chars().take(300).collect()).collect();
            (!errors.is_empty()).then(|| (name.to_string(), json!(errors)))
        }))
        .await;
        reads.into_iter().flatten().collect()
    }

    /// Estado do player, ou o erro no lugar dele.
    pub async fn state(&self) -> Value {
        self.client("state", json!({})).await.unwrap_or_else(|e| json!({ "error": format!("{e:#}") }))
    }

    /// A tecla no emulador; com a NUI com o foco, quem a recebe é a página.
    async fn key(&self, key: &str, ms: Option<u32>, settle_ms: u64) -> Result<Value> {
        ensure!(self.cfg.simulated, "key só existe no emulador (env \"sim\"); no game use command (o do RegisterKeyMapping) ou controls");
        let before = if settle_ms > 0 { Some(self.visible_names().await) } else { None };
        let mut result = self.bridge.sim("key", &json!({ "player": self.player.number(), "key": key, "ms": ms })).await?;
        if let Some(page) = result["nui"].as_str() {
            return self.nui_key(page, settle_ms).await;
        }
        if let Some(before) = before
            && result["ok"] == true
        {
            result["screen"] = self.settle_any(&before, settle_ms).await;
        }
        Ok(result)
    }

    /// Executa um passo. `settle_ms` > 0 (só no último passo do game_run) faz cliques, teclas e
    /// comandos esperarem a NUI reagir e devolverem a tela nova em `screen`.
    pub async fn step(&self, step: &Step, settle_ms: u64) -> Result<Value> {
        match step {
            Step::Lua { code, side } => self.lua(*side, code).await,
            Step::Command { command } => {
                let before = if settle_ms > 0 { Some(self.visible_names().await) } else { None };
                let mut result = self.client("command", json!({ "command": command })).await?;
                if let Some(before) = before
                    && result.is_object()
                {
                    result["screen"] = self.settle_any(&before, settle_ms).await;
                }
                Ok(result)
            }
            Step::Controls { controls, ms } => self.client("controls", json!({ "controls": controls, "ms": ms })).await,
            Step::GoTo { x, y, z, dx, dy, speed, timeout_ms } => {
                self.client("go_to", json!({ "x": x, "y": y, "z": z, "dx": dx, "dy": dy, "speed": speed, "timeoutMs": timeout_ms })).await
            }
            Step::Key { key, ms } => self.key(key, *ms, settle_ms).await,
            Step::LookAt { x, y, z, entity, timeout_ms } => {
                let target = match (entity, x, y, z) {
                    (Some(entity), None, None, None) => format!("entity = {entity}"),
                    (None, Some(x), Some(y), Some(z)) => format!("x = {x:?}, y = {y:?}, z = {z:?}"),
                    _ => bail!("look_at: informe x, y e z, ou só entity (handle no client)"),
                };
                let timeout = timeout_ms.unwrap_or(3000).min(20_000);
                let mut answer = self.lua(Side::Client, &format!("local a = {{ {target}, timeout = {timeout} }}\n{LOOK_AT}")).await?;
                Ok(if answer["ok"] == false { answer } else { answer["result"].take() })
            }
            Step::Skip { seconds } => {
                ensure!(self.cfg.simulated, "skip só existe no emulador (env \"sim\"); no game, espere com sleep ou mude o dado no banco");
                self.bridge.sim("skip", &json!({ "seconds": seconds })).await
            }
            Step::WaitUntil { code, timeout_ms } => self.client("wait_until", json!({ "code": code, "timeoutMs": timeout_ms })).await,
            Step::Sleep { ms } => {
                sleep(Duration::from_millis(*ms)).await;
                Ok(json!({ "ok": true }))
            }
            Step::NuiClick { resource, text, selector, timeout_ms } => {
                self.nui_click(resource, text, selector, timeout_ms.unwrap_or(2000), settle_ms).await
            }
            Step::NuiWait { resource, text, selector, timeout_ms } => {
                self.nui_locate(resource, text, selector, timeout_ms.unwrap_or(5000)).await
            }
            Step::NuiType { text, resource, selector } => self.nui_type(resource, selector, text).await,
            Step::NuiKey { key } => self.nui_key(key, settle_ms).await,
            Step::NuiEval { resource, code } => Ok(json!({ "value": self.nui_eval(resource, code).await? })),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconhece_linhas_de_erro() {
        assert!(is_error("[script:skins] SCRIPT ERROR: @skins/server/index.lua:887"));
        assert!(is_error("stack traceback:"));
        assert!(!is_error("[resources] Started resource hud"));
    }

    #[test]
    fn so_conecta_pelo_menu_com_o_fivem_inicializado() {
        let mut log = vec!["[     57719] [b3258_GTAProce]             MainThrd/ pre-gameload component adhesive".to_string()];
        assert!(!menu_ready(&log, Duration::from_secs(5)));
        assert!(menu_ready(&log, MENU_READY_FALLBACK));
        log.push(format!("[     60000] [b3258_GTAProce]             MainThrd/ {INIT_CORE_MARKER}"));
        assert!(menu_ready(&log, Duration::from_secs(5)));
    }

    #[test]
    fn passos_do_game_run_sao_lidos_do_json() {
        let steps: Vec<Step> = serde_json::from_value(json!([
            { "do": "command", "command": "painel" },
            { "do": "nui_click", "resource": "painel", "text": "Entrar" },
            { "do": "controls", "controls": [{ "id": 31, "value": -1 }], "ms": 500 },
            { "do": "lua", "code": "true", "side": "server" },
            { "do": "go_to", "dy": 4 },
        ]))
        .unwrap();
        assert_eq!(steps.iter().map(Step::name).collect::<Vec<_>>(), ["command", "nui_click", "controls", "lua", "go_to"]);
        assert!(serde_json::from_value::<Vec<Step>>(json!([{ "do": "nao_existe" }])).is_err());
    }

    #[test]
    fn separa_os_logs_dos_dois_clients() {
        let one = r#"[         0] [FiveM] hello from "C:\FiveM\FiveM.exe" """#;
        let two = r#"[         0] [FiveM] hello from "C:\FiveM\FiveM.exe" "-cl2 +connect 127.0.0.1:30120""#;
        assert_eq!(log_player(one), Some(Player::One));
        assert_eq!(log_player(two), Some(Player::Two));
        assert_eq!(log_player("[ 100] [cl2_b3258_GTAP] MainThrd/ x"), Some(Player::Two));
        assert_eq!(log_player(""), None);

        let dir = std::env::temp_dir().join(format!("fxpilot-logs-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        write("CitizenFX_log_2026-12-22T100000.log", one);
        let error = newest_log(&dir, Player::Two).unwrap_err().to_string();
        assert!(error.contains("player 2"), "{error}");
        write("CitizenFX_log_2026-12-22T110000.log", two);
        // Recém-criado e vazio: ainda não é de ninguém.
        write("CitizenFX_log_2026-12-22T120000.log", "");
        // Só o começo do arquivo conta.
        write("CitizenFX_log_2026-12-22T090000.log", &format!("{}-cl2", " ".repeat(LOG_HEAD as usize)));
        let name = |player| newest_log(&dir, player).unwrap().file_name().unwrap().to_string_lossy().to_string();
        assert_eq!(name(Player::One), "CitizenFX_log_2026-12-22T100000.log");
        assert_eq!(name(Player::Two), "CitizenFX_log_2026-12-22T110000.log");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn js_embute_os_argumentos_como_json() {
        let expr = js(LOCATE, &json!({ "text": "aspas \" e </script>", "selector": null }));
        assert!(expr.starts_with("((args) => {"));
        assert!(expr.ends_with(r#"})({"selector":null,"text":"aspas \" e </script>"})"#));
    }
}
