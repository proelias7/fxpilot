//! Abre programas pelo Explorer, com atalho quando precisam de argumentos. O processo nasce filho do
//! Explorer, fora do pacote do app que iniciou o MCP: a atualização ou o fechamento dele não o derruba.

use crate::proc::NoWindow;
use anyhow::{Context, Result, bail};
use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;

pub struct Shortcut<'a> {
    pub lnk: &'a Path,
    pub exe: &'a Path,
    pub args: &'a str,
    /// Diretório de trabalho; None = a pasta do executável.
    pub folder: Option<&'a Path>,
    pub minimized: bool,
}

fn windows_path(path: &Path) -> String {
    path.display().to_string().replace('/', "\\")
}

/// Grava o atalho. Devolve o caminho dele para o `open`.
pub async fn create(shortcut: &Shortcut<'_>) -> Result<String> {
    let lnk = shortcut.lnk;
    // Um atalho antigo faria uma falha passar por sucesso.
    let _ = std::fs::remove_file(lnk);
    let exe = windows_path(shortcut.exe);
    let folder = shortcut.folder.map_or_else(|| exe.rsplit_once('\\').map_or(".", |(folder, _)| folder).to_string(), windows_path);
    let script = shortcut_script(&windows_path(lnk), &exe, shortcut.args, &folder, shortcut.minimized);
    let status = Command::new("powershell")
        .args(["-NoProfile", "-Command", &script])
        // stdin e stdout são do protocolo MCP.
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .no_window()
        .status()
        .await
        .with_context(|| format!("não rodei o PowerShell para criar o atalho {}", lnk.display()))?;
    if !status.success() || !lnk.is_file() {
        bail!("não criei o atalho {}", lnk.display());
    }
    Ok(windows_path(lnk))
}

/// Entrega o alvo (atalho ou URL) ao Explorer. O código de saída dele não diz nada.
pub async fn open(target: &str) -> Result<()> {
    Command::new("explorer.exe").arg(target).status().await.context("não rodei o explorer.exe")?;
    Ok(())
}

/// PowerShell que grava o atalho. Os caminhos já vêm com `\`. O COM não trata `[` e `]` como curinga.
fn shortcut_script(lnk: &str, exe: &str, args: &str, folder: &str, minimized: bool) -> String {
    let quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
    // 7 = minimizada sem roubar o foco; 1 = normal.
    let style = if minimized { 7 } else { 1 };
    format!(
        "$ErrorActionPreference = 'Stop'; $s = (New-Object -ComObject WScript.Shell).CreateShortcut({}); \
         $s.TargetPath = {}; $s.Arguments = {}; $s.WorkingDirectory = {}; $s.WindowStyle = {style}; $s.Save()",
        quote(lnk),
        quote(exe),
        quote(args),
        quote(folder)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atalho_escapa_aspas_e_mantem_colchetes() {
        let script = shortcut_script(
            r"D:\[dev]\d'oc\fxpilot-player2.lnk",
            r"C:\Users\o'neil\FiveM\FiveM.exe",
            "-cl2 +connect 127.0.0.1:30120",
            r"C:\Users\o'neil\FiveM",
            false,
        );
        assert!(script.contains(r"CreateShortcut('D:\[dev]\d''oc\fxpilot-player2.lnk')"), "{script}");
        assert!(script.contains(r"$s.TargetPath = 'C:\Users\o''neil\FiveM\FiveM.exe'"), "{script}");
        assert!(script.contains("$s.Arguments = '-cl2 +connect 127.0.0.1:30120'"), "{script}");
        assert!(script.contains(r"$s.WorkingDirectory = 'C:\Users\o''neil\FiveM'"), "{script}");
        assert!(script.contains("$s.WindowStyle = 1;"), "{script}");
        assert!(script.ends_with("$s.Save()"));
    }

    #[test]
    fn atalho_minimizado_com_caminho_entre_aspas_nos_argumentos() {
        let args = r#"--config "D:\[dev]\d'oc e cia\fxpilot.toml" daemon --detached"#;
        let script = shortcut_script(r"D:\fx\fxpilot-daemon.lnk", r"D:\fx\fxpilot.exe", args, r"D:\fx", true);
        assert!(script.contains(r#"$s.Arguments = '--config "D:\[dev]\d''oc e cia\fxpilot.toml" daemon --detached';"#), "{script}");
        assert!(script.contains("$s.WindowStyle = 7;"), "{script}");
    }
}
