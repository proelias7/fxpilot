mod bridge;
mod cdp;
mod check;
mod config;
mod daemon;
mod db;
mod game;
mod logbuf;
mod mariadb;
mod mcp;
mod proc;
mod profile;
mod supervisor;
mod ui;

use anyhow::{Result, bail};
use std::path::PathBuf;
use std::sync::Arc;

/// fxpilot [--config <fxpilot.toml>] [mcp | daemon | install | db-editor | ui | check | version]
/// `version` (ou `--version`, `-V`) e `check` funcionam mesmo sem uma config válida.
#[tokio::main]
async fn main() -> Result<()> {
    let mut config = PathBuf::from("fxpilot.toml");
    let mut command = String::from("mcp");
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--config" => config = args.next().map(PathBuf::from).unwrap_or(config),
            _ => command = arg,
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
    match command.as_str() {
        // stdout é do protocolo MCP: nada mais pode escrever nele.
        "mcp" => mcp::serve(cfg).await,
        "daemon" => daemon::run(cfg).await,
        "install" => {
            eprintln!("{}", game::Game::new(cfg)?.bridge.install().await?);
            Ok(())
        }
        "db-editor" => {
            eprintln!("{}", mariadb::open_editor(&cfg).await?);
            Ok(())
        }
        "ui" => {
            eprintln!("{}", ui::open(&cfg).await?);
            Ok(())
        }
        other => bail!("comando desconhecido: {other} (use mcp, daemon, install, db-editor, ui, check ou version)"),
    }
}
