//! Perfil gráfico leve do FiveM, usado só na execução aberta pelo fxpilot. O `gta5_settings.xml` do
//! usuário é copiado para um backup antes de ser reescrito e devolvido quando o FiveM fecha.

use crate::config::Config;
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};
use std::time::Duration;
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

const ABSENT_MARKER: &str = "gta5_settings.fxpilot-absent";
const OFF_SUFFIX: &str = ".fxpilot-off";

/// `%APPDATA%/CitizenFX/gta5_settings.xml`.
fn settings_path() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("CitizenFX").join("gta5_settings.xml"))
}

/// `%USERPROFILE%/Documents/Rockstar Games/GTA V/settings.xml`, usado como base se o do FiveM não existe.
fn rockstar_settings_path() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(|a| PathBuf::from(a).join("Documents").join("Rockstar Games").join("GTA V").join("settings.xml"))
}

fn backup_path(file: &Path) -> PathBuf {
    file.with_file_name(BACKUP_NAME)
}

/// Marcador de que o arquivo não existia e foi criado pelo fxpilot (no restore ele é apagado).
fn absent_path(file: &Path) -> PathBuf {
    file.with_file_name(ABSENT_MARKER)
}

/// Elemento pai onde cada tag mora no settings do GTA.
fn parent_of(tag: &str) -> &'static str {
    if matches!(tag, "ScreenWidth" | "ScreenHeight" | "Windowed") { "video" } else { "graphics" }
}

/// Arquivo mínimo válido, só com os blocos que o perfil preenche.
const MINIMAL_XML: &str =
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Settings>\n<graphics>\n</graphics>\n<video>\n</video>\n</Settings>\n";

/// Troca o `value="..."` dos elementos `<Tag value="..."/>`; tag ausente é inserida no fim do `<video>`/`<graphics>`
/// (se esse elemento existir).
pub fn patch(xml: &str, values: &[(&str, String)]) -> String {
    let mut out = xml.to_string();
    for (tag, value) in values {
        let open = format!("<{tag}");
        let mut from = 0;
        let mut found = false;
        while let Some(i) = out[from..].find(&open).map(|i| i + from) {
            let after = i + open.len();
            from = after;
            // Evita casar prefixos de outras tags (ex.: <MSAA vs <MSAAQuality).
            if !out[after..].starts_with(|c: char| c.is_whitespace()) {
                continue;
            }
            found = true;
            let Some(end) = out[after..].find('>').map(|e| e + after) else { break };
            let Some(v) = out[after..end].find("value=\"").map(|v| v + after + 7) else { continue };
            let Some(q) = out[v..end].find('"').map(|q| q + v) else { continue };
            out.replace_range(v..q, value);
            from = v + value.len();
        }
        if !found {
            let close = format!("</{}>", parent_of(tag));
            if let Some(at) = out.find(&close) {
                out.insert_str(at, &format!("<{tag} value=\"{value}\"/>\n"));
            }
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

#[derive(Debug, PartialEq)]
enum Applied {
    /// Reescreveu o arquivo do usuário (com backup).
    Patched,
    /// O arquivo não existia e foi criado.
    Created,
}

/// Faz o backup (só se ainda não existe um) e grava o perfil leve. Sem arquivo, cria um a partir de `base`
/// (settings do GTA) ou do mínimo, deixando um marcador para o restore apagá-lo.
fn apply_at(file: &Path, base: Option<&Path>, values: &[(&str, String)]) -> Result<Applied> {
    let backup = backup_path(file);
    let absent = absent_path(file);
    if file.exists() {
        // Marcador existente = o arquivo atual é o que o fxpilot criou, não há nada do usuário a salvar.
        // Backup existente = a execução leve anterior não foi restaurada; ele é o arquivo real do usuário.
        if !absent.exists() && !backup.exists() {
            std::fs::copy(file, &backup).with_context(|| format!("não fiz o backup de {}", file.display()))?;
        }
        let xml = std::fs::read_to_string(file)?;
        std::fs::write(file, patch(&xml, values))?;
        return Ok(if absent.exists() { Applied::Created } else { Applied::Patched });
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let xml = base.and_then(|b| std::fs::read_to_string(b).ok()).unwrap_or_else(|| MINIMAL_XML.to_string());
    std::fs::write(&absent, "o gta5_settings.xml não existia; o fxpilot o criou e o apaga ao restaurar\n")?;
    std::fs::write(file, patch(&xml, values))?;
    Ok(Applied::Created)
}

/// Devolve o arquivo do usuário (ou apaga o criado pelo fxpilot) e remove o backup/marcador. Idempotente.
fn restore_at(file: &Path) -> Result<bool> {
    let backup = backup_path(file);
    let absent = absent_path(file);
    if absent.exists() {
        if file.exists() {
            std::fs::remove_file(file).with_context(|| format!("não apaguei {}", file.display()))?;
        }
        std::fs::remove_file(&absent)?;
        return Ok(true);
    }
    if !backup.exists() {
        return Ok(false);
    }
    std::fs::copy(&backup, file).with_context(|| format!("não restaurei {}", file.display()))?;
    std::fs::remove_file(&backup)?;
    Ok(true)
}

/// Pasta de plugins do FiveM: `<pasta do client.exe>/FiveM.app/plugins`, ou `%LOCALAPPDATA%/FiveM/FiveM.app/plugins`.
fn plugins_dir(cfg: &Config) -> Option<PathBuf> {
    let from_exe = cfg.client.exe.parent().map(|p| p.join("FiveM.app").join("plugins")).filter(|p| p.is_dir());
    from_exe.or_else(|| std::env::var_os("LOCALAPPDATA").map(|l| PathBuf::from(l).join("FiveM").join("FiveM.app").join("plugins")))
}

/// DLLs do ReShade a desativar: as com "reshade" no nome e, havendo ReShade.ini ou reshade-shaders na pasta,
/// também dxgi.dll/d3d11.dll (os nomes sob os quais o ReShade costuma ser instalado). Conservador: nada além disso.
fn select_reshade_dlls(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let files: Vec<(String, PathBuf, bool)> =
        entries.flatten().map(|e| (e.file_name().to_string_lossy().to_lowercase(), e.path(), e.path().is_dir())).collect();
    let has_reshade = files.iter().any(|(n, _, is_dir)| (!is_dir && n == "reshade.ini") || (*is_dir && n == "reshade-shaders"));
    let mut out: Vec<PathBuf> = files
        .into_iter()
        .filter(|(n, _, is_dir)| {
            !is_dir && n.ends_with(".dll") && (n.contains("reshade") || (has_reshade && matches!(n.as_str(), "dxgi.dll" | "d3d11.dll")))
        })
        .map(|(_, p, _)| p)
        .collect();
    out.sort();
    out
}

fn off_name(p: &Path) -> PathBuf {
    let mut n = p.file_name().unwrap_or_default().to_os_string();
    n.push(OFF_SUFFIX);
    p.with_file_name(n)
}

/// Renomeia as DLLs do ReShade para `<nome>.fxpilot-off`. Devolve quantas.
fn disable_reshade_at(dir: &Path) -> Result<usize> {
    let mut n = 0;
    for dll in select_reshade_dlls(dir) {
        let off = off_name(&dll);
        // Sobra de uma execução anterior: o .fxpilot-off já guarda a DLL do usuário; só tira a cópia.
        if off.exists() {
            std::fs::remove_file(&dll)?;
        } else {
            std::fs::rename(&dll, &off).with_context(|| format!("não desativei {}", dll.display()))?;
        }
        n += 1;
    }
    Ok(n)
}

/// Devolve o nome original das DLLs `*.fxpilot-off`. Idempotente.
fn restore_reshade_at(dir: &Path) -> Result<usize> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Ok(0) };
    let mut n = 0;
    for e in entries.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        let Some(orig) = name.strip_suffix(OFF_SUFFIX) else { continue };
        if !orig.to_lowercase().ends_with(".dll") {
            continue;
        }
        let target = path.with_file_name(orig);
        if target.exists() {
            continue;
        }
        std::fs::rename(&path, &target).with_context(|| format!("não reativei {}", target.display()))?;
        n += 1;
    }
    Ok(n)
}

/// Aplica o perfil leve antes de abrir o FiveM. Erros só são registrados; o texto devolvido vai para o agente:
/// `disabled`, `applied`, `created` ou `failed: motivo` (mais o ReShade desativado, se for o caso).
pub fn apply(cfg: &Config) -> String {
    if !cfg.client.light.enabled {
        return "disabled".into();
    }
    let Some(file) = settings_path() else {
        eprintln!("fxpilot: APPDATA indefinido, perfil leve ignorado");
        return "failed: APPDATA indefinido".into();
    };
    let base = rockstar_settings_path();
    let mut status = match apply_at(&file, base.as_deref(), &light_values(cfg)) {
        Ok(Applied::Patched) => {
            eprintln!("fxpilot: perfil gráfico leve aplicado em {}", file.display());
            "applied".to_string()
        }
        Ok(Applied::Created) => {
            eprintln!("fxpilot: {} não existia, criado com o perfil leve", file.display());
            "created".to_string()
        }
        Err(e) => {
            eprintln!("fxpilot: perfil leve falhou: {e:#}");
            return format!("failed: {e:#}");
        }
    };
    if cfg.client.light.disable_reshade
        && let Some(dir) = plugins_dir(cfg)
    {
        match disable_reshade_at(&dir) {
            Ok(0) => {}
            Ok(n) => {
                eprintln!("fxpilot: ReShade desativado ({n} dll em {})", dir.display());
                status.push_str(&format!("; reshade off ({n} dll)"));
            }
            Err(e) => {
                eprintln!("fxpilot: não desativei o ReShade: {e:#}");
                status.push_str(&format!("; reshade failed: {e:#}"));
            }
        }
    }
    status
}

/// Restaura as configurações do usuário (e o ReShade), se houver o que restaurar.
pub fn restore(cfg: &Config) {
    restore_paths(plugins_dir(cfg).as_deref());
}

/// Algum processo do FiveM (FiveM.exe, FiveM_bXXXX_GTAProcess.exe...) está de pé? None se não deu para saber.
pub async fn fivem_running() -> Option<bool> {
    crate::proc::process_running("fivem").await
}

/// Há algo a devolver (backup, marcador ou DLL desativada) de uma execução leve anterior?
pub fn pending(cfg: &Config) -> bool {
    let file_pending = settings_path().is_some_and(|f| backup_path(&f).exists() || absent_path(&f).exists());
    file_pending
        || plugins_dir(cfg).and_then(|d| std::fs::read_dir(d).ok()).is_some_and(|mut r| {
            r.any(|e| e.is_ok_and(|e| e.file_name().to_string_lossy().to_lowercase().ends_with(&format!(".dll{OFF_SUFFIX}"))))
        })
}

/// Na partida do daemon: FiveM fechado = devolve o que uma queda deixou; FiveM aberto com pendência
/// (daemon trocado de versão no meio da execução) = volta a vigiar o fechamento.
pub async fn restore_if_closed(cfg: &Config) {
    match fivem_running().await {
        Some(false) => restore(cfg),
        Some(true) if pending(cfg) => restore_when_closed(cfg),
        _ => {}
    }
}

/// Espera o FiveM abrir e fechar e só então restaura: ele pode regravar o arquivo ao sair.
pub fn restore_when_closed(cfg: &Config) {
    // A task guarda só o caminho dos plugins, não a Config.
    let plugins = plugins_dir(cfg);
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
        restore_paths(plugins.as_deref());
    });
}

fn restore_paths(plugins: Option<&Path>) {
    if let Some(file) = settings_path() {
        match restore_at(&file) {
            Ok(true) => eprintln!("fxpilot: configurações gráficas do usuário restauradas"),
            Ok(false) => {}
            Err(e) => eprintln!("fxpilot: restauração das configurações falhou: {e:#}"),
        }
    }
    if let Some(dir) = plugins {
        match restore_reshade_at(dir) {
            Ok(0) => {}
            Ok(n) => eprintln!("fxpilot: ReShade reativado ({n} dll)"),
            Err(e) => eprintln!("fxpilot: não reativei o ReShade: {e:#}"),
        }
    }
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
    fn insere_tags_ausentes_no_pai() {
        let out = patch(XML, &pares(&[("VSync", "0"), ("ScreenHeight", "720"), ("Windowed", "1")]));
        // Gráfico no <graphics>, vídeo no <video>; a existente só é trocada, sem duplicar.
        assert!(out.contains("<VSync value=\"0\"/>\n</graphics>"));
        assert!(out.contains("<ScreenHeight value=\"720\"/>\n</video>"));
        assert_eq!(out.matches("<Windowed").count(), 1);
        assert!(out.contains("<Windowed value=\"1\"/>"));
    }

    #[test]
    fn sem_elemento_pai_nao_insere() {
        let out = patch("<Settings></Settings>", &pares(&[("VSync", "0")]));
        assert_eq!(out, "<Settings></Settings>");
    }

    #[test]
    fn minimo_recebe_todas_as_tags() {
        let vals = pares(&[("ScreenWidth", "1280"), ("ScreenHeight", "720"), ("Windowed", "1"), ("TextureQuality", "0")]);
        let out = patch(MINIMAL_XML, &vals);
        assert!(out.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Settings>"));
        for (k, v) in &vals {
            assert!(out.contains(&format!("<{k} value=\"{v}\"/>")), "{k}");
        }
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

        std::fs::write(&file, XML).unwrap();
        assert_eq!(apply_at(&file, None, &vals).unwrap(), Applied::Patched);
        assert!(std::fs::read_to_string(&file).unwrap().contains("<ScreenWidth value=\"1280\"/>"));
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), XML);

        // Aplicar de novo (backup pendente) não sobrescreve o backup com o arquivo leve.
        assert_eq!(apply_at(&file, None, &vals).unwrap(), Applied::Patched);
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), XML);

        assert!(restore_at(&file).unwrap());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), XML);
        assert!(!backup_path(&file).exists());
        // Idempotente.
        assert!(!restore_at(&file).unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fxpilot-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn sem_arquivo_cria_do_minimo_e_restore_apaga() {
        let dir = tmp("ausente");
        let file = dir.join("CitizenFX").join("gta5_settings.xml");
        let vals = pares(&[("ScreenWidth", "1280"), ("Windowed", "1"), ("TextureQuality", "0")]);
        assert_eq!(apply_at(&file, None, &vals).unwrap(), Applied::Created);
        let xml = std::fs::read_to_string(&file).unwrap();
        assert!(xml.contains("<ScreenWidth value=\"1280\"/>") && xml.contains("<TextureQuality value=\"0\"/>"));
        assert!(absent_path(&file).exists());
        // Reaplicar não vira "backup" do arquivo criado.
        assert_eq!(apply_at(&file, None, &vals).unwrap(), Applied::Created);
        assert!(!backup_path(&file).exists());
        assert!(restore_at(&file).unwrap());
        assert!(!file.exists() && !absent_path(&file).exists());
        assert!(!restore_at(&file).unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn sem_arquivo_usa_o_settings_da_rockstar_como_base() {
        let dir = tmp("base");
        let base = dir.join("settings.xml");
        std::fs::write(&base, XML).unwrap();
        let file = dir.join("fx").join("gta5_settings.xml");
        apply_at(&file, Some(&base), &pares(&[("TextureQuality", "0")])).unwrap();
        let xml = std::fs::read_to_string(&file).unwrap();
        assert!(xml.contains("<MSAAQuality value=\"3\"/>") && xml.contains("<TextureQuality value=\"0\"/>"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn seleciona_so_dlls_do_reshade() {
        let dir = tmp("reshade-sel");
        for f in ["ReShade64.dll", "my_reshade_x.DLL", "dxgi.dll", "d3d11.dll", "outro.dll", "reshade.txt"] {
            std::fs::write(dir.join(f), "x").unwrap();
        }
        let names =
            |d: &Path| select_reshade_dlls(d).iter().map(|p| p.file_name().unwrap().to_string_lossy().to_string()).collect::<Vec<_>>();
        // Sem ReShade.ini, dxgi/d3d11 ficam de fora.
        assert_eq!(names(&dir), ["ReShade64.dll", "my_reshade_x.DLL"]);
        std::fs::write(dir.join("ReShade.ini"), "").unwrap();
        assert_eq!(names(&dir), ["ReShade64.dll", "d3d11.dll", "dxgi.dll", "my_reshade_x.DLL"]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn desativa_e_reativa_reshade() {
        let dir = tmp("reshade-off");
        std::fs::write(dir.join("ReShade64.dll"), "r").unwrap();
        std::fs::write(dir.join("dxgi.dll"), "d").unwrap();
        std::fs::write(dir.join("outro.dll"), "o").unwrap();
        assert_eq!(disable_reshade_at(&dir).unwrap(), 1);
        assert!(!dir.join("ReShade64.dll").exists() && dir.join("ReShade64.dll.fxpilot-off").exists());
        assert!(dir.join("dxgi.dll").exists());
        // Idempotente.
        assert_eq!(disable_reshade_at(&dir).unwrap(), 0);
        assert_eq!(restore_reshade_at(&dir).unwrap(), 1);
        assert_eq!(std::fs::read_to_string(dir.join("ReShade64.dll")).unwrap(), "r");
        assert_eq!(restore_reshade_at(&dir).unwrap(), 0);
        std::fs::remove_dir_all(&dir).ok();
    }
}
