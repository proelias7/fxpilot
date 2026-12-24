//! Abre o FiveM. Usado por `game_connect` e `env_control`.

use crate::config::Config;
use crate::players::Player;
use crate::shell::{self, Shortcut};
use crate::supervisor::port_open;
use anyhow::{Context, Result, bail};

/// O FiveM só aceita ser aberto pelo shell: iniciado como processo filho ele mostra
/// "This application should be launched directly from the shell" e sai. Por isso tudo passa pelo Explorer.
/// Devolve o resultado do perfil leve.
pub async fn open_client(cfg: &Config, player: Player) -> Result<String> {
    // A segunda instância só ganha uma porta de DevTools própria se a primeira já estiver com a dela.
    if player == Player::Two && !port_open(&cfg.devtools(Player::One)).await {
        bail!(
            "abra primeiro o player 1 (game_connect sem player) e só depois o player 2: a segunda instância só ganha \
             uma porta de DevTools própria quando a primeira já está aberta"
        );
    }
    // Perfil leve só nesta execução: o arquivo do usuário volta quando todos os FiveM fecharem.
    let light = crate::profile::apply(cfg);
    if cfg.client.light.enabled {
        crate::profile::restore_when_closed(cfg);
    }
    let target = match player {
        Player::One => format!("fivem://connect/{}", cfg.server.endpoint),
        Player::Two => create_shortcut(cfg).await?,
    };
    shell::open(&target).await.context("não abri o FiveM")?;
    Ok(light)
}

/// O `-cl2` só chega ao FiveM por um atalho aberto pelo Explorer. Devolve o caminho dele.
async fn create_shortcut(cfg: &Config) -> Result<String> {
    let lnk = cfg.dir.join("fxpilot-player2.lnk");
    let args = format!("-cl2 +connect {}", cfg.server.endpoint);
    shell::create(&Shortcut { lnk: &lnk, exe: &cfg.client.exe, args: &args, folder: None, minimized: false })
        .await
        .context("atalho do player 2")
}
