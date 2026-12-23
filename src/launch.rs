//! Abre o FiveM. Usado por `game_connect` e `env_control`.

use crate::config::Config;
use crate::players::Player;
use crate::proc::NoWindow;
use crate::supervisor::port_open;
use anyhow::{Context, Result, bail};
use std::path::Path;
use tokio::process::Command;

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
    // O código de saída do Explorer não diz nada.
    Command::new("explorer.exe").arg(target).status().await.context("não abri o FiveM")?;
    Ok(light)
}

fn windows_path(path: &Path) -> String {
    path.display().to_string().replace('/', "\\")
}

/// O `-cl2` só chega ao FiveM por um atalho aberto pelo Explorer. Devolve o caminho dele.
async fn create_shortcut(cfg: &Config) -> Result<String> {
    let lnk = cfg.dir.join("fxpilot-player2.lnk");
    // Um atalho antigo faria uma falha passar por sucesso.
    let _ = std::fs::remove_file(&lnk);
    let script = shortcut_script(&windows_path(&lnk), &windows_path(&cfg.client.exe), &cfg.server.endpoint);
    let status = Command::new("powershell")
        .args(["-NoProfile", "-Command", &script])
        .no_window()
        .status()
        .await
        .context("não rodei o PowerShell para criar o atalho do player 2")?;
    if !status.success() || !lnk.is_file() {
        bail!("não criei o atalho do player 2 em {}", lnk.display());
    }
    Ok(windows_path(&lnk))
}

/// PowerShell que grava o atalho `FiveM.exe -cl2 +connect <endpoint>`. Os caminhos já vêm com `\`.
/// O COM não trata `[` e `]` como curinga.
fn shortcut_script(lnk: &str, exe: &str, endpoint: &str) -> String {
    let quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
    let folder = exe.rsplit_once('\\').map_or(".", |(folder, _)| folder);
    format!(
        "$ErrorActionPreference = 'Stop'; $s = (New-Object -ComObject WScript.Shell).CreateShortcut({}); \
         $s.TargetPath = {}; $s.Arguments = {}; $s.WorkingDirectory = {}; $s.Save()",
        quote(lnk),
        quote(exe),
        quote(&format!("-cl2 +connect {endpoint}")),
        quote(folder)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atalho_do_player_2_escapa_aspas_e_mantem_colchetes() {
        let script = shortcut_script(r"D:\[dev]\d'oc\fxpilot-player2.lnk", r"C:\Users\o'neil\FiveM\FiveM.exe", "127.0.0.1:30120");
        assert!(script.contains(r"CreateShortcut('D:\[dev]\d''oc\fxpilot-player2.lnk')"), "{script}");
        assert!(script.contains(r"$s.TargetPath = 'C:\Users\o''neil\FiveM\FiveM.exe'"), "{script}");
        assert!(script.contains("$s.Arguments = '-cl2 +connect 127.0.0.1:30120'"), "{script}");
        assert!(script.contains(r"$s.WorkingDirectory = 'C:\Users\o''neil\FiveM'"), "{script}");
        assert!(script.ends_with("$s.Save()"));
    }
}
