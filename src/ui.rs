//! Abre a interface do fxpilot (`fxpilot-ui.exe`, app Tauri em `ui/`) e confirma que a janela subiu.

use crate::config::Config;
use crate::proc::NoWindow;
use crate::shell::{self, Shortcut};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

const UI_EXE: &str = "fxpilot-ui.exe";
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

/// PowerShell que abre a interface e imprime o PID. O 5.1 trata `[` e `]` como curinga no
/// `-WorkingDirectory` (não no `-FilePath`), por isso só a pasta é escapada.
fn start_script(exe: &str, folder: &str) -> String {
    let quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
    format!(
        "$ErrorActionPreference = 'Stop'; (Start-Process -FilePath {} \
         -WorkingDirectory ([Management.Automation.WildcardPattern]::Escape({})) -PassThru).Id",
        quote(exe),
        quote(folder)
    )
}

/// Pelo Explorer, para a janela sobreviver à atualização do app que iniciou o MCP. A config vai por
/// argumento porque o ambiente não passa por ele.
async fn open_by_shell(cfg: &Config, exe: &Path) -> Result<()> {
    let lnk = cfg.dir.join("fxpilot-ui.lnk");
    let args = format!("--config \"{}\"", cfg.path.display());
    let target = shell::create(&Shortcut { lnk: &lnk, exe, args: &args, folder: None, minimized: false }).await?;
    shell::open(&target).await?;
    if !appeared().await {
        bail!("a janela não apareceu em 15 s");
    }
    Ok(())
}

/// A janela da interface está aberta? Pela janela e não pelo processo: as telas do simulador são do mesmo
/// executável (`fxpilot-ui --screens`).
#[cfg(windows)]
fn is_open() -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> *mut std::ffi::c_void;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    // A classe que o Tauri dá às janelas e o título da principal (ui/src-tauri/tauri.conf.json).
    let (class, title) = (wide("Tauri Window"), wide("fxpilot"));
    // SAFETY: dois textos terminados em zero, vivos durante a chamada.
    !unsafe { FindWindowW(class.as_ptr(), title.as_ptr()) }.is_null()
}

#[cfg(not(windows))]
fn is_open() -> bool {
    false
}

/// A janela do Tauri leva um instante para aparecer.
async fn appeared() -> bool {
    for _ in 0..30 {
        if is_open() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    false
}

/// Abre a interface (se já não estiver aberta) e só devolve ok depois de ver a janela dela.
pub async fn open(cfg: &Config) -> Result<Value> {
    if is_open() {
        return Ok(json!({ "ok": true, "already_running": true }));
    }
    let exe = find(cfg)?;
    match open_by_shell(cfg, &exe).await {
        Ok(()) => return Ok(json!({ "ok": true, "already_running": false, "path": exe })),
        Err(e) => eprintln!("fxpilot: não abri a interface pelo Explorer ({e:#}); abrindo como processo filho"),
    }
    // Pode ter aparecido depois do prazo: não abre uma segunda.
    if is_open() {
        return Ok(json!({ "ok": true, "already_running": false, "path": exe }));
    }
    // Start-Process não repassa os handles herdados (mesmo motivo do daemon) e deixa a janela
    // viva depois que o MCP encerra. O PowerShell passa o ambiente adiante, então FXPILOT_CONFIG chega à UI.
    let script = start_script(&exe.display().to_string(), &exe.parent().unwrap_or(Path::new(".")).display().to_string());
    let out = Command::new("powershell")
        .args(["-NoProfile", "-Command", &script])
        .env("FXPILOT_CONFIG", &cfg.path)
        .stdin(std::process::Stdio::null())
        .no_window()
        .output()
        .await
        .context("não iniciei a interface do fxpilot")?;
    if !out.status.success() {
        bail!("a interface do fxpilot não abriu: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    let pid = String::from_utf8_lossy(&out.stdout).trim().parse::<u32>().ok();
    if appeared().await {
        return Ok(json!({ "ok": true, "already_running": false, "pid": pid, "path": exe }));
    }
    bail!("a interface do fxpilot não abriu: a janela de {} não apareceu em 15 s", exe.display())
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
    fn script_de_abertura_escapa_aspas_e_curingas_da_pasta() {
        let script = start_script(r"F:\[FIVEM]\d'oc\fxpilot-ui.exe", r"F:\[FIVEM]\d'oc");
        assert!(script.contains(r"-FilePath 'F:\[FIVEM]\d''oc\fxpilot-ui.exe'"), "{script}");
        assert!(script.contains(r"-WorkingDirectory ([Management.Automation.WildcardPattern]::Escape('F:\[FIVEM]\d''oc'))"), "{script}");
        assert!(script.ends_with("-PassThru).Id"), "{script}");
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
