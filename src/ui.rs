//! Abre a interface do fxpilot (`fxpilot-ui.exe`, app Tauri em `ui/`) e confirma que a janela subiu.

use crate::config::Config;
use crate::proc::{NoWindow, process_running};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

const UI_EXE: &str = "fxpilot-ui.exe";
const UI_PROCESS: &str = "fxpilot-ui";
/// Onde o build do Tauri deixa o executável, a partir da raiz do repositório.
const UI_BUILD_DIR: &[&str] = &["ui", "src-tauri", "target", "release"];

/// Candidatos em ordem de prioridade: ao lado do executável (zip de release), depois o build do repositório
/// subindo a partir de cada pasta dada.
pub fn candidates(exe_dir: Option<&Path>, start_dirs: &[&Path]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut push = |p: PathBuf| {
        if !out.contains(&p) {
            out.push(p);
        }
    };
    if let Some(dir) = exe_dir {
        push(dir.join(UI_EXE));
    }
    for start in exe_dir.iter().chain(start_dirs.iter()) {
        for dir in start.ancestors() {
            push(UI_BUILD_DIR.iter().fold(dir.to_path_buf(), |p, part| p.join(part)).join(UI_EXE));
        }
    }
    out
}

/// Primeiro candidato que existe, ou o erro com todos os caminhos tentados.
pub fn find(cfg: &Config) -> Result<PathBuf> {
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    let list = candidates(exe_dir.as_deref(), &[cfg.dir.as_path()]);
    if let Some(found) = list.iter().find(|p| p.is_file()) {
        return Ok(found.clone());
    }
    let tried: Vec<String> = list.iter().map(|p| p.display().to_string()).collect();
    bail!("não achei o {UI_EXE}. Caminhos tentados: {}", tried.join("; "))
}

/// Abre a interface (se já não estiver aberta) e só devolve ok depois de ver o processo de pé.
pub async fn open(cfg: &Config) -> Result<Value> {
    if process_running(UI_PROCESS).await == Some(true) {
        return Ok(json!({ "ok": true, "already_running": true }));
    }
    let exe = find(cfg)?;
    // Start-Process não repassa os handles herdados (mesmo motivo do daemon) e deixa a janela
    // viva depois que o MCP encerra. O PowerShell passa o ambiente adiante, então FXPILOT_CONFIG chega à UI.
    let quote = |p: &Path| format!("'{}'", p.display().to_string().replace('\'', "''"));
    let script = format!(
        "(Start-Process -FilePath {} -WorkingDirectory {} -PassThru).Id",
        quote(&exe),
        quote(exe.parent().unwrap_or(Path::new(".")))
    );
    let out = Command::new("powershell")
        .args(["-NoProfile", "-Command", &script])
        .env("FXPILOT_CONFIG", &cfg.path)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .no_window()
        .output()
        .await
        .context("não iniciei a interface do fxpilot")?;
    let pid = String::from_utf8_lossy(&out.stdout).trim().parse::<u32>().ok();
    // A janela do Tauri leva um instante para aparecer na lista de processos.
    for _ in 0..30 {
        if process_running(UI_PROCESS).await == Some(true) {
            return Ok(json!({ "ok": true, "already_running": false, "pid": pid, "path": exe }));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    bail!("a interface do fxpilot não abriu: {} não apareceu entre os processos em 15 s", exe.display())
}

/// Abre a interface junto com o jogo, se `client.open_ui` deixar. Devolve `disabled`, `already_open`,
/// `opened` ou `failed: motivo`. Nunca é erro: sem a interface o jogo abre do mesmo jeito.
pub async fn open_with_game(cfg: &Config) -> String {
    if !cfg.client.open_ui {
        return "disabled".into();
    }
    match open(cfg).await {
        Ok(v) if v["already_running"] == true => "already_open".into(),
        Ok(_) => "opened".into(),
        Err(e) => {
            eprintln!("fxpilot: a interface não abriu: {e:#}");
            format!("failed: {e:#}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordem_dos_candidatos() {
        let exe = Path::new("/a/b");
        let cfg = Path::new("/x/y/proj");
        let list = candidates(Some(exe), &[cfg]);
        assert_eq!(list[0], exe.join(UI_EXE));
        assert!(list.contains(&PathBuf::from("/a/ui/src-tauri/target/release/fxpilot-ui.exe")));
        assert!(list.contains(&PathBuf::from("/x/y/ui/src-tauri/target/release/fxpilot-ui.exe")));
        // A busca a partir do exe vem antes da busca a partir da config.
        let i_exe = list.iter().position(|p| p == &PathBuf::from("/a/b/ui/src-tauri/target/release/fxpilot-ui.exe"));
        let i_cfg = list.iter().position(|p| p == &PathBuf::from("/x/y/proj/ui/src-tauri/target/release/fxpilot-ui.exe"));
        assert!(i_exe < i_cfg);
    }

    #[test]
    fn sem_duplicatas_nem_exe_dir() {
        let d = Path::new("/a");
        let list = candidates(Some(d), &[d]);
        let mut sorted = list.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), list.len());
        assert!(!candidates(None, &[]).iter().any(|_| true));
    }
}
