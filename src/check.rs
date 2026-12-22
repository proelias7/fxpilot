//! `fxpilot check`: diz se o fxpilot.toml e o ambiente estão prontos, sem mudar nada.
//! Só lê: não escreve arquivo (nem o token), não inicia processo, não usa a rede e não mostra
//! o valor do rcon_password nem do mysql_connection_string.

use crate::config::Config;
use crate::ui;
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct Report {
    pub ok: bool,
    pub version: &'static str,
    pub exe: Option<PathBuf>,
    pub config: PathBuf,
    /// Interface é opcional: null não é problema.
    pub ui: Option<PathBuf>,
    pub problems: Vec<String>,
}

pub fn run(path: &Path) -> Report {
    let config = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut problems = Vec::new();
    let mut ui = None;
    match Config::load(&config) {
        Ok(cfg) => {
            inspect(&cfg, &mut problems);
            ui = ui::find(&cfg).ok();
        }
        Err(e) => problems.push(format!("{e:#}")),
    }
    Report { ok: problems.is_empty(), version: env!("CARGO_PKG_VERSION"), exe: std::env::current_exe().ok(), config, ui, problems }
}

fn inspect(cfg: &Config, problems: &mut Vec<String>) {
    let placeholders = placeholders(cfg);
    for key in &placeholders {
        problems.push(format!("{key} ainda tem um valor <...>: troque pelo valor real"));
    }
    // Chave com <...> já foi apontada: não repete como caminho ausente.
    let filled = |key: &str| !placeholders.iter().any(|p| p == key);

    if filled("server.dir") {
        let dir = &cfg.server.dir;
        if !dir.is_dir() {
            problems.push(format!("server.dir não existe: {}", dir.display()));
        } else {
            if filled("server.exe") && !dir.join(&cfg.server.exe).is_file() {
                problems.push(format!("server.exe não existe: {}", dir.join(&cfg.server.exe).display()));
            }
            if filled("server.cfg") {
                if dir.join(&cfg.server.cfg).is_file() {
                    server_cfg(cfg, problems);
                } else {
                    problems.push(format!("server.cfg não existe: {}", dir.join(&cfg.server.cfg).display()));
                }
            }
        }
    }

    if !cfg.db.embedded && filled("db.bin_dir") {
        match cfg.db_exe(&["mariadbd.exe", "mysqld.exe"]) {
            Ok(exe) if exe.is_file() => {}
            Ok(exe) => problems
                .push(format!("db.bin_dir não existe ou não tem mariadbd.exe nem mysqld.exe: {}", exe.parent().unwrap_or(&exe).display())),
            Err(e) => problems.push(format!("{e:#}")),
        }
    }

    if filled("client.exe") && !cfg.client.exe.is_file() {
        problems.push(format!("client.exe não existe: {}", cfg.client.exe.display()));
    }
}

/// Convars que o fxpilot precisa. Nenhum valor entra nas mensagens.
fn server_cfg(cfg: &Config, problems: &mut Vec<String>) {
    // Um cfg ilegível viraria três "não define": aponta só a leitura.
    if let Err(e) = std::fs::read_to_string(cfg.server.dir.join(&cfg.server.cfg)) {
        problems.push(format!("não li {}: {e}", cfg.server.cfg));
        return;
    }
    for name in ["rcon_password", "mysql_connection_string"] {
        match cfg.convar(name) {
            Ok(v) if !v.is_empty() => {}
            Ok(_) => problems.push(format!("{} define {name} vazio", cfg.server.cfg)),
            Err(_) => problems.push(format!("{} não define {name}", cfg.server.cfg)),
        }
    }
    // O FXServer aceita comentário depois do valor: compara só a primeira palavra.
    let mode = cfg.convar("server_mode").unwrap_or_default();
    if mode.split(['"', ' ', '\t']).next() != Some("development") {
        problems.push(format!("{} precisa de: set server_mode \"development\"", cfg.server.cfg));
    }
}

/// Chaves do fxpilot.toml que ainda têm `<...>` (comentários não contam).
fn placeholders(cfg: &Config) -> Vec<String> {
    fn walk(key: &str, value: &toml::Value, out: &mut Vec<String>) {
        match value {
            toml::Value::String(s) => {
                if s.find('<').is_some_and(|i| s[i..].contains('>')) {
                    out.push(key.to_string());
                }
            }
            toml::Value::Array(items) => items.iter().enumerate().for_each(|(i, v)| walk(&format!("{key}[{i}]"), v, out)),
            toml::Value::Table(table) => {
                for (k, v) in table {
                    let key = if key.is_empty() { k.clone() } else { format!("{key}.{k}") };
                    walk(&key, v, out);
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    if let Some(table) = std::fs::read_to_string(&cfg.path).ok().and_then(|t| t.parse::<toml::Table>().ok()) {
        walk("", &toml::Value::Table(table), &mut out);
    }
    // Com o banco embutido o bin_dir é ignorado: o <...> do modelo pode ficar.
    if cfg.db.embedded {
        out.retain(|k| k != "db.bin_dir");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const CFG_OK: &str = "set rcon_password \"segredo-rcon\"\nset mysql_connection_string \"server=127.0.0.1;uid=root;password=segredo-db;database=fivem\"\nset server_mode \"development\" # só local\n";

    /// Pasta nova com um ambiente completo (executáveis vazios).
    fn ambiente(name: &str, server_cfg: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fxpilot-check-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for file in ["FXServer.exe", "FiveM.exe", "mysqld.exe"] {
            std::fs::write(dir.join(file), "").unwrap();
        }
        std::fs::write(dir.join("server.cfg"), server_cfg).unwrap();
        let toml = format!(
            "[server]\ndir = '{d}'\nexe = 'FXServer.exe'\nargs = []\ncfg = 'server.cfg'\nendpoint = '127.0.0.1:30120'\nbridge_dir = 'resources'\n[db]\nbin_dir = '{d}'\n[client]\nexe = '{d}/FiveM.exe'\ndevtools = '127.0.0.1:13172'\n[daemon]\nlisten = '127.0.0.1:30125'\n",
            d = dir.display()
        );
        std::fs::write(dir.join("fxpilot.toml"), toml).unwrap();
        dir
    }

    fn arquivos(dir: &Path) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
        out.sort();
        out
    }

    #[test]
    fn config_completa_fica_ok_e_nada_e_criado() {
        let dir = ambiente("ok", CFG_OK);
        let before = arquivos(&dir);
        let report = run(&dir.join("fxpilot.toml"));
        assert_eq!(report.problems, Vec::<String>::new());
        assert!(report.ok);
        assert_eq!(arquivos(&dir), before);
    }

    #[test]
    fn aponta_placeholders_sem_repetir_o_caminho() {
        let dir = ambiente("placeholders", CFG_OK);
        let path = dir.join("fxpilot.toml");
        let toml = std::fs::read_to_string(&path).unwrap();
        let client = format!("exe = '{}/FiveM.exe'", dir.display());
        std::fs::write(&path, toml.replace(&client, "exe = \"<CAMINHO_DO_FIVEM_EXE>\"")).unwrap();
        let report = run(&path);
        assert!(!report.ok);
        assert_eq!(report.problems.len(), 1, "{:?}", report.problems);
        assert!(report.problems[0].starts_with("client.exe ainda tem"));
    }

    #[test]
    fn aponta_convars_faltando_sem_mostrar_segredos() {
        let dir = ambiente("convars", "set rcon_password \"\"\nset server_mode \"production\"\n");
        let problems = run(&dir.join("fxpilot.toml")).problems.join("\n");
        assert!(problems.contains("rcon_password vazio"), "{problems}");
        assert!(problems.contains("não define mysql_connection_string"), "{problems}");
        assert!(problems.contains("server_mode"), "{problems}");
    }

    #[test]
    fn saida_nao_tem_segredos() {
        let dir = ambiente("sem-vazamento", CFG_OK);
        std::fs::remove_file(dir.join("mysqld.exe")).unwrap();
        let report = run(&dir.join("fxpilot.toml"));
        assert!(!report.ok);
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("segredo"), "{json}");
    }

    #[test]
    fn config_ausente_vira_um_problema() {
        let dir = ambiente("ausente", CFG_OK);
        std::fs::remove_file(dir.join("fxpilot.toml")).unwrap();
        let before = arquivos(&dir);
        let report = run(&dir.join("fxpilot.toml"));
        assert!(!report.ok);
        assert_eq!(report.problems.len(), 1);
        assert!(report.ui.is_none());
        assert_eq!(arquivos(&dir), before);
    }
}
