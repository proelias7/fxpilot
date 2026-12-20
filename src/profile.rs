//! Perfil gráfico leve do FiveM, usado só na execução aberta pelo fxpilot. O `gta5_settings.xml` do
//! usuário é copiado para um backup antes de ser reescrito e devolvido quando o FiveM fecha.

use crate::config::Config;
use crate::proc::NoWindow;
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use tokio::time::sleep;

const BACKUP_NAME: &str = "gta5_settings.fxpilot-backup.xml";

/// Valores de qualidade mínima. Resolução e modo janela vêm da config.
const LOW: &[(&str, &str)] = &[
    ("TextureQuality", "0"),
    ("ShaderQuality", "0"),
    ("ShadowQuality", "0"),
    ("ReflectionQuality", "0"),
    ("ReflectionMSAA", "0"),
    ("SSAO", "0"),
    ("AnisotropicFiltering", "0"),
    ("MSAA", "0"),
    ("FXAA", "0"),
    ("GrassQuality", "0"),
    ("WaterQuality", "0"),
    ("ParticleQuality", "0"),
    ("PostFX", "0"),
    ("Tessellation", "0"),
    ("DoF", "false"),
    ("MotionBlurStrength", "0.0"),
    ("LodScale", "0.0"),
    ("PedLodBias", "0.0"),
    ("VehicleLodBias", "0.0"),
    ("CityDensity", "0.0"),
    ("PedVarietyMultiplier", "0.0"),
    ("VehicleVarietyMultiplier", "0.0"),
    ("Shadow_SoftShadows", "0"),
    ("UltraShadows_Enabled", "false"),
    ("Shadow_ParticleShadows", "false"),
    ("Shadow_LongShadows", "false"),
    ("VSync", "0"),
];

/// `%APPDATA%/CitizenFX/gta5_settings.xml`.
fn settings_path() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("CitizenFX").join("gta5_settings.xml"))
}

fn backup_path(file: &Path) -> PathBuf {
    file.with_file_name(BACKUP_NAME)
}

/// Troca o `value="..."` dos elementos `<Tag value="..."/>` que já existem; tags ausentes não são inseridas.
pub fn patch(xml: &str, values: &[(&str, String)]) -> String {
    let mut out = xml.to_string();
    for (tag, value) in values {
        let open = format!("<{tag}");
        let mut from = 0;
        while let Some(i) = out[from..].find(&open).map(|i| i + from) {
            let after = i + open.len();
            from = after;
            // Evita casar prefixos de outras tags (ex.: <MSAA vs <MSAAQuality).
            if !out[after..].starts_with(|c: char| c.is_whitespace()) {
                continue;
            }
            let Some(end) = out[after..].find('>').map(|e| e + after) else { break };
            let Some(v) = out[after..end].find("value=\"").map(|v| v + after + 7) else { continue };
            let Some(q) = out[v..end].find('"').map(|q| q + v) else { continue };
            out.replace_range(v..q, value);
            from = v + value.len();
        }
    }
    out
}

fn light_values(cfg: &Config) -> Vec<(&'static str, String)> {
    let mut v = vec![
        ("ScreenWidth", cfg.client.light.width.to_string()),
        ("ScreenHeight", cfg.client.light.height.to_string()),
        ("Windowed", "1".to_string()),
    ];
    v.extend(LOW.iter().map(|(k, val)| (*k, val.to_string())));
    v
}

/// Faz o backup (só se ainda não existe um) e grava o perfil leve. Devolve false se não há settings.
fn apply_at(file: &Path, values: &[(&str, String)]) -> Result<bool> {
    if !file.exists() {
        return Ok(false);
    }
    let backup = backup_path(file);
    // Backup existente = a execução leve anterior não foi restaurada; ele é o arquivo real do usuário.
    if !backup.exists() {
        std::fs::copy(file, &backup).with_context(|| format!("não fiz o backup de {}", file.display()))?;
    }
    let xml = std::fs::read_to_string(file)?;
    std::fs::write(file, patch(&xml, values))?;
    Ok(true)
}

/// Devolve o arquivo do usuário e apaga o backup. Idempotente.
fn restore_at(file: &Path) -> Result<bool> {
    let backup = backup_path(file);
    if !backup.exists() {
        return Ok(false);
    }
    std::fs::copy(&backup, file).with_context(|| format!("não restaurei {}", file.display()))?;
    std::fs::remove_file(&backup)?;
    Ok(true)
}

/// Aplica o perfil leve antes de abrir o FiveM. Erros só são registrados.
pub fn apply(cfg: &Config) {
    if !cfg.client.light.enabled {
        return;
    }
    let Some(file) = settings_path() else { return };
    match apply_at(&file, &light_values(cfg)) {
        Ok(true) => eprintln!("fxpilot: perfil gráfico leve aplicado em {}", file.display()),
        Ok(false) => eprintln!("fxpilot: {} não existe, perfil leve ignorado", file.display()),
        Err(e) => eprintln!("fxpilot: perfil leve falhou: {e:#}"),
    }
}

/// Restaura as configurações do usuário, se houver backup.
pub fn restore() {
    let Some(file) = settings_path() else { return };
    match restore_at(&file) {
        Ok(true) => eprintln!("fxpilot: configurações gráficas do usuário restauradas"),
        Ok(false) => {}
        Err(e) => eprintln!("fxpilot: restauração das configurações falhou: {e:#}"),
    }
}

/// Algum processo do FiveM (FiveM.exe, FiveM_bXXXX_GTAProcess.exe...) está de pé? None se não deu para saber.
pub async fn fivem_running() -> Option<bool> {
    let out = Command::new("tasklist").args(["/FO", "CSV", "/NH"]).no_window().output().await.ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_lowercase().lines().any(|l| l.trim_start_matches('"').starts_with("fivem")))
}

/// Restaura na partida do daemon, caso uma queda tenha deixado o backup para trás.
pub async fn restore_if_closed() {
    if fivem_running().await == Some(false) {
        restore();
    }
}

/// Espera o FiveM abrir e fechar e só então restaura: ele pode regravar o arquivo ao sair.
pub fn restore_when_closed() {
    tokio::spawn(async move {
        // Até 3 min para o processo aparecer; se nunca aparecer, a abertura falhou.
        let mut seen = false;
        for _ in 0..60 {
            if fivem_running().await == Some(true) {
                seen = true;
                break;
            }
            sleep(Duration::from_secs(3)).await;
        }
        if seen {
            while fivem_running().await != Some(false) {
                sleep(Duration::from_secs(3)).await;
            }
            // Folga para o FiveM terminar de gravar.
            sleep(Duration::from_secs(2)).await;
        } else if fivem_running().await.is_none() {
            return;
        }
        restore();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const XML: &str = "<Settings><graphics><TextureQuality value=\"2\"/><MSAA value=\"4\"/><MSAAQuality value=\"3\"/></graphics>\
        <video><ScreenWidth value=\"1920\"/><Windowed value=\"0\"/><DoF value=\"true\" /></video></Settings>";

    fn pares(v: &[(&'static str, &str)]) -> Vec<(&'static str, String)> {
        v.iter().map(|(k, x)| (*k, x.to_string())).collect()
    }

    #[test]
    fn troca_valores_existentes() {
        let out = patch(XML, &pares(&[("TextureQuality", "0"), ("ScreenWidth", "1280"), ("DoF", "false")]));
        assert!(out.contains("<TextureQuality value=\"0\"/>"));
        assert!(out.contains("<ScreenWidth value=\"1280\"/>"));
        assert!(out.contains("<DoF value=\"false\" />"));
        assert!(out.contains("<Windowed value=\"0\"/>"));
    }

    #[test]
    fn nao_insere_tags_ausentes() {
        let out = patch(XML, &pares(&[("VSync", "0")]));
        assert_eq!(out, XML);
    }

    #[test]
    fn nao_confunde_prefixos_de_tags() {
        let out = patch(XML, &pares(&[("MSAA", "0")]));
        assert!(out.contains("<MSAA value=\"0\"/>"));
        assert!(out.contains("<MSAAQuality value=\"3\"/>"));
    }

    #[test]
    fn aplica_e_restaura_sem_perder_o_original() {
        let dir = std::env::temp_dir().join(format!("fxpilot-profile-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("gta5_settings.xml");
        let vals = pares(&[("TextureQuality", "0"), ("ScreenWidth", "1280")]);

        // Sem arquivo: nada a fazer.
        assert!(!apply_at(&file, &vals).unwrap());

        std::fs::write(&file, XML).unwrap();
        assert!(apply_at(&file, &vals).unwrap());
        assert!(std::fs::read_to_string(&file).unwrap().contains("<ScreenWidth value=\"1280\"/>"));
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), XML);

        // Aplicar de novo (backup pendente) não sobrescreve o backup com o arquivo leve.
        assert!(apply_at(&file, &vals).unwrap());
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), XML);

        assert!(restore_at(&file).unwrap());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), XML);
        assert!(!backup_path(&file).exists());
        // Idempotente.
        assert!(!restore_at(&file).unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }
}
