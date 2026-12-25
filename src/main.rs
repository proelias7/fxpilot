mod actions;
mod agents;
mod asks;
mod bridge;
mod cdp;
mod check;
mod city_map;
mod cli;
mod config;
mod daemon;
mod db;
mod drawing;
mod game;
mod idle;
mod launch;
mod logbuf;
mod mariadb;
mod mcp;
mod players;
mod proc;
mod profile;
mod resources;
mod shell;
mod sim;
mod supervisor;
mod ui;
mod update;
mod updater;

use anyhow::{Result, bail};
use std::sync::Arc;

/// fxpilot [--config <fxpilot.toml>] [mcp | daemon | install | db-editor | ui | check | version]
/// fxpilot [--config <fxpilot.toml>] daemon [--detached] [--no-update]
/// fxpilot [--config <fxpilot.toml>] call [<tool> [<json> | @arquivo | -]]
/// Sem comando: `mcp`. `call` roda uma tool do MCP pelo shell e sai (sem tool, lista as tools).
/// `version` (ou `--version`, `-V`) e `check` funcionam mesmo sem uma config válida.
#[tokio::main]
async fn main() -> Result<()> {
    let cli::Cli { config, command, rest } = cli::parse_args(std::env::args().skip(1))?;

    // Antes de tudo: a verificação de atualização mais abaixo já consulta o --no-update.
    if command == "daemon" {
        if rest.iter().any(|a| a == cli::NO_UPDATE) {
            update::disable();
        }
        if rest.iter().any(|a| a == cli::DETACHED) {
            daemon::detach_console();
        }
    }

    // Antes do Config::load: servem justamente para saber o que já existe na máquina.
    match command.as_str() {
        "version" | "--version" | "-V" => {
            println!("fxpilot {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        "check" => {
            let report = check::run(&config);
            println!("{}", serde_json::to_string_pretty(&report)?);
            std::process::exit(if report.ok { 0 } else { 1 });
        }
        _ => {}
    }

    let cfg = Arc::new(config::Config::load(&config)?);
    // Em segundo plano: não segura a partida e só escreve no stderr.
    let update = matches!(command.as_str(), "mcp" | "daemon" | "ui").then(|| update::spawn_check(&cfg)).flatten();
    match command.as_str() {
        // stdout é do protocolo MCP: nada mais pode escrever nele.
        "mcp" => mcp::serve(cfg).await,
        // Sem spawn_check: o processo sai logo e levaria o download junto.
        "call" => std::process::exit(cli::call(cfg, &rest).await?),
        "daemon" => daemon::run(cfg).await,
        "install" => {
            eprintln!("{}", bridge::Bridge::new(cfg)?.install().await?);
            Ok(())
        }
        "db-editor" => {
            eprintln!("{}", mariadb::open_editor(&cfg).await?);
            Ok(())
        }
        "ui" => {
            let opened = ui::open(&cfg).await.map(|msg| eprintln!("{msg}"));
            // Este processo sairia agora e levaria o download junto; a interface já está aberta.
            if let Some(update) = update {
                let _ = update.await;
            }
            opened
        }
        other => bail!("comando desconhecido: {other} (use mcp, call, daemon, install, db-editor, ui, check ou version)"),
    }
}
