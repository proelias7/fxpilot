//! Servidor MCP (stdio) que expõe o controle do game.

use crate::actions::{Actions, Saved};
use crate::asks;
use crate::config::Config;
use crate::daemon::DaemonClient;
use crate::db::Db;
use crate::drawing::{Content, Drawing, Drawings};
use crate::game::{Game, LogSource, SETTLE_MS, Side};
use crate::players::{Player, Players, RunStep};
use crate::sim::Env;
use anyhow::Result;
use base64::Engine;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::tool::ToolCallContext;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock};
use rmcp::schemars::{self, JsonSchema};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt, tool, tool_handler, tool_router};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Deserialize, JsonSchema)]
struct PlayerArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
}

#[derive(Deserialize, JsonSchema)]
struct ShotArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Só no "sim": foto por uma câmera livre, sem HUD nem interfaces. Sem isto, a tela do jogo.
    camera: Option<CameraArgs>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
struct CameraArgs {
    /// "player" (padrão), "vehicle" (o do player), o handle de uma entidade (world_look) ou [x, y, z].
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<Value>,
    /// "front", "back", "left", "right", "top" ou "three_quarter" (padrão), relativos ao alvo, ou uma lista de até 4.
    #[serde(skip_serializing_if = "Option::is_none")]
    angle: Option<Value>,
    /// Metros até o meio do alvo; sem isto, o alvo é enquadrado.
    #[serde(skip_serializing_if = "Option::is_none")]
    distance: Option<f64>,
    /// Posição exata da câmera, [x, y, z]: com `look` ou `target`, sem angle nem distance.
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<[f64; 3]>,
    /// Para onde olhar, [x, y, z]; sem `at`, vira o alvo dos `angle`.
    #[serde(skip_serializing_if = "Option::is_none")]
    look: Option<[f64; 3]>,
    /// Campo de visão vertical em graus. Padrão 50.
    #[serde(skip_serializing_if = "Option::is_none")]
    fov: Option<f64>,
}

#[derive(Deserialize, JsonSchema)]
struct LookArgs {
    /// Qual player: 1 (padrão) a 4.
    #[serde(default)]
    player: Player,
    /// Metros em volta dele. Padrão 50, máximo 500. Não vale para os blips.
    radius: Option<f64>,
    /// Só estes: "player", "ped", "vehicle", "object", "blip", "marker", "text".
    types: Option<Vec<String>>,
    /// Só as entidades e blips criados por esta resource.
    resource: Option<String>,
    /// Quantos de cada lista, dos mais perto. Padrão 40, máximo 200.
    limit: Option<u32>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
struct InfoArgs {
    /// A resource a detalhar. Sem isto, o resumo do servidor.
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    /// No resumo, só as resources com este texto no nome.
    #[serde(skip_serializing_if = "Option::is_none")]
    contains: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct ConnectArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Só no "sim", do player 2 em diante: apaga a conta e os personagens que ele tinha no emulador e entra como uma conta
    /// nova, sem personagem, para testar a criação do zero.
    #[serde(default)]
    new_account: bool,
}

#[derive(Deserialize, JsonSchema)]
struct LuaArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4; no "game", 1 ou 2. Ignorado com side = "server".
    #[serde(default)]
    player: Player,
    /// Expressão Lua ("GetEntityCoords(PlayerPedId())") ou bloco com `return`. Pode usar Wait().
    code: String,
    /// "client" (padrão) ou "server".
    #[serde(default)]
    side: Side,
}

#[derive(Deserialize, JsonSchema)]
struct RunArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Passos executados em ordem; para no primeiro que falhar. Cada um aceita o próprio `player`.
    steps: Vec<RunStep>,
    /// Se o último passo for nui_click, nui_key ou command: quanto esperar (ms) a NUI reagir. A tela nova volta em
    /// `screen` no resultado do passo (snapshot, ou interfaces que abriram/fecharam, ou "nada mudou"). Padrão 1000; 0 desliga.
    settle_ms: Option<u64>,
    /// Só no emulador: devolve em `trace` o que os passos causaram (eventos, NUI, queries, comandos, state bags), na ordem.
    #[serde(default)]
    trace: bool,
}

#[derive(Deserialize, Serialize, JsonSchema, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum TraceAction {
    Start,
    Read,
    Stop,
}

#[derive(Deserialize, Serialize, JsonSchema, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum TraceKind {
    Event,
    NuiMessage,
    NuiCallback,
    Query,
    Command,
    Statebag,
}

#[derive(Deserialize, JsonSchema)]
struct TraceArgs {
    action: TraceAction,
    /// Só o que esta resource manda ou trata; com ela, vêm também o início e a parada dela.
    resource: Option<String>,
    /// Só linhas com este texto no nome, nos argumentos, na resposta ou no erro.
    contains: Option<String>,
    kinds: Option<Vec<TraceKind>>,
    /// Só o que envolve este player (o que é só do servidor continua).
    #[schemars(with = "Option<Player>")]
    player: Option<Player>,
    /// Padrão 100.
    limit: Option<u32>,
    /// O `cursor` da leitura anterior: só o que veio depois.
    since: Option<u64>,
}

#[derive(Deserialize, JsonSchema)]
struct ResourceArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Nome da resource dona da NUI (ex.: "painel").
    resource: String,
}

#[derive(Deserialize, JsonSchema)]
struct ClickArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Nome da resource dona da NUI.
    resource: String,
    /// Texto visível do elemento (ou placeholder de um campo). Use este ou `selector`.
    text: Option<String>,
    /// Seletor CSS.
    selector: Option<String>,
    /// Quanto esperar o elemento aparecer. Padrão 2000.
    timeout_ms: Option<u64>,
    /// Depois da ação, quanto esperar (ms) a NUI reagir; a tela nova volta em `screen` (ou "nada mudou"). Padrão 1000; 0 desliga.
    settle_ms: Option<u64>,
}

#[derive(Deserialize, JsonSchema)]
struct TypeArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Texto a acrescentar ao campo.
    text: String,
    /// Resource dona da NUI. Sem ela, usa a do último nui_click.
    resource: Option<String>,
    /// Seletor CSS do campo. Sem ele, usa o último elemento clicado com nui_click.
    selector: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct KeyArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Escape, Enter, Tab, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight ou um caractere.
    key: String,
    /// Depois da ação, quanto esperar (ms) a NUI reagir; a tela nova volta em `screen` (ou "nada mudou"). Padrão 1000; 0 desliga.
    settle_ms: Option<u64>,
}

#[derive(Deserialize, JsonSchema)]
struct NuiEvalArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Nome da resource dona da NUI.
    resource: String,
    /// Expressão JS; promises são aguardadas. O valor precisa ser serializável em JSON.
    code: String,
}

#[derive(Deserialize, JsonSchema)]
struct CommandArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Comando do console do servidor, ex.: "ensure painel", "restart hud", "refresh".
    command: String,
}

#[derive(Deserialize, JsonSchema)]
struct LogsArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// "server" (console do FXServer), "client" (log do FiveM) ou "nui" (console JS das NUIs). client e nui seguem `player`.
    source: LogSource,
    /// Cursor devolvido por uma chamada anterior: traz só o que veio depois. Sem ele, traz o final do log.
    since: Option<u64>,
    /// Filtra linhas que contêm este texto (sem diferenciar maiúsculas).
    contains: Option<String>,
    /// Máximo de linhas (as mais recentes). Padrão 50.
    limit: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
struct ControlArgs {
    /// "db", "server", "client" (player 1), "client2" (player 2), "all" ou "sim" (o emulador; fora do "all").
    target: String,
    /// "start", "stop" ou "restart".
    action: String,
}

#[derive(Deserialize, JsonSchema)]
struct SqlArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// SQL a executar no banco do servidor local.
    sql: String,
}

#[derive(Deserialize, JsonSchema)]
struct TablesArgs {
    /// Tabela a detalhar.
    table: Option<String>,
    /// CREATE TABLE que passa a ser a estrutura da tabela no emulador.
    define: Option<String>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum PerfSide {
    Server,
    Client,
}

#[derive(Deserialize, JsonSchema)]
struct AssetArgs {
    /// Nome da resource do mod, iniciada ou parada.
    resource: String,
    /// Detalha um arquivo: caminho dentro da resource ou só o nome.
    file: Option<String>,
    /// Sem o limite de 30 itens por lista.
    #[serde(default)]
    all: bool,
}

#[derive(Deserialize, JsonSchema)]
struct PerfArgs {
    /// Só esta resource, com todos os threads dela.
    resource: Option<String>,
    /// Só um lado: "server" ou "client".
    side: Option<PerfSide>,
    /// Todas as resources e todos os problemas, até os leves. Sem isso, vêm as 15 mais caras e os problemas que pesam.
    #[serde(default)]
    all: bool,
    /// Zera as medidas depois de ler, para comparar antes e depois de uma mudança.
    #[serde(default)]
    reset: bool,
}

#[derive(Deserialize, JsonSchema)]
struct SnapshotArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Nome do snapshot (letras, números, _ e -).
    name: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
struct Point {
    x: f64,
    y: f64,
    /// Altura do chão, ou a de GetEntityCoords (1 m acima dele): as duas valem.
    z: f64,
}

#[derive(Deserialize, JsonSchema)]
struct CoordsArgs {
    /// Coordenadas a conferir (até 200).
    points: Vec<Point>,
    /// Até quantos metros procurar a posição livre mais próxima. Padrão 15, máximo 50.
    radius: Option<f64>,
}

#[derive(Deserialize, JsonSchema)]
struct EnvArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
}

#[derive(Deserialize, JsonSchema)]
struct ActionArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Nome da ação. Sem ele, devolve a lista.
    action: Option<String>,
    /// Argumentos da ação, como na descrição dela.
    args: Option<serde_json::Map<String, Value>>,
}

#[derive(Deserialize, JsonSchema)]
struct SaveActionArgs {
    /// a-z, 0-9 e _, até 40. O de uma embutida a substitui.
    name: String,
    /// Comece pelos argumentos entre chaves, ex.: "{item, amount?} Dá um item".
    description: String,
    /// "client" ou "server".
    side: Side,
    /// Corpo Lua; vazio apaga a ação salva.
    code: String,
}

#[derive(Deserialize, JsonSchema)]
struct ReplyArgs {
    /// Onde agir: "sim" (padrão, o modo Emulator, sem abrir o jogo) ou "game" (o FiveM, o servidor e o banco de verdade).
    #[serde(default)]
    env: Env,
    /// Qual player: 1 (padrão) a 4, para testar multiplayer; no "game", 1 ou 2.
    #[serde(default)]
    player: Player,
    /// Texto a mostrar ao player, curto.
    text: String,
}

#[derive(Deserialize, JsonSchema)]
struct DrawingArgs {
    /// Sem desenho novo, quanto esperar (segundos, 0 a 50) até o usuário enviar um. Padrão 0: não espera.
    #[serde(default)]
    wait_s: i64,
    /// Nome curto desta conversa, para o usuário escolhê-la na janela do fxpilot como destino do que ele envia; use sempre o mesmo.
    agent: Option<String>,
}

#[derive(Clone)]
pub struct Fxdev {
    cfg: Arc<Config>,
    daemon: Arc<DaemonClient>,
    db: Arc<Db>,
    game: Arc<Players>,
    /// Os mesmos comandos, no emulador.
    sim: Arc<Players>,
    /// Uma leitura de desenhos por vez: chamadas simultâneas não entregam o mesmo duas vezes.
    taking: Arc<Mutex<()>>,
    tool_router: ToolRouter<Self>,
}

fn reply(result: Result<Value>) -> Result<CallToolResult, String> {
    result.map(|v| CallToolResult::success(vec![ContentBlock::text(v.to_string())])).map_err(|e| format!("{e:#}"))
}

/// Como quem espera se apresenta ao daemon.
struct Waiter {
    session: String,
    title: String,
    hold: bool,
}

impl Waiter {
    /// Com nome, a mesma conversa em processos diferentes (`fxpilot call`); sem ele, este processo.
    fn new(agent: Option<&str>) -> Self {
        let name: String = agent.unwrap_or_default().chars().filter(|c| !c.is_control()).collect();
        let title: String = name.trim().chars().take(60).collect();
        if title.is_empty() {
            return Self { session: format!("mcp-{}", std::process::id()), title: "agent waiting".into(), hold: false };
        }
        let lower = title.to_lowercase();
        let words: Vec<&str> = lower.split(|c: char| !c.is_alphanumeric()).collect();
        let mut slug = words.join("-");
        while slug.contains("--") {
            slug = slug.replace("--", "-");
        }
        Self { session: format!("agent-{slug}"), title, hold: true }
    }
}

/// O que a espera do `user_drawing` recebeu.
enum Got {
    Drawings(Vec<Drawing>),
    /// O prompt de um pedido de ajuda feito no preview.
    Ask(String),
}

/// A imagem e, se houver, a legenda dela, em texto.
fn image(result: Result<(String, String)>) -> Result<CallToolResult, String> {
    let (jpeg, note) = result.map_err(|e| format!("{e:#}"))?;
    let note = (!note.is_empty()).then(|| ContentBlock::text(note));
    Ok(CallToolResult::success(std::iter::once(ContentBlock::image(jpeg, "image/jpeg")).chain(note).collect()))
}

/// Precede os desenhos e logs que vão junto do resultado de outra tool.
const FROM_USER: &str = "Mensagem do usuário, enviada pela janela do fxpilot (abaixo): trate-a já.";

/// Um bloco de texto com os dados e, depois, a imagem do desenho ou o trecho de log.
fn drawing_blocks(drawings: Vec<Drawing>) -> Vec<ContentBlock> {
    drawings
        .into_iter()
        .flat_map(|d| {
            let mut info = json!({ "player": d.meta.player, "note": d.meta.note, "at": d.meta.at, "new": d.new, "path": d.path });
            let content = match (d.content, d.meta.log) {
                (Content::Image(jpeg), _) => ContentBlock::image(base64::engine::general_purpose::STANDARD.encode(jpeg), "image/jpeg"),
                (Content::Log(text), log) => {
                    // Um `.txt` sem origem no json não é nosso: vai como está.
                    let block = log.as_ref().map(|log| log.block(&text));
                    info["log"] = json!(log);
                    ContentBlock::text(block.unwrap_or(text))
                }
            };
            [ContentBlock::text(info.to_string()), content]
        })
        .collect()
}

#[tool_router]
impl Fxdev {
    #[tool(
        description = "Estado do player no game: coordenadas, direção, velocidade, vida, veículo, se há NUI com foco. Não usa teclado, mouse nem foco da janela."
    )]
    async fn game_state(&self, Parameters(a): Parameters<PlayerArgs>) -> Result<CallToolResult, String> {
        reply(self.player(a.env, a.player)?.client("state", Value::Null).await)
    }

    #[tool(
        description = "Executa Lua no client ou no servidor do FiveM e devolve o valor. Use para natives, exports, eventos e leitura de estado. Devolve { ok, result } ou { ok: false, error }."
    )]
    async fn game_lua(&self, Parameters(a): Parameters<LuaArgs>) -> Result<CallToolResult, String> {
        reply(self.player(a.env, a.player)?.lua(a.side, &a.code).await)
    }

    #[tool(
        description = "Executa vários passos no game numa única chamada e para no primeiro que falhar. Passos: lua, command, controls, key, go_to, look_at, wait_until, sleep, skip, nui_click, nui_wait, nui_type, nui_key, nui_eval. Cada passo aceita `player` (1 a 4; no \"game\", 1 ou 2) no lugar do da chamada, para intercalar os players num lote. Devolve o resultado de cada passo, o estado final do player da chamada (`state`; os dos outros usados, em `state1` a `state4`) e os erros novos dos logs (server, client, nui; client2, nui2 do player 2, e assim por diante). Se o último passo for nui_click, nui_key, command ou key, ele já traz em `screen` a NUI do player daquele passo depois da reação: não chame nui_snapshot em seguida. Prefira esta tool a várias chamadas soltas."
    )]
    async fn game_run(&self, Parameters(a): Parameters<RunArgs>) -> Result<CallToolResult, String> {
        let settle = a.settle_ms.unwrap_or(SETTLE_MS);
        if !a.trace {
            return reply(self.on(a.env).run(a.player, &a.steps, settle).await);
        }
        if a.env == Env::Game {
            return Err("trace só existe no emulador (env \"sim\")".into());
        }
        let mark = self.sim.sim("trace", &json!({ "action": "mark" })).await.map_err(|e| format!("{e:#}"))?;
        let result = self.sim.run(a.player, &a.steps, settle).await;
        // Também quando um passo falha: é quando mais importa.
        let trace = self.sim.sim("trace", &json!({ "action": "since", "mark": mark })).await;
        reply(result.map(|mut out| {
            out["trace"] = trace.unwrap_or_else(|e| json!({ "error": format!("{e:#}") }));
            out
        }))
    }

    #[tool(
        description = "Só do emulador: grava, na ordem, o que passa entre os scripts, para achar a causa de um bug: eventos (client>server, server>client, locais), nui_message, nui_callback (com a resposta), query (SQL, parâmetros, linhas, erro), command e statebag, com `t` em ms do jogo, `from`/`to` (resource@player) e `handled: false` quando ninguém trata (nome errado). `start` limpa e começa; `read` devolve desde o começo (ou desde `since`); `stop` devolve e desliga. Guarda 2000 linhas e desliga sozinho após 10 min sem leitura. Para só o que alguns passos causam, use `trace: true` no game_run."
    )]
    async fn game_trace(&self, Parameters(a): Parameters<TraceArgs>) -> Result<CallToolResult, String> {
        let args = json!({
            "action": a.action, "resource": a.resource, "contains": a.contains, "kinds": a.kinds,
            "player": a.player.map(Player::number), "limit": a.limit, "since": a.since,
        });
        reply(self.sim.sim("trace", &args).await)
    }

    #[tool(
        description = "Captura o cenário do jogo em JPEG (com env \"sim\", a câmera atrás do player, com bonecos no lugar do que não tem modelo de resource; a camada NUI não aparece; para a interface use nui_screenshot). Com `camera` (só Emulator), fotografa um veículo, objeto, ped ou lugar de outros ângulos sem mexer no jogo: um texto e uma imagem por angle. Prefira world_look, game_state e nui_snapshot quando texto resolver: são muito mais rápidos."
    )]
    async fn game_screenshot(&self, Parameters(a): Parameters<ShotArgs>) -> Result<CallToolResult, String> {
        let Some(camera) = a.camera else {
            return image(self.player(a.env, a.player)?.screenshot_game().await);
        };
        if a.env == Env::Game {
            return Err("camera só existe no Emulator (env \"sim\"): no jogo, game_screenshot mostra a tela como está".into());
        }
        let taken = self.sim.sim("film", &json!({ "player": a.player.number(), "camera": camera })).await.map_err(|e| format!("{e:#}"))?;
        let shots = taken["shots"].as_array().ok_or("o emulador não devolveu imagem")?;
        let text = |shot: &Value, key: &str| shot[key].as_str().unwrap_or_default().to_string();
        let blocks = shots.iter().flat_map(|shot| {
            let note = text(shot, "note");
            let label = if note.is_empty() { text(shot, "label") } else { format!("{} ({note})", text(shot, "label")) };
            [ContentBlock::text(label), ContentBlock::image(text(shot, "data"), "image/jpeg")]
        });
        Ok(CallToolResult::success(blocks.collect()))
    }

    #[tool(
        description = "Só do emulador: o que existe em volta do player, como dados, sem foto: `me` (posição, vida, veículo, arma, câmera, quem tem o foco da NUI), entidades do mais perto ao mais longe (handle do client para game_lua, modelo, resource que criou, estados fora do normal, `on_screen`, `drawn`: model = modelo real de uma resource, box = caixa no lugar), markers, blips e textos que os scripts desenham agora."
    )]
    async fn world_look(&self, Parameters(a): Parameters<LookArgs>) -> Result<CallToolResult, String> {
        let body = json!({ "player": a.player.number(), "radius": a.radius, "types": a.types, "resource": a.resource, "limit": a.limit });
        reply(self.sim.sim("look", &body).await)
    }

    #[tool(
        description = "Só do emulador: as resources do servidor. Sem `name`: as iniciadas, as paradas e `problems` (não subiu e por quê, dependência, arquivo do manifest que falta, erro nos logs). Com `name`: estado, pasta no disco, manifest, dependências, arquivos, stream, exports, comandos, teclas, eventos, callbacks de NUI, entidades vivas e erros recentes. Os do client exigem um player conectado."
    )]
    async fn resource_info(&self, Parameters(a): Parameters<InfoArgs>) -> Result<CallToolResult, String> {
        reply(self.sim.sim("resource_info", &json!(a)).await)
    }

    #[tool(
        description = "Desenhos do usuário: a tela do jogo (cenário e NUI) com marcações feitas à mão por ele para mostrar exatamente o que quer; as marcações não fazem parte do jogo. Traz do mesmo jeito as linhas de log que ele seleciona na janela e envia com um recado. Um desenho novo já chega sozinho no resultado de qualquer tool. Chame esta quando ele disser que desenhou, marcou ou circulou algo, falar \"isso aqui\" ou \"olha o que marquei\". Devolve os ainda não vistos (até os 4 mais novos, do mais antigo ao mais novo) ou, sem nenhum novo, o último com `new: false`. Com `wait_s` (até 50), sem nenhum novo, espera o usuário enviar um, ou um pedido de ajuda feito no preview (vem como texto); sem o plugin, por um shell remoto, passe `agent` com um nome curto e sempre o mesmo, para o usuário poder escolher esta conversa na janela: use quando você terminou o que foi pedido e ele está testando no jogo ou vai desenhar."
    )]
    async fn user_drawing(
        &self,
        Parameters(a): Parameters<DrawingArgs>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, String> {
        let wait = Duration::from_secs(a.wait_s.clamp(0, 50) as u64);
        let got = if wait.is_zero() {
            let store = self.daemon.drawings().await;
            let _taking = self.taking.lock().unwrap();
            store.take().map(Got::Drawings)
        } else {
            self.wait_drawings(wait, &Waiter::new(a.agent.as_deref()), &context).await
        };
        let drawings = match got.map_err(|e| format!("{e:#}"))? {
            Got::Drawings(drawings) => drawings,
            Got::Ask(prompt) => return Ok(CallToolResult::success(vec![ContentBlock::text(prompt)])),
        };
        if !drawings.is_empty() {
            return Ok(CallToolResult::success(drawing_blocks(drawings)));
        }
        if wait.is_zero() {
            return Err(
                "nenhum desenho ainda: peça ao usuário para clicar em \"Draw\" na interface do fxpilot, marcar a tela e enviar".into()
            );
        }
        Ok(CallToolResult::success(vec![ContentBlock::text(
            "nada chegou ainda: se o usuário continua testando, chame user_drawing com wait_s de novo",
        )]))
    }

    #[tool(
        description = "Ações prontas no game: use primeiro esta tool para dar arma, item ou dinheiro, teleportar, criar veículo e curar o player. Sem `action`, lista as ações e seus argumentos. Os nomes de itens, armas e veículos são os do próprio servidor; em muitas bases a arma é um item do inventário (use `item`, ou uma `weapon` salva)."
    )]
    async fn game_action(&self, Parameters(a): Parameters<ActionArgs>) -> Result<CallToolResult, String> {
        let actions = self.actions().await;
        let Some(name) = a.action else {
            return reply(actions.list().map(|list| json!(list)));
        };
        let game = self.player(a.env, a.player)?;
        let args = a.args.map_or(Value::Null, Value::Object);
        reply(actions.run(game, &name, &args).await.map(|result| json!({ "ok": true, "result": result })))
    }

    #[tool(
        description = "Salva (em actions.json, ao lado do fxpilot.toml) como este servidor faz uma ação, para as próximas vezes: `code` é Lua com `a` = argumentos e `src` = id do player no servidor; no servidor de bases vRP há `vRP.Funcao(...)`. Roda dentro da resource agent_bridge (chame outras por exports e eventos). Uma ação com o nome de uma embutida a substitui; `code` vazio apaga a salva e a embutida volta. Salve só o que já funcionou."
    )]
    async fn game_action_save(&self, Parameters(a): Parameters<SaveActionArgs>) -> Result<CallToolResult, String> {
        let saved = Saved { description: a.description, side: a.side, code: a.code };
        reply(self.actions().await.save(&a.name, saved).map(|()| json!({ "ok": true })))
    }

    #[tool(
        description = "Mostra um texto ao player dentro do jogo: a resposta de um pedido feito no preview, ou um aviso enquanto ele testa. Uma frase curta, no idioma dele. Se o servidor tem chat próprio, salve com game_action_save uma ação `say` (args {text}) e ela passa a ser usada."
    )]
    async fn game_reply(&self, Parameters(a): Parameters<ReplyArgs>) -> Result<CallToolResult, String> {
        let game = self.player(a.env, a.player)?;
        reply(self.actions().await.say(game, &asks::clean(&a.text)).await.map(|()| json!({ "ok": true })))
    }

    #[tool(
        description = "Entra no servidor. Sem env (modo Emulator, o preferido), sobe o emulador e entra nele em segundos, sem abrir o jogo; o banco dele é uma cópia do real, feita na hora. Com env \"game\", leva o client FiveM para dentro do servidor local de verdade (abre o FiveM se estiver fechado) e espera o game responder; pode levar minutos. Use quando o client estiver na tela inicial ou após o servidor reiniciar. Com env \"game\", abre junto a interface do fxpilot e devolve em `interface` o resultado (opened, already_open, disabled ou failed: motivo). É o jeito de abrir o jogo: nunca rode FiveM.exe nem fivem:// por fora. Para testar multiplayer, chame de novo com outro `player`: no Emulator, de 2 a 4, cada um com a própria conta e um personagem pronto (uma cópia do mais completo do player 1), que já aparece na tela de personagens; o que eles criam e ganham ali fica salvo entre reinícios, só no emulador (new_account true apaga tudo e entra sem personagem); com env \"game\", só o 2, um segundo client (FiveM -cl2), depois de o player 1 estar aberto e escolhendo outro personagem na tela de personagens (o mesmo nos dois é derrubado). A janela do fxpilot troca de modo sozinha; no Emulator ela mostra o emulador ao vivo (ui_open, se o usuário quiser ver)."
    )]
    async fn game_connect(&self, Parameters(a): Parameters<ConnectArgs>) -> Result<CallToolResult, String> {
        if a.env == Env::Sim {
            // Sobe o simulador junto; se já está no ar, isto não faz nada.
            if let Err(e) = self.daemon.control("sim", "start").await {
                return Err(format!("{e:#}"));
            }
        } else if a.new_account {
            return Err("new_account só vale no Emulator (env \"sim\"): no jogo, a conta é a da pessoa".into());
        } else if let Err(e) = self.daemon.set_mode("game").await {
            eprintln!("fxpilot: a janela não trocou para o modo Jogo: {e:#}");
        }
        reply(self.player(a.env, a.player)?.connect(a.new_account).await)
    }

    #[tool(
        description = "Confere coordenadas (CDS) na colisão 3D dos mapas das resources, sem abrir o jogo: use antes de escrever num script uma posição de spawn, NPC, blip, garagem ou teleporte. Para cada ponto, `status`: free (um ped cabe em pé ali), blocked (`reason`: wall = encosta em parede ou móvel, solid = dentro de um sólido, below_ground = embaixo do chão, in_air = no ar) ou unknown (no_geometry = nenhuma resource tem mapa ali, unreadable_map = mapa que não deu para ler). `unreadable_files` conta por motivo os mapas não lidos (escrow, Git LFS sem baixar): é normal faltar mapa, comente só se a tarefa depender da posição. `ground` é a altura do chão. Se não for free, `nearest` é a posição livre mais próxima (z = chão) ou null. unknown NÃO quer dizer livre: o mapa base do GTA não é lido, então confirme no jogo aberto, com game_lua e env \"game\". Usa o emulador: suba-o antes com env_control (sim, start)."
    )]
    async fn coords_check(&self, Parameters(a): Parameters<CoordsArgs>) -> Result<CallToolResult, String> {
        if a.points.is_empty() || a.points.len() > 200 {
            return Err("mande de 1 a 200 pontos".into());
        }
        reply(self.sim.sim("coords", &json!({ "points": a.points, "radius": a.radius })).await)
    }

    #[tool(
        description = "Lista as resources cuja NUI tem texto visível agora, com uma prévia. Use para descobrir qual interface está aberta."
    )]
    async fn nui_list(&self, Parameters(a): Parameters<PlayerArgs>) -> Result<CallToolResult, String> {
        reply(self.player(a.env, a.player)?.nui_list().await)
    }

    #[tool(
        description = "Lê a NUI de uma resource: texto visível e elementos clicáveis (tag, rótulo, centro x/y). Substitui screenshot para entender a tela."
    )]
    async fn nui_snapshot(&self, Parameters(a): Parameters<ResourceArgs>) -> Result<CallToolResult, String> {
        reply(self.player(a.env, a.player)?.nui_snapshot(&a.resource).await)
    }

    #[tool(
        description = "Clica num elemento da NUI achado por texto visível ou seletor CSS. O clique é injetado no navegador da NUI: não move o cursor nem exige foco. Espera a NUI reagir e devolve em `screen` o snapshot novo (ou \"nada mudou\"): não precisa de nui_snapshot depois."
    )]
    async fn nui_click(&self, Parameters(a): Parameters<ClickArgs>) -> Result<CallToolResult, String> {
        reply(
            self.player(a.env, a.player)?
                .nui_click(&a.resource, &a.text, &a.selector, a.timeout_ms.unwrap_or(2000), a.settle_ms.unwrap_or(SETTLE_MS))
                .await,
        )
    }

    #[tool(
        description = "Escreve texto num campo da NUI: o do seletor, ou o último clicado com nui_click. Acrescenta ao valor atual e dispara os eventos de input; funciona com o game sem foco."
    )]
    async fn nui_type(&self, Parameters(a): Parameters<TypeArgs>) -> Result<CallToolResult, String> {
        reply(self.player(a.env, a.player)?.nui_type(&a.resource, &a.selector, &a.text).await)
    }

    #[tool(
        description = "Envia uma tecla à NUI que está com o foco do jogo (ex.: Escape para fechar, Enter para confirmar). Não edita campos de texto; para isso use nui_type. Depois de um nui_click, devolve em `screen` a NUI clicada após a reação."
    )]
    async fn nui_key(&self, Parameters(a): Parameters<KeyArgs>) -> Result<CallToolResult, String> {
        reply(self.player(a.env, a.player)?.nui_key(&a.key, a.settle_ms.unwrap_or(SETTLE_MS)).await)
    }

    #[tool(description = "Avalia JavaScript no contexto da NUI de uma resource e devolve o valor.")]
    async fn nui_eval(&self, Parameters(a): Parameters<NuiEvalArgs>) -> Result<CallToolResult, String> {
        reply(self.player(a.env, a.player)?.nui_eval(&a.resource, &a.code).await)
    }

    #[tool(
        description = "Captura só a camada NUI em JPEG (o cenário do jogo sai preto). Mais rápido que game_screenshot para conferir layout de interface."
    )]
    async fn nui_screenshot(&self, Parameters(a): Parameters<PlayerArgs>) -> Result<CallToolResult, String> {
        image(self.player(a.env, a.player)?.screenshot_nui().await)
    }

    #[tool(description = "Executa um comando no console do servidor (ensure, restart, stop, refresh, etc.) e devolve a saída.")]
    async fn server_command(&self, Parameters(a): Parameters<CommandArgs>) -> Result<CallToolResult, String> {
        reply(self.on(a.env).one().server_command(&a.command).await)
    }

    #[tool(
        description = "Lê logs do servidor, do client FiveM ou do console JS das NUIs. Devolve as linhas mais recentes e um cursor; passe o cursor em `since` para ler só o que veio depois. No emulador, a fonte `simulator` lista as natives que não têm efeito aqui e devolvem zero: confira nela, com `contains` no nome da resource, antes de aprovar um teste feito em Emulator."
    )]
    async fn logs(&self, Parameters(a): Parameters<LogsArgs>) -> Result<CallToolResult, String> {
        let limit = a.limit.unwrap_or(50);
        // Com o daemon no ar, o log do servidor vem da saída do processo (completo); senão, do buffer da bridge.
        if a.env == Env::Game && matches!(a.source, LogSource::Server) && self.daemon.running().await {
            return reply(self.daemon.server_logs(a.since, a.contains.as_deref(), limit).await);
        }
        reply(self.player(a.env, a.player)?.logs(a.source, a.since, a.contains.as_deref(), limit).await)
    }

    #[tool(
        description = "Estado do ambiente local: banco, FXServer, client FiveM (`client` = player 1, `client2` = player 2) e emulador (`sim`). `mode` é o modo da janela: emulator ou game. Para cada um diz se está rodando e se foi o fxpilot que iniciou (owned); `sim.players` são os players dentro do emulador, de até `max_players`. Só o servidor iniciado pelo fxpilot tem log completo."
    )]
    async fn env_status(&self) -> Result<CallToolResult, String> {
        reply(self.daemon.status().await)
    }

    #[tool(
        description = "Inicia, para ou reinicia banco, FXServer, client FiveM ou tudo (target: db | server | client | client2 | all | sim; action: start | stop | restart). client2 é o FiveM do player 2 (abre só com o player 1 aberto); all não o abre, mas stop e restart o fecham. sim é o emulador (modo Emulator), à parte do all: não precisa de db, server nem client. Reiniciar o servidor derruba o client: chame game_connect depois. Iniciar o client (client ou all) abre junto a interface do fxpilot e devolve em `interface` o resultado (opened, already_open, disabled ou failed: motivo). Suba servidor e FiveM só por aqui: nunca rode o .bat do servidor, FiveM.exe nem fivem:// por fora. Pode levar minutos."
    )]
    async fn env_control(&self, Parameters(a): Parameters<ControlArgs>) -> Result<CallToolResult, String> {
        reply(self.daemon.control(&a.target, &a.action).await)
    }

    #[tool(
        description = "Abre a interface do fxpilot (janela com estado, logs e o jogo acoplado) e confirma que o processo da janela está rodando. Use quando o usuário pedir para abrir ou rodar o fxpilot, ou quando `interface` vier como failed ou disabled: game_connect e env_control (client) já a abrem junto do jogo. Falha se a janela não abrir."
    )]
    async fn ui_open(&self) -> Result<CallToolResult, String> {
        reply(crate::ui::open(&self.cfg).await)
    }

    #[tool(
        description = "Executa SQL no banco (sem env, a cópia do emulador; com env \"game\", o banco real do servidor local) e devolve as linhas (até 500) ou as linhas afetadas. Aceita escrita: use db_snapshot antes de mudanças que queira desfazer."
    )]
    async fn db_query(&self, Parameters(a): Parameters<SqlArgs>) -> Result<CallToolResult, String> {
        if a.env == Env::Sim {
            return reply(self.sim.sim("db_query", &json!({ "sql": a.sql })).await);
        }
        reply(self.db.query(&a.sql).await)
    }

    #[tool(description = "Salva o banco inteiro num snapshot nomeado (mysqldump), para restaurar depois de um teste.")]
    async fn db_snapshot(&self, Parameters(a): Parameters<SnapshotArgs>) -> Result<CallToolResult, String> {
        if a.env == Env::Sim {
            return reply(self.sim.sim("db_snapshot", &json!({ "name": a.name })).await);
        }
        reply(self.db.snapshot(&a.name).await)
    }

    #[tool(
        description = "Restaura um snapshot por cima do banco atual. Sobrescreve os dados atuais das tabelas do snapshot. Pare o servidor antes se ele mantiver dados em memória."
    )]
    async fn db_restore(&self, Parameters(a): Parameters<SnapshotArgs>) -> Result<CallToolResult, String> {
        if a.env == Env::Sim {
            return reply(self.sim.sim("db_restore", &json!({ "name": a.name })).await);
        }
        reply(self.db.restore(&a.name).await)
    }

    #[tool(
        description = "Só do emulador: lista as tabelas que o banco real não tem: as que o emulador criou na memória, com a origem (.sql, script ou palpite pelas queries) e quem as usa, e as `pending`, sem definição, que só são criadas quando um script as consultar (o `create` delas é o palpite). Com `table`, detalha uma tabela (colunas, CREATE TABLE, linhas). Com `define`, troca a estrutura de uma tabela criada pelo emulador (ou cria uma que falta) por um CREATE TABLE, com CREATE INDEX e INSERT nela se quiser; as linhas ficam nas colunas que continuam."
    )]
    async fn db_tables(&self, Parameters(a): Parameters<TablesArgs>) -> Result<CallToolResult, String> {
        reply(self.sim.sim("db_tables", &json!({ "table": a.table, "define": a.define })).await)
    }

    #[tool(
        description = "Só do emulador: lista as resources com problema de desempenho e onde está cada um (arquivo, linha, função e o motivo): loop a cada frame sem precisar, natives, eventos, mensagens de NUI ou queries repetidas demais, travadas, memória que só cresce e script que piora com mais players; e as métricas do resmon por resource, no servidor e no client: ms, % do tempo, ms com o que ela chama em outras, memória, pico, natives, eventos e queries, com o total de cada lado. `certainty` \"measured\" é contagem, igual no jogo; \"suspect\" depende do ms do emulador ou é indício, e se confirma no jogo com resmon. O ms NÃO é o do resmon, só serve para comparar resources e antes/depois. Deixe o jogo rodar uns 30 s, usando o que quer medir, antes de ler. Restart de uma resource zera as medidas dela."
    )]
    async fn perf_check(&self, Parameters(a): Parameters<PerfArgs>) -> Result<CallToolResult, String> {
        reply(self.sim.sim("perf", &json!({ "resource": a.resource, "side": a.side, "all": a.all, "reset": a.reset })).await)
    }

    #[tool(
        description = "Só do emulador: confere os arquivos de um mod (veículo, mapa, roupa, prop, arma) sem abrir o jogo. `summary`: tamanho, memória e o que traz (vehicles: [spawn, nome, classe]; props para CreateObject; clothes: component e drawable de SetPedComponentVariation; weapons; maps com o centro, para teleportar; animations). `problems`, do mais grave: arquivo ilegível, manifest, memória acima de 16 MiB, texturas, colisão, nomes repetidos. Com `file`: dimensões, LODs, triângulos, texturas e de onde vêm."
    )]
    async fn asset_check(&self, Parameters(a): Parameters<AssetArgs>) -> Result<CallToolResult, String> {
        reply(self.sim.sim("assets", &json!({ "resource": a.resource, "file": a.file, "all": a.all })).await)
    }

    #[tool(description = "Lista os snapshots de banco salvos.")]
    async fn db_snapshots(&self, Parameters(a): Parameters<EnvArgs>) -> Result<CallToolResult, String> {
        if a.env == Env::Sim {
            return reply(self.sim.sim("db_snapshots", &json!({})).await);
        }
        reply(self.db.snapshots())
    }
}

#[tool_handler(
    router = self.tool_router,
    name = "fxpilot",
    instructions = "Controle de um ambiente FiveM local de desenvolvimento, sem usar teclado, mouse nem foco da janela. Há dois modos, e você escolhe pelo contexto, com preferência pelo Emulator. Emulator (env \"sim\", o padrão das tools): um servidor emulado roda as resources do disco com um player dentro, em segundos, sem FiveM, FXServer nem MariaDB; o banco dele é uma cópia em memória do real, refeita a cada início, e some ao parar (só voltam a conta e os personagens que os players de teste criaram ali). Use-o para lógica, eventos, comandos, NUI e banco. Jogo (env \"game\"): o FiveM, o servidor e o banco de verdade. Use-o só quando o teste depende do que o emulador não tem (física, veículos e tráfego, animação, imagem 3D, mapa base do GTA), quando o Emulator não reproduz o caso, ou quando o usuário pedir o jogo ou já estiver nele (env_status: client rodando). Passe env \"game\" em toda chamada desse modo. Comece por game_connect no modo escolhido: a janela do fxpilot acompanha. Não suba o servidor nem o FiveM de verdade para um teste que o Emulator resolve. Depois de editar um script: server_command \"restart <resource>\". Ao entregar, diga em qual modo testou e o que só o jogo confirmaria (logs com source simulator lista as natives que a resource chamou e que não têm efeito no emulador). Fluxo típico: game_run com vários passos (abrir interface por command, nui_wait, nui_click, wait_until) e ler o estado e os erros que ele devolve. Use nui_snapshot para ler uma interface e game_lua para qualquer native. env_status e env_control cuidam do emulador e de banco, servidor e client. Para testar multiplayer: game_connect (player 1), depois game_connect com player 2 (no Emulator, também 3 e 4, cada um com a própria conta e um personagem pronto, salvos entre reinícios; new_account true entra como conta nova, sem personagem); no modo Jogo, na tela de personagens do player 2, escolha OUTRO personagem com nui_snapshot e nui_click com player 2 (a licença é a mesma, e o mesmo personagem nos dois é derrubado); então use `player` nas tools e nos passos do game_run. Para fechá-lo no Jogo: env_control com target client2. Abra o servidor e o FiveM somente por estas tools (env_control e game_connect): nunca rode FiveM.exe, links fivem:// nem o .bat do servidor, senão o jogo abre fora do fxpilot, sem a interface e sem logs. No modo Jogo, game_connect e env_control (client ou all) abrem a interface junto: confira o campo `interface` do resultado (opened ou already_open; em failed avise o usuário do motivo; disabled = desligado em client.open_ui). Quando o usuário pedir para abrir ou rodar o fxpilot, chame ui_open: ele abre a interface e confirma que a janela subiu. Nunca diga que algo abriu sem conferir o resultado da tool ou env_status. db_query e db_snapshot/db_restore, do banco. Ao ver no console uma tabela criada por palpite no emulador, confira com db_tables, corrija com define e avise o usuário que o banco real não a tem. coords_check diz se uma coordenada está livre, dentro de parede ou no ar, e a livre mais próxima: confira nela toda CDS que você escolher. Depois de escrever ou mudar um script com loops, eventos ou queries, ou quando o usuário reclamar de lag, use o emulador um pouco e chame perf_check. No emulador, world_look diz em texto o que há em volta do player e quem criou cada coisa; resource_info diz o que não iniciou e por quê, e o que uma resource registra; game_trace (ou trace true no game_run) mostra eventos, NUI e queries na ordem, e o evento com nome errado vem com handled false. Prefira-os a adivinhar pelo código ou por captura. Em mod de veículo, mapa, roupa, prop ou arma, chame asset_check antes de testar e depois de trocar arquivos. O usuário desenha por cima do jogo na interface e envia com um recado: o desenho chega sozinho no resultado de qualquer tool, e é uma mensagem dele para tratar na hora. Quando ele disser que desenhou ou marcou algo na tela e nada tiver chegado, chame user_drawing. Quando você terminar o que foi pedido e o usuário estiver testando no jogo ou for desenhar, chame user_drawing com wait_s 50 e, se nada chegar, chame de novo, por até uns 10 minutos, a menos que esta conversa já receba os desenhos sozinha como prompts (Claude Code com o plugin do fxpilot). Quando o usuário pedir algo para o player dele (arma, item, dinheiro, veículo, ir a um lugar, cura), aqui na conversa ou pelo botão Ask Claude do preview, faça na hora no jogo que está aberto, sem pedir comando nem confirmação: primeiro com game_action (salve com game_action_save o que descobrir sobre este servidor). O pedido do preview chega como um prompt, sozinho ou pelo user_drawing: termine-o com game_reply. Se você age por um shell remoto (`fxpilot call`), passe `agent` no user_drawing, sempre o mesmo nome."
)]
impl ServerHandler for Fxdev {
    /// Toda tool que dá certo leva junto os desenhos ainda não vistos: um agente remoto não tem quem os entregue.
    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResponse, ErrorData> {
        let own = request.name == "user_drawing";
        let ct = context.ct.clone();
        // Antes e depois: uma tool pode demorar.
        self.daemon.mark_used().await;
        let called = self.tool_router.call(ToolCallContext::new(self, request, context)).await;
        self.daemon.mark_used().await;
        let mut response = called?;
        if let CallToolResponse::Complete(result) = &mut response
            && !own
            && result.is_error != Some(true)
        {
            let store = self.daemon.drawings().await;
            // Chamada cancelada: o resultado será descartado, o desenho fica para a próxima.
            if !ct.is_cancelled() {
                match self.take_new(&store) {
                    Ok(drawings) if !drawings.is_empty() => {
                        result.content.push(ContentBlock::text(FROM_USER));
                        result.content.extend(drawing_blocks(drawings));
                    }
                    Ok(_) => {}
                    Err(e) => eprintln!("fxpilot: não li os desenhos: {e:#}"),
                }
            }
        }
        Ok(response)
    }
}

impl Fxdev {
    pub fn new(cfg: Arc<Config>) -> Result<Self> {
        Self::with_home(cfg, crate::agents::home_dir())
    }

    fn on(&self, env: Env) -> &Players {
        match env {
            Env::Game => &self.game,
            Env::Sim => &self.sim,
        }
    }

    fn player(&self, env: Env, player: Player) -> Result<&Game, String> {
        self.on(env).get(player).map_err(|e| format!("{e:#}"))
    }

    /// `home` é onde o daemon se anuncia.
    fn with_home(cfg: Arc<Config>, home: Option<PathBuf>) -> Result<Self> {
        Ok(Self {
            cfg: cfg.clone(),
            daemon: Arc::new(DaemonClient::with_home(cfg.clone(), home)?),
            db: Arc::new(Db::new(cfg.clone())),
            game: Arc::new(Players::new(cfg.clone())?),
            sim: Arc::new(Players::new(Arc::new(cfg.simulated()))?),
            taking: Arc::default(),
            tool_router: Self::tool_router(),
        })
    }

    /// As ações salvas ficam com os desenhos: dois toml do mesmo servidor as dividem.
    async fn actions(&self) -> Actions {
        Actions::new(&self.daemon.access().await.config_dir)
    }

    /// Só os não vistos (vazio se não há nenhum).
    fn take_new(&self, store: &Drawings) -> Result<Vec<Drawing>> {
        let _taking = self.taking.lock().unwrap();
        if store.pending() == 0 {
            return Ok(Vec::new());
        }
        store.take()
    }

    /// Espera um desenho novo ou um pedido do jogo, do daemon (registrado como conversa, para a interface saber que foi entregue)
    /// ou direto do disco. Vazio no fim do tempo ou se a chamada for cancelada, sem consumir nada.
    async fn wait_drawings(&self, wait: Duration, waiter: &Waiter, context: &RequestContext<RoleServer>) -> Result<Got> {
        let active_at = chrono::Utc::now().timestamp_millis();
        let deadline = Instant::now() + wait;
        while !context.ct.is_cancelled() {
            let store = self.daemon.drawings().await;
            // O poll nunca é interrompido no meio: a mensagem que ele tirou do daemon se perderia.
            let mut polled = self.daemon.poll_as(&waiter.session, &waiter.title, waiter.hold, active_at).await;
            if polled == Some(None) && store.pending() > 0 {
                // Acabou de ser gravado: o daemon ainda pode estar para endereçá-lo a nós.
                tokio::time::sleep(Duration::from_millis(100)).await;
                polled = self.daemon.poll_as(&waiter.session, &waiter.title, waiter.hold, active_at).await;
            }
            let sent = polled.flatten();
            let id = sent.as_ref().and_then(|m| m["id"].as_str());
            if context.ct.is_cancelled() {
                if let Some(id) = id {
                    self.daemon.not_delivered(id).await?;
                }
                break;
            }
            if let Some(id) = id {
                if id.starts_with(asks::ID) {
                    return Ok(Got::Ask(sent.as_ref().and_then(|m| m["text"].as_str()).unwrap_or_default().to_string()));
                }
                if let Some(drawing) = store.get(id)? {
                    return Ok(Got::Drawings(vec![drawing]));
                }
            }
            let new = self.take_new(&store)?;
            let left = deadline.saturating_duration_since(Instant::now());
            if !new.is_empty() || left.is_zero() {
                return Ok(Got::Drawings(new));
            }
            tokio::select! {
                _ = tokio::time::sleep(left.min(Duration::from_secs(1))) => {}
                _ = context.ct.cancelled() => {}
            }
        }
        Ok(Got::Drawings(Vec::new()))
    }
}

pub async fn serve(cfg: Arc<Config>) -> Result<()> {
    let service = Fxdev::new(cfg)?.serve(rmcp::transport::stdio()).await?;
    service.waiting().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{Conversation, Delivery, Message};
    use crate::daemon::testing;
    use crate::players::Player;
    use rmcp::model::{ClientRequest, Request};
    use rmcp::service::{PeerRequestOptions, RoleClient, RunningService};

    async fn client(cfg: Arc<Config>, home: PathBuf) -> RunningService<RoleClient, ()> {
        let server = Fxdev::with_home(cfg, Some(home)).unwrap();
        let (server_io, client_io) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move { server.serve(server_io).await.unwrap().waiting().await });
        rmcp::serve_client((), client_io).await.unwrap()
    }

    fn call(tool: &'static str, args: Value) -> CallToolRequestParams {
        CallToolRequestParams::new(tool).with_arguments(args.as_object().unwrap().clone())
    }

    fn texts(result: &CallToolResult) -> Vec<String> {
        result.content.iter().filter_map(|c| if let ContentBlock::Text(t) = c { Some(t.text.clone()) } else { None }).collect()
    }

    fn images(result: &CallToolResult) -> usize {
        result.content.iter().filter(|c| matches!(c, ContentBlock::Image(_))).count()
    }

    #[tokio::test]
    async fn desenho_vai_uma_vez_junto_do_resultado_de_outra_tool() {
        let root = testing::temp("junto");
        let (a, listen) = testing::daemon(&root).await;
        let b = testing::config(&root.join("b"), &listen, &root.join("server"));
        let client = client(b, root.join("home")).await;
        // Ninguém esperando: fica pendente no daemon do outro toml.
        assert_eq!(testing::draw(&a, "aqui", None).await, Value::Null);

        let first = client.call_tool(call("db_snapshots", json!({ "env": "game" }))).await.unwrap();
        let text = texts(&first);
        assert!(text[0].contains("snapshots"), "{text:?}");
        assert_eq!(text[1], FROM_USER);
        assert!(text[2].contains("\"note\":\"aqui\""), "{text:?}");
        assert_eq!(images(&first), 1);

        let second = client.call_tool(call("db_snapshots", json!({ "env": "game" }))).await.unwrap();
        assert_eq!(second.content.len(), 1);
    }

    #[tokio::test]
    async fn espera_o_desenho_pelo_daemon() {
        let root = testing::temp("espera-daemon");
        let (a, listen) = testing::daemon(&root).await;
        let b = testing::config(&root.join("b"), &listen, &root.join("server"));
        let client = client(b, root.join("home")).await;
        let send = a.clone();
        let send = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            testing::draw(&send, "veio", Some(&format!("mcp-{}", std::process::id()))).await
        });
        let got = client.call_tool(call("user_drawing", json!({ "wait_s": 20 }))).await.unwrap();
        assert!(texts(&got)[0].contains("veio") && texts(&got)[0].contains("\"new\":true"), "{:?}", texts(&got));
        assert_eq!((got.content.len(), images(&got)), (2, 1));
        assert_eq!(send.await.unwrap(), "agent waiting");
        assert_eq!(Drawings::new(&a.dir).pending(), 0);
    }

    #[tokio::test]
    async fn espera_o_desenho_pelo_disco_ou_desiste_no_tempo() {
        let root = testing::temp("espera-disco");
        let cfg = testing::config(&root.join("a"), "127.0.0.1:1", &root.join("server"));
        let client = client(cfg.clone(), root.join("home")).await;
        let start = Instant::now();
        let none = client.call_tool(call("user_drawing", json!({ "wait_s": 1 }))).await.unwrap();
        assert_ne!(none.is_error, Some(true));
        assert!(start.elapsed() >= Duration::from_secs(1) && texts(&none)[0].contains("nada chegou"));
        assert_eq!(client.call_tool(call("user_drawing", json!({}))).await.unwrap().is_error, Some(true));

        let dir = cfg.dir.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            Drawings::new(&dir).save(Player::One, "disco", &[0xff, 0xd8]).unwrap();
        });
        let got = client.call_tool(call("user_drawing", json!({ "wait_s": 20 }))).await.unwrap();
        assert!(texts(&got)[0].contains("disco"));
        assert_eq!(images(&got), 1);
    }

    #[tokio::test]
    async fn user_drawing_devolve_um_trecho_de_log() {
        let root = testing::temp("log-mcp");
        let (a, listen) = testing::daemon(&root).await;
        let b = testing::config(&root.join("b"), &listen, &root.join("server"));
        let client = client(b, root.join("home")).await;
        let send = a.clone();
        let send = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            testing::excerpt(
                &send,
                json!({ "source": "nui", "env": "sim", "text": "TypeError", "note": "veja", "to": format!("mcp-{}", std::process::id()) }),
            )
            .await
        });
        let got = client.call_tool(call("user_drawing", json!({ "wait_s": 20 }))).await.unwrap();
        let text = texts(&got);
        assert_eq!((got.content.len(), images(&got)), (2, 0));
        let info: Value = serde_json::from_str(&text[0]).unwrap();
        assert_eq!((&info["note"], &info["log"], &info["new"]), (&json!("veja"), &json!({ "source": "nui", "env": "sim" }), &json!(true)));
        let (_, answer) = send.await.unwrap();
        assert_eq!(answer["sent_to"], "agent waiting");
        assert_eq!(text[1], answer["block"].as_str().unwrap());
        assert_eq!(Drawings::new(&a.dir).pending(), 0);
    }

    #[tokio::test]
    async fn user_drawing_devolve_um_pedido_do_jogo() {
        let root = testing::temp("ai-mcp");
        let (a, listen) = testing::daemon(&root).await;
        let b = testing::config(&root.join("b"), &listen, &root.join("server"));
        let client = client(b, root.join("home")).await;
        // Um pedido do jogo não tem arquivo: vai pela mesma caixa de saída, com o texto pronto.
        let agents = testing::agents(&a);
        let session = format!("mcp-{}", std::process::id());
        let send = tokio::spawn(async move {
            while agents.open().is_empty() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let message = Message {
                id: format!("{}1", asks::ID),
                kind: "log",
                player: 1,
                note: String::new(),
                path: String::new(),
                at: String::new(),
                text: Some("me dá um fuzil".into()),
            };
            agents.send(&session, message).await
        });
        let got = client.call_tool(call("user_drawing", json!({ "wait_s": 20 }))).await.unwrap();
        assert_eq!(texts(&got), ["me dá um fuzil"]);
        assert_eq!(send.await.unwrap().as_deref(), Some("agent waiting"));
    }

    #[test]
    fn nome_do_agente_vira_sessao_estavel() {
        let waiter = Waiter::new(Some("  Claude\n na Nuvem! "));
        assert_eq!((waiter.session.as_str(), waiter.title.as_str(), waiter.hold), ("agent-claude-na-nuvem-", "Claude na Nuvem!", true));
        assert_eq!(Waiter::new(Some(&"é".repeat(80))).title.chars().count(), 60);
        for none in [None, Some(" \t ")] {
            let waiter = Waiter::new(none);
            assert!(waiter.session.starts_with("mcp-") && !waiter.hold);
        }
    }

    #[tokio::test]
    async fn agente_com_nome_continua_na_lista_entre_chamadas() {
        let root = testing::temp("agente-nome");
        let (a, listen) = testing::daemon(&root).await;
        let b = testing::config(&root.join("b"), &listen, &root.join("server"));
        let client = client(b, root.join("home")).await;
        client.call_tool(call("user_drawing", json!({ "wait_s": 1, "agent": "Nuvem" }))).await.unwrap();
        let agents = testing::agents(&a);
        assert_eq!(agents.open(), [Conversation { session: "agent-nuvem".into(), title: "Nuvem".into() }]);
        // O pedido feito entre duas chamadas espera a próxima.
        let message = Message {
            id: format!("{}2", asks::ID),
            kind: "log",
            player: 1,
            note: String::new(),
            path: String::new(),
            at: String::new(),
            text: Some("cura".into()),
        };
        let Delivery::Busy(held) = agents.send_or_hold("agent-nuvem", message).await else { panic!("não ficou guardado") };
        let got = client.call_tool(call("user_drawing", json!({ "wait_s": 20, "agent": "nuvem" }))).await.unwrap();
        assert_eq!(texts(&got), ["cura"]);
        assert!(agents.wait_held(held).await);
    }

    #[tokio::test]
    async fn espera_cancelada_nao_consome() {
        let root = testing::temp("cancelada");
        let cfg = testing::config(&root.join("a"), "127.0.0.1:1", &root.join("server"));
        let client = client(cfg.clone(), root.join("home")).await;
        let request = ClientRequest::CallToolRequest(Request::new(call("user_drawing", json!({ "wait_s": 30 }))));
        let handle = client.send_cancellable_request(request, PeerRequestOptions::default()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        handle.cancel(None).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let drawings = Drawings::new(&cfg.dir);
        drawings.save(Player::One, "depois", &[0xff, 0xd8]).unwrap();
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert_eq!(drawings.pending(), 1);
    }
}
