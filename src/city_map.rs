//! O mapa desenhado de Los Santos, fundo da planta do simulador na interface.
//! Os quadros não vêm no fxpilot (a arte é da Rockstar): cada um é baixado no primeiro uso e fica em
//! `~/.fxpilot/map`. Sem internet a planta continua funcionando, só que sem o fundo.

use crate::agents::home_dir;
use crate::proc::NoWindow;
use anyhow::{Context, Result, bail, ensure};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use tokio::process::Command;

/// Commit fixo: a posição dos quadros em relação ao mundo (sim/src/page/plan.js) vale para esta versão.
const COMMIT: &str = "e14aeaa9e32a99f69c6235ff491a27e923f340a7";
const SOURCE: &str = "https://raw.githubusercontent.com/VIRUXE/gtav-map-tiles";
const MAX_ZOOM: u32 = 5;
const CURL: &str = if cfg!(windows) { "curl.exe" } else { "curl" };

/// Um quadro de 256x256 em WebP, do disco ou baixado agora.
pub async fn tile(zoom: u32, x: u32, y: u32) -> Result<Vec<u8>> {
    let root = home_dir().context("não achei a pasta do usuário")?.join(".fxpilot").join("map").join(COMMIT);
    let path = path_of(&root, zoom, x, y)?;
    if let Ok(bytes) = std::fs::read(&path)
        && is_webp(&bytes)
    {
        return Ok(bytes);
    }
    let url = format!("{SOURCE}/{COMMIT}/atlas/{zoom}/{x}-{y}.webp");
    let out = Command::new(CURL)
        .args(["-fsSL", "--max-time", "20", &url])
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .no_window()
        .output()
        .await
        .with_context(|| format!("não rodei o {CURL}"))?;
    if !out.status.success() || !is_webp(&out.stdout) {
        bail!("não baixei o mapa: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    save(&path, &out.stdout)?;
    Ok(out.stdout)
}

fn path_of(root: &Path, zoom: u32, x: u32, y: u32) -> Result<PathBuf> {
    ensure!(zoom <= MAX_ZOOM && x < 1 << zoom && y < 1 << zoom, "o mapa não tem o quadro {zoom}/{x}-{y}");
    Ok(root.join(zoom.to_string()).join(format!("{x}-{y}.webp")))
}

fn is_webp(bytes: &[u8]) -> bool {
    bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
}

/// Gravado ao lado e renomeado: outra leitura nunca vê meio arquivo.
fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let dir = path.parent().context("quadro sem pasta")?;
    std::fs::create_dir_all(dir)?;
    let part = path.with_extension(format!("{}-{}.part", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&part, bytes)?;
    std::fs::rename(&part, path).with_context(|| format!("não gravei {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn so_aceita_quadros_que_existem() {
        let root = Path::new("map");
        assert_eq!(path_of(root, 5, 16, 20).unwrap(), root.join("5").join("16-20.webp"));
        assert!(path_of(root, 0, 0, 0).is_ok());
        for (zoom, x, y) in [(0, 1, 0), (5, 32, 0), (3, 0, 8), (6, 0, 0), (40, 0, 0)] {
            assert!(path_of(root, zoom, x, y).is_err(), "{zoom}/{x}-{y}");
        }
    }

    #[test]
    fn reconhece_webp() {
        assert!(is_webp(b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(!is_webp(b"<html>erro</html>"));
        assert!(!is_webp(b""));
    }
}
