//! Argumentos da linha de comando e o `call`: uma tool do MCP rodada direto pelo shell, para agentes
//! sem cliente MCP. O servidor é o mesmo do `mcp`, ligado a um cliente por um canal em memória.

use crate::config::Config;
use crate::daemon::DaemonClient;
use crate::mcp::Fxdev;
use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use rmcp::model::{CallToolRequestParams, CallToolResult, ContentBlock, JsonObject, Tool};
use rmcp::service::{RoleClient, RunningService};
use rmcp::{ServiceExt, serve_client};
use serde_json::Value;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, PartialEq)]
pub struct Cli {
    pub config: PathBuf,
    pub command: String,
    /// Do `call`, a tool e os argumentos dela; do `daemon`, as opções.
    pub rest: Vec<String>,
}

/// `daemon`: solta o console (é como o atalho o abre).
pub const DETACHED: &str = "--detached";
/// `daemon`: não se atualiza. Substitui o FXPILOT_NO_UPDATE, que não atravessa o Explorer.
pub const NO_UPDATE: &str = "--no-update";

/// O primeiro posicional é o comando; o que vem depois só existe no `call` e no `daemon`. `--config` vale em
/// qualquer posição.
pub fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Cli> {
    let mut config = PathBuf::from("fxpilot.toml");
    let mut command = None;
    let mut rest = Vec::new();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        if arg == "--config" {
            config = args.next().map(PathBuf::from).unwrap_or(config);
        } else if command.is_none() {
            command = Some(arg);
        } else {
            rest.push(arg);
        }
    }
    let command = command.unwrap_or_else(|| "mcp".into());
    let daemon_flags = command == "daemon" && rest.iter().all(|a| a == DETACHED || a == NO_UPDATE);
    if command != "call" && !daemon_flags && !rest.is_empty() {
        bail!("argumento a mais depois de {command}: {}", rest.join(" "));
    }
    if command == "call" && rest.len() > 2 {
        bail!(
            "call aceita a tool e um único JSON, mas vieram {} argumentos depois dela. O shell pode ter quebrado o JSON \
             (o Windows PowerShell 5.1 remove as aspas): use @arquivo ou - (stdin)",
            rest.len() - 1
        );
    }
    Ok(Cli { config, command, rest })
}

/// Argumentos da tool: JSON direto, `@arquivo`, `-` (stdin) ou nada (`{}`). Precisa ser um objeto.
pub fn parse_input(arg: Option<&str>, stdin: impl Read) -> Result<JsonObject> {
    let text = match arg {
        None => return Ok(JsonObject::new()),
        Some("-") => std::io::read_to_string(stdin).context("não li o JSON do stdin")?,
        Some(a) => match a.strip_prefix('@') {
            Some(path) => std::fs::read_to_string(path).with_context(|| format!("não li {path} (o arquivo precisa ser UTF-8)"))?,
            None => a.to_string(),
        },
    };
    // O PowerShell 5.1 grava (e às vezes envia pelo pipe) UTF-8 com BOM.
    let text = text.trim_start_matches('\u{feff}');
    let value: Value = serde_json::from_str(text).map_err(|e| {
        anyhow!("os argumentos não são um JSON válido: {e}. No PowerShell, prefira @arquivo ou - (stdin): as aspas podem se perder")
    })?;
    match value {
        Value::Object(map) => Ok(map),
        _ => bail!("os argumentos precisam ser um objeto JSON, como {{\"target\":\"client\",\"action\":\"start\"}}"),
    }
}

/// Cliente MCP ligado, em memória, a um servidor novo deste mesmo processo.
async fn connect(cfg: Arc<Config>) -> Result<RunningService<RoleClient, ()>> {
    let server = Fxdev::new(cfg)?;
    let (server_io, client_io) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        match server.serve(server_io).await {
            Ok(service) => drop(service.waiting().await),
            Err(e) => eprintln!("fxpilot: servidor interno: {e}"),
        }
    });
    serve_client((), client_io).await.context("não liguei o cliente MCP interno")
}

/// Uma linha com o nome e os parâmetros (`*` = obrigatório) e a descrição embaixo.
fn describe(tool: &Tool) -> String {
    let required = tool.input_schema.get("required").and_then(Value::as_array);
    let params: Vec<String> = tool
        .input_schema
        .get("properties")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(name, _)| {
            let mandatory = required.is_some_and(|r| r.iter().any(|v| v == name));
            format!("{name}{}", if mandatory { "*" } else { "" })
        })
        .collect();
    let params = if params.is_empty() { String::new() } else { format!(" {{{}}}", params.join(", ")) };
    format!("{}{params}\n    {}", tool.name, tool.description.as_deref().unwrap_or_default())
}

/// Texto do resultado como está; imagem vira arquivo em `<dir>/screenshots/` e sai só o caminho.
fn render(dir: &Path, tool: &str, result: &CallToolResult) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for (i, block) in result.content.iter().enumerate() {
        match block {
            ContentBlock::Text(t) => out.push(t.text.clone()),
            ContentBlock::Image(image) => {
                let bytes = base64::engine::general_purpose::STANDARD.decode(&image.data).context("imagem em base64 inválido")?;
                let ext = if image.mime_type == "image/png" { "png" } else { "jpg" };
                let folder = dir.join("screenshots");
                std::fs::create_dir_all(&folder).with_context(|| format!("não criei {}", folder.display()))?;
                // O pid evita que duas chamadas no mesmo milissegundo se sobrescrevam.
                let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%3f");
                let path = folder.join(format!("{tool}-{stamp}-{}-{i}.{ext}", std::process::id()));
                std::fs::write(&path, bytes).with_context(|| format!("não gravei {}", path.display()))?;
                out.push(path.display().to_string());
            }
            other => out.push(serde_json::to_string(other)?),
        }
    }
    Ok(out)
}

/// `call [<tool> [<json>]]`. Devolve o código de saída: 1 se a tool devolveu erro.
pub async fn call(cfg: Arc<Config>, rest: &[String]) -> Result<i32> {
    let Some(tool) = rest.first() else {
        let client = connect(cfg).await?;
        for tool in client.list_all_tools().await? {
            writeln!(std::io::stdout(), "{}", describe(&tool))?;
        }
        return Ok(0);
    };
    // Antes de ligar tudo: um JSON errado não precisa de ambiente nenhum.
    let arguments = parse_input(rest.get(1).map(String::as_str), std::io::stdin().lock())?;
    let client = connect(cfg.clone()).await?;
    let result = client.call_tool(CallToolRequestParams::new(tool.clone()).with_arguments(arguments)).await;
    // O game_connect aplica o perfil leve neste processo, que vai sair antes de o FiveM fechar.
    if tool == "game_connect"
        && crate::profile::pending(&cfg)
        && let Err(e) = async { DaemonClient::new(cfg.clone())?.watch_profile().await }.await
    {
        eprintln!("fxpilot: o daemon não vai restaurar o perfil leve agora (ele o faz na próxima partida): {e:#}");
    }
    let result = result.with_context(|| format!("a tool {tool} não rodou (`call` sem argumentos lista as tools)"))?;
    let failed = result.is_error == Some(true);
    for text in render(&cfg.dir, tool, &result)? {
        if failed {
            eprintln!("{text}");
        } else {
            writeln!(std::io::stdout(), "{text}")?;
        }
    }
    Ok(if failed { 1 } else { 0 })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cli(args: &[&str]) -> Result<Cli> {
        parse_args(args.iter().map(|s| s.to_string()))
    }

    #[test]
    fn comandos_de_sempre() {
        assert_eq!(cli(&[]).unwrap().command, "mcp");
        for args in [["--config", "a.toml", "daemon"], ["daemon", "--config", "a.toml"]] {
            let c = cli(&args).unwrap();
            assert_eq!((c.command.as_str(), c.config, c.rest.len()), ("daemon", PathBuf::from("a.toml"), 0));
        }
        assert_eq!(cli(&["--version"]).unwrap().command, "--version");
        assert!(cli(&["ui", "sobra"]).is_err());
    }

    #[test]
    fn daemon_aceita_as_opcoes_do_atalho() {
        let c = cli(&["--config", "a.toml", "daemon", "--detached", "--no-update"]).unwrap();
        assert_eq!((c.command.as_str(), c.rest), ("daemon", vec![DETACHED.to_string(), NO_UPDATE.to_string()]));
        assert!(cli(&["daemon", "--detached", "--detached", "--no-update"]).is_ok());
        assert!(cli(&["daemon", "sobra"]).is_err());
        assert!(cli(&["daemon", "--detached", "sobra"]).is_err());
        assert!(cli(&["ui", "--detached"]).is_err());
    }

    #[test]
    fn call_separa_tool_e_json() {
        let json = r#"{"target":"client","action":"start"}"#;
        for args in [["--config", "a.toml", "call", "env_control", json], ["call", "--config", "a.toml", "env_control", json]] {
            let c = cli(&args).unwrap();
            assert_eq!((c.command.as_str(), c.config), ("call", PathBuf::from("a.toml")));
            assert_eq!(c.rest, ["env_control", json]);
        }
        // Um JSON que é igual a um comando continua sendo argumento.
        assert_eq!(cli(&["call", "game_lua", "daemon"]).unwrap().command, "call");
        // JSON quebrado em pedaços pelo shell.
        assert!(cli(&["call", "game_lua", "{code:", "1}"]).is_err());
    }

    #[test]
    fn le_os_argumentos_da_tool() {
        let none = std::io::empty;
        assert!(parse_input(None, none()).unwrap().is_empty());
        assert_eq!(parse_input(Some(r#"{"a":1}"#), none()).unwrap()["a"], 1);
        assert_eq!(parse_input(Some("-"), "\u{feff}{\"a\":\"ç\"}\r\n".as_bytes()).unwrap()["a"], "ç");
        let file = std::env::temp_dir().join(format!("fxpilot-args-{}.json", std::process::id()));
        std::fs::write(&file, "\u{feff}{\"b\":true}").unwrap();
        assert_eq!(parse_input(Some(&format!("@{}", file.display())), none()).unwrap()["b"], true);
        for bad in ["{bad", "[1]", "\"x\"", "", "@nao/existe.json"] {
            assert!(parse_input(Some(bad), none()).is_err(), "{bad}");
        }
    }

    fn config(name: &str) -> Arc<Config> {
        let dir = std::env::temp_dir().join(format!("fxpilot-cli-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let toml = format!(
            "[server]\ndir = '{d}'\nexe = 'FXServer.exe'\nargs = []\ncfg = 'server.cfg'\nendpoint = '127.0.0.1:1'\nbridge_dir = 'resources'\n[db]\n[client]\nexe = '{d}/FiveM.exe'\ndevtools = '127.0.0.1:1'\n[daemon]\nlisten = '127.0.0.1:1'\n",
            d = dir.display()
        );
        std::fs::write(dir.join("fxpilot.toml"), toml).unwrap();
        std::fs::write(dir.join("server.cfg"), "set rcon_password x\n").unwrap();
        Arc::new(Config::load(&dir.join("fxpilot.toml")).unwrap())
    }

    #[tokio::test]
    async fn lista_e_chama_tools_pelo_canal_em_memoria() {
        let cfg = config("duplex");
        let client = connect(cfg.clone()).await.unwrap();
        let tools = client.list_all_tools().await.unwrap();
        let control = describe(tools.iter().find(|t| t.name == "env_control").unwrap());
        assert!(control.starts_with("env_control {action*, target*}\n"), "{control}");
        let ok = client
            .call_tool(
                CallToolRequestParams::new("db_snapshots")
                    .with_arguments(serde_json::json!({ "env": "game" }).as_object().unwrap().clone()),
            )
            .await
            .unwrap();
        assert_ne!(ok.is_error, Some(true));
        assert!(render(&cfg.dir, "db_snapshots", &ok).unwrap()[0].contains("snapshots"));
        assert!(client.call_tool(CallToolRequestParams::new("nope")).await.is_err());
        for tool in ["game_state", "game_lua", "game_run", "game_screenshot", "game_connect", "logs"]
            .into_iter()
            .chain(tools.iter().map(|t| t.name.as_ref()).filter(|n| n.starts_with("nui_")))
        {
            let schema = &tools.iter().find(|t| t.name == tool).unwrap().input_schema;
            assert_eq!(schema["type"], "object", "{tool}");
            assert_eq!(schema["properties"]["player"]["enum"], serde_json::json!([1, 2, 3, 4]), "{tool}");
            assert!(!schema.get("required").is_some_and(|r| r.as_array().unwrap().contains(&"player".into())), "{tool}");
        }
        let run = serde_json::to_string(&tools.iter().find(|t| t.name == "game_run").unwrap().input_schema).unwrap();
        assert!(run.contains("nui_click") && run.matches(r#""enum":[1,2,3,4]"#).count() == 2, "{run}");
        assert_eq!(tools.len(), 25);
        // Player inválido é recusado antes de qualquer acesso ao game, com a mensagem.
        let bad = serde_json::json!({ "player": 5 }).as_object().unwrap().clone();
        let error = match client.call_tool(CallToolRequestParams::new("game_state").with_arguments(bad)).await {
            Ok(r) => serde_json::to_string(&r).unwrap(),
            Err(e) => e.to_string(),
        };
        assert!(error.contains("player inválido: 5"), "{error}");
        assert_eq!(call(cfg.clone(), &["db_snapshots".into(), r#"{"env":"game"}"#.into()]).await.unwrap(), 0);
        assert!(call(cfg, &["nope".into()]).await.is_err());
    }

    #[test]
    fn imagem_vira_arquivo() {
        let cfg = config("imagem");
        let result = CallToolResult::success(vec![ContentBlock::image("/9j/4A==", "image/jpeg")]);
        let out = render(&cfg.dir, "nui_screenshot", &result).unwrap();
        assert!(out[0].ends_with(".jpg"), "{out:?}");
        assert_eq!(std::fs::read(&out[0]).unwrap(), [0xff, 0xd8, 0xff, 0xe0]);
        assert!(Path::new(&out[0]).starts_with(cfg.dir.join("screenshots")));
    }
}
