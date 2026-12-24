//! Auto-atualização pelo release mais novo do GitHub. Roda em segundo plano, nunca escreve no stdout
//! (é o protocolo MCP) e a versão baixada só vale na próxima vez que o fxpilot abrir.
//!
//! Contrato do release: o asset `fxpilot-manifest.json` traz a versão e o SHA-256 do zip e de cada executável.

use crate::config::Config;
use crate::proc::NoWindow;
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::process::Command;
use tokio::task::JoinHandle;

const RELEASES: &str = "https://github.com/proelias7/fxpilot/releases";
const MANIFEST: &str = "fxpilot-manifest.json";
const CORE_EXE: &str = "fxpilot.exe";
const UI_EXE: &str = "fxpilot-ui.exe";
/// Intervalo mínimo entre duas consultas ao release, em segundos.
const INTERVAL: u64 = 6 * 60 * 60;

/// Ligado pelo `daemon --no-update`.
static NO_UPDATE: AtomicBool = AtomicBool::new(false);

/// Desliga a atualização neste processo.
pub fn disable() {
    NO_UPDATE.store(true, Ordering::Relaxed);
}

/// Quem chamou pediu para não atualizar (variável de ambiente ou `--no-update`)?
pub fn opted_out() -> bool {
    NO_UPDATE.load(Ordering::Relaxed) || std::env::var_os("FXPILOT_NO_UPDATE").is_some()
}

/// Manifesto já validado do release (só sai de `parse_manifest`).
#[derive(Deserialize)]
pub struct Manifest {
    pub version: String,
    tag: String,
    archive: String,
    #[serde(rename = "archiveSHA")]
    archive_sha: String,
    files: BTreeMap<String, String>,
    #[serde(rename = "toolsSHA")]
    tools_sha: String,
}

/// Última consulta de cada instalação (chave: caminho normalizado do executável).
#[derive(Default, Serialize, Deserialize)]
struct State {
    #[serde(default)]
    checks: BTreeMap<String, u64>,
}

/// Dispara a verificação em segundo plano. Devolve None quando ela não se aplica a esta execução.
/// Quem encerra logo em seguida pode esperar o handle; os demais só o descartam.
pub fn spawn_check(cfg: &Config) -> Option<JoinHandle<()>> {
    // Guardado agora: depois da troca o executável em execução passa a se chamar *.old.
    let exe = running_exe();
    if disabled_reason(cfg, exe.as_deref()).is_some() {
        return None;
    }
    let exe = exe?;
    Some(tokio::spawn(async move {
        if let Err(e) = check(&exe).await {
            eprintln!("fxpilot: atualização automática falhou: {e:#}");
        }
    }))
}

/// Caminho real do executável em execução. Capturar na partida, antes de qualquer troca.
pub fn running_exe() -> Option<PathBuf> {
    std::env::current_exe().and_then(std::fs::canonicalize).ok()
}

/// Por que esta execução não se atualiza (texto em inglês: aparece na interface). None = pode atualizar.
pub fn disabled_reason(cfg: &Config, exe: Option<&Path>) -> Option<&'static str> {
    if !cfg!(windows) {
        return Some("updates are only available on Windows");
    }
    if opted_out() {
        return Some("disabled by the FXPILOT_NO_UPDATE environment variable or --no-update");
    }
    if !cfg.update.auto {
        return Some("disabled by [update] auto = false in fxpilot.toml");
    }
    let Some(exe) = exe else { return Some("could not locate the running executable") };
    if !skip_path(exe) {
        return None;
    }
    let path = normalize(exe);
    Some(if path.contains("/.fxmind/tools/fxpilot/") {
        "this install is managed by fxmind"
    } else if path.contains("/target/") {
        "this is a cargo build"
    } else {
        "the executable is not named fxpilot.exe"
    })
}

fn normalize(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").to_lowercase()
}

/// Build do cargo ou instalação gerenciada pelo fxmind (que atualiza o fxpilot por conta própria).
/// Um executável com outro nome também fica de fora: a troca não o atingiria.
fn skip_path(exe: &Path) -> bool {
    let path = normalize(exe);
    path.contains("/target/") || path.contains("/.fxmind/tools/fxpilot/") || !path.ends_with(&format!("/{CORE_EXE}"))
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Ainda dentro do intervalo? Um horário no futuro (relógio acertado para trás) não conta.
fn is_fresh(last: Option<u64>, now: u64) -> bool {
    last.is_some_and(|last| last <= now && now - last < INTERVAL)
}

fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    let mut parts = v.split('.').map(|p| p.bytes().all(|b| b.is_ascii_digit()).then(|| p.parse::<u64>().ok()).flatten());
    let version = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(version)
}

/// `candidate` é estritamente mais nova que `current`? Versão ilegível nunca é.
pub fn is_newer(candidate: &str, current: &str) -> bool {
    matches!((parse_version(candidate), parse_version(current)), (Some(a), Some(b)) if a > b)
}

fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn parse_manifest(text: &str) -> Result<Manifest> {
    let m: Manifest = serde_json::from_str(text).context("manifesto inválido")?;
    ensure!(parse_version(&m.version).is_some(), "versão inválida no manifesto: {}", m.version);
    ensure!(m.tag == format!("v{}", m.version), "tag do manifesto não bate com a versão: {}", m.tag);
    ensure!(m.archive == format!("fxpilot-v{}-windows-x64.zip", m.version), "nome de arquivo inesperado no manifesto: {}", m.archive);
    ensure!([CORE_EXE, UI_EXE].iter().all(|n| m.files.contains_key(*n)), "o manifesto não lista os dois executáveis");
    ensure!([&m.archive_sha, &m.tools_sha].into_iter().chain(m.files.values()).all(|s| is_sha(s)), "SHA-256 inválido no manifesto");
    Ok(m)
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn verify(path: &Path, expected: &str) -> Result<()> {
    let bytes = std::fs::read(path).with_context(|| format!("não li {}", path.display()))?;
    ensure!(sha256_hex(&bytes) == expected, "SHA-256 de {} não bate com o do manifesto", path.display());
    Ok(())
}

/// `<nome>.<sufixo>` ao lado do arquivo (fxpilot.exe -> fxpilot.exe.old).
fn suffixed(path: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(path);
    name.push(".");
    name.push(suffix);
    PathBuf::from(name)
}

/// Pasta do estado e dos downloads: %LOCALAPPDATA%\fxpilot ou, sem a variável, a do executável.
fn data_dir(exe_dir: &Path) -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map_or_else(|| exe_dir.to_path_buf(), |p| PathBuf::from(p).join("fxpilot"))
}

async fn check(exe: &Path) -> Result<()> {
    let exe_dir = exe.parent().context("executável sem pasta")?;
    let data = data_dir(exe_dir);
    std::fs::create_dir_all(&data).with_context(|| format!("não criei {}", data.display()))?;
    // MCP e daemon sobem quase juntos: só um mexe nos arquivos. O sistema solta a trava se o processo morrer.
    let lock = File::create(data.join("update.lock")).context("não criei a trava de atualização")?;
    if lock.try_lock().is_err() {
        return Ok(());
    }
    // Sobra da atualização anterior. Falha enquanto algum processo antigo ainda estiver aberto.
    for name in [CORE_EXE, UI_EXE] {
        let _ = std::fs::remove_file(suffixed(&exe_dir.join(name), "old"));
    }
    let state_path = data.join("update.json");
    let mut state: State = std::fs::read_to_string(&state_path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let key = normalize(exe);
    if is_fresh(state.checks.get(&key).copied(), now()) {
        return Ok(());
    }
    let result = update(exe).await;
    // Gravado só no fim: se o processo fechar no meio do download, a próxima partida tenta de novo.
    state.checks.insert(key, now());
    std::fs::write(&state_path, serde_json::to_string(&state)?).with_context(|| format!("não gravei {}", state_path.display()))?;
    result
}

async fn run(program: &str, cmd: &mut Command) -> Result<Vec<u8>> {
    // stdin nulo: o filho não pode consumir o protocolo MCP.
    let out = cmd.stdin(Stdio::null()).kill_on_drop(true).no_window().output().await.with_context(|| format!("não rodei o {program}"))?;
    if !out.status.success() {
        bail!("{program} falhou: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(out.stdout)
}

/// Consulta e valida o manifesto do release mais novo.
pub async fn fetch_latest() -> Result<Manifest> {
    let url = format!("{RELEASES}/latest/download/{MANIFEST}");
    let text = run("curl.exe", Command::new("curl.exe").args(["-fsSL", "--max-time", "20", &url])).await?;
    parse_manifest(&String::from_utf8_lossy(&text))
}

/// O fxpilot.exe em disco já é o do manifesto? (outra execução pode ter trocado os arquivos).
pub fn on_disk(manifest: &Manifest, exe: &Path) -> bool {
    exe.parent().is_some_and(|dir| verify(&dir.join(CORE_EXE), &manifest.files[CORE_EXE]).is_ok())
}

/// Espera a trava de atualização por até `max`; a atualização silenciosa de outro processo pode estar baixando.
pub async fn wait_lock(exe: &Path, max: Duration) -> Result<File> {
    let data = data_dir(exe.parent().context("executável sem pasta")?);
    std::fs::create_dir_all(&data).with_context(|| format!("não criei {}", data.display()))?;
    let lock = File::create(data.join("update.lock")).context("não criei a trava de atualização")?;
    let deadline = Instant::now() + max;
    while lock.try_lock().is_err() {
        ensure!(Instant::now() < deadline, "outra atualização está em andamento");
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(lock)
}

/// Baixa, confere e troca os executáveis pelos do manifesto. Quem chama segura a `update.lock`.
pub async fn download(manifest: &Manifest, exe: &Path) -> Result<()> {
    let exe_dir = exe.parent().context("executável sem pasta")?;
    let staging = data_dir(exe_dir).join("updates").join(&manifest.version);
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).with_context(|| format!("não criei {}", staging.display()))?;
    let result = install(manifest, exe_dir, &staging).await;
    let _ = std::fs::remove_dir_all(&staging);
    result?;
    eprintln!("fxpilot v{} instalado; vale na próxima vez que o fxpilot abrir", manifest.version);
    Ok(())
}

async fn update(exe: &Path) -> Result<()> {
    let manifest = fetch_latest().await?;
    // Outra execução já pode ter trocado os arquivos enquanto este processo (antigo) seguia aberto.
    if !is_newer(&manifest.version, env!("CARGO_PKG_VERSION")) || on_disk(&manifest, exe) {
        return Ok(());
    }
    download(&manifest, exe).await
}

/// Baixa o zip, confere os hashes e troca os executáveis.
async fn install(manifest: &Manifest, exe_dir: &Path, staging: &Path) -> Result<()> {
    let zip = staging.join(&manifest.archive);
    let url = format!("{RELEASES}/download/{}/{}", manifest.tag, manifest.archive);
    run("curl.exe", Command::new("curl.exe").args(["-fsSL", "--max-time", "300", "-o"]).arg(&zip).arg(&url)).await?;
    verify(&zip, &manifest.archive_sha)?;
    run("tar.exe", Command::new("tar.exe").arg("-xf").arg(&zip).arg("-C").arg(staging)).await?;

    let mut files = Vec::new();
    for name in [CORE_EXE, UI_EXE] {
        let new = find_file(staging, name).with_context(|| format!("o zip não trouxe o {name}"))?;
        verify(&new, &manifest.files[name])?;
        let target = exe_dir.join(name);
        // A interface só é atualizada onde já está instalada.
        if name == CORE_EXE || target.is_file() {
            files.push((new, target));
        }
    }
    swap(&files)
}

fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if let Some(found) = find_file(&path, name) {
                return Some(found);
            }
        } else if entry.file_name().eq_ignore_ascii_case(name) {
            return Some(path);
        }
    }
    None
}

/// Troca cada `destino` pelo arquivo `novo`, guardando o atual como `.old` (o Windows deixa renomear um
/// executável em uso). Ou troca todos ou nenhum.
fn swap(files: &[(PathBuf, PathBuf)]) -> Result<()> {
    let mut swapped = Vec::new();
    let result = files.iter().try_for_each(|(new, target)| swap_one(new, target).map(|()| swapped.push(target)));
    if result.is_err() {
        for target in swapped {
            let restored = std::fs::remove_file(target).and_then(|()| std::fs::rename(suffixed(target, "old"), target));
            if let Err(e) = restored {
                eprintln!("fxpilot: não restaurei {} (a versão anterior está em .old): {e}", target.display());
            }
        }
    }
    result
}

fn swap_one(new: &Path, target: &Path) -> Result<()> {
    let old = suffixed(target, "old");
    let part = suffixed(target, "new");
    if old.exists() {
        std::fs::remove_file(&old).with_context(|| format!("não apaguei {}", old.display()))?;
    }
    // Copia antes de renomear: o destino quase não fica ausente, e falta de espaço não o afeta.
    let result = std::fs::copy(new, &part).with_context(|| format!("não copiei para {}", part.display())).and_then(|_| {
        std::fs::rename(target, &old).with_context(|| format!("não renomeei {}", target.display()))?;
        std::fs::rename(&part, target).or_else(|e| {
            std::fs::rename(&old, target)?;
            Err(e).with_context(|| format!("não instalei {}", target.display()))
        })
    });
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn manifest() -> Value {
        let sha = "a".repeat(64);
        json!({
            "version": "1.2.3",
            "tag": "v1.2.3",
            "archive": "fxpilot-v1.2.3-windows-x64.zip",
            "archiveSHA": sha,
            "files": { "fxpilot.exe": sha, "fxpilot-ui.exe": sha },
            "tools": "fxpilot-tools.json",
            "toolsSHA": sha,
        })
    }

    #[test]
    fn compara_versoes_como_numeros() {
        assert!(is_newer("0.1.10", "0.1.9"));
        assert!(is_newer("0.10.0", "0.9.9"));
        assert!(is_newer("1.0.0", "0.99.99"));
        assert!(!is_newer("0.1.4", "0.1.4"));
        assert!(!is_newer("0.1.3", "0.1.4"));
        for bad in ["1.2", "1.2.3.4", "v1.2.3", "1.2.x", "1..3", "+1.2.3", "1.2.3-rc1", ""] {
            assert!(!is_newer(bad, "0.0.1"), "{bad}");
        }
    }

    #[test]
    fn aceita_o_manifesto_do_release() {
        let m = parse_manifest(&manifest().to_string()).unwrap();
        assert_eq!(m.version, "1.2.3");
        assert_eq!(m.files.len(), 2);
    }

    #[test]
    fn recusa_manifestos_ruins() {
        let sha = "a".repeat(64);
        let cases = [
            ("version", json!("1.2")),
            ("version", json!("../1.2.3")),
            ("tag", json!("v1.2.4")),
            ("archive", json!("../fxpilot-v1.2.3-windows-x64.zip")),
            ("archiveSHA", json!("A".repeat(64))),
            ("archiveSHA", json!("abc")),
            ("toolsSHA", json!("g".repeat(64))),
            ("files", json!({ "fxpilot.exe": sha })),
            ("files", json!({ "fxpilot.exe": sha, "fxpilot-ui.exe": "" })),
        ];
        for (field, value) in cases {
            let mut m = manifest();
            m[field] = value.clone();
            assert!(parse_manifest(&m.to_string()).is_err(), "{field} = {value}");
        }
        let mut m = manifest();
        m.as_object_mut().unwrap().remove("archiveSHA");
        assert!(parse_manifest(&m.to_string()).is_err());
        assert!(parse_manifest("<html>404</html>").is_err());
    }

    #[test]
    fn pula_build_do_cargo_e_instalacao_do_fxmind() {
        assert!(skip_path(Path::new(r"\\?\C:\dev\fxpilot\Target\release\fxpilot.exe")));
        assert!(skip_path(Path::new(r"C:\srv\.fxmind\tools\fxpilot\0.1.4\fxpilot.exe")));
        assert!(skip_path(Path::new("/srv/.FXMIND/tools/fxpilot/fxpilot.exe")));
        assert!(skip_path(Path::new(r"C:\apps\fxpilot-core.exe")));
        assert!(!skip_path(Path::new(r"\\?\C:\apps\fxpilot\FxPilot.exe")));
        assert!(!skip_path(Path::new(r"C:\targets\fxpilot.exe")));
    }

    #[test]
    fn sha256_em_hexadecimal_minusculo() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(is_sha(&sha256_hex(b"")));
    }

    #[test]
    fn respeita_o_intervalo_entre_consultas() {
        let now = 1_000_000;
        assert!(!is_fresh(None, now));
        assert!(is_fresh(Some(now), now));
        assert!(is_fresh(Some(now - INTERVAL + 1), now));
        assert!(!is_fresh(Some(now - INTERVAL), now));
        assert!(!is_fresh(Some(now + 60), now));
    }

    fn pasta(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fxpilot-update-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn troca_guardando_o_anterior() {
        let dir = pasta("troca");
        let (new, target) = (dir.join("novo"), dir.join(CORE_EXE));
        std::fs::write(&new, "v2").unwrap();
        std::fs::write(&target, "v1").unwrap();
        std::fs::write(suffixed(&target, "old"), "v0").unwrap();
        swap(&[(new, target.clone())]).unwrap();
        assert_eq!(read(&target), "v2");
        assert_eq!(read(&suffixed(&target, "old")), "v1");
        assert!(!suffixed(&target, "new").exists());
    }

    #[test]
    fn falha_no_segundo_arquivo_desfaz_o_primeiro() {
        let dir = pasta("desfaz");
        let (new, core, ui) = (dir.join("novo"), dir.join(CORE_EXE), dir.join(UI_EXE));
        std::fs::write(&new, "v2").unwrap();
        std::fs::write(&core, "v1").unwrap();
        std::fs::write(&ui, "v1").unwrap();
        assert!(swap(&[(new, core.clone()), (dir.join("nao-existe"), ui.clone())]).is_err());
        assert_eq!(read(&core), "v1");
        assert_eq!(read(&ui), "v1");
        assert!(!suffixed(&core, "old").exists());
    }
}
