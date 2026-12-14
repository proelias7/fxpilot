use anyhow::{Context, Result};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
pub struct Config {
    pub server: Server,
    pub db: Db,
    pub client: Client,
    pub daemon: Daemon,
    /// Caminho do fxpilot.toml; a pasta dele guarda token, logs e snapshots.
    #[serde(skip)]
    pub path: PathBuf,
    #[serde(skip)]
    pub dir: PathBuf,
}

#[derive(Deserialize)]
pub struct Server {
    pub dir: PathBuf,
    pub exe: String,
    pub args: Vec<String>,
    pub cfg: String,
    pub endpoint: String,
    pub bridge_dir: String,
}

#[derive(Deserialize)]
pub struct Db {
    pub bin_dir: PathBuf,
    pub args: Vec<String>,
}

#[derive(Deserialize)]
pub struct Client {
    pub exe: PathBuf,
    pub devtools: String,
}

#[derive(Deserialize)]
pub struct Daemon {
    pub listen: String,
}

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let path = std::path::absolute(path)?;
        let text = std::fs::read_to_string(&path).with_context(|| format!("não li {}", path.display()))?;
        let mut cfg: Config = toml::from_str(&text).with_context(|| format!("{} inválido", path.display()))?;
        cfg.dir = path.parent().unwrap_or(Path::new(".")).to_path_buf();
        cfg.path = path;
        Ok(cfg)
    }

    fn server_cfg(&self) -> Result<String> {
        let path = self.server.dir.join(&self.server.cfg);
        std::fs::read_to_string(&path).with_context(|| format!("não li {}", path.display()))
    }

    /// Valor de `set <nome> ...` no cfg do servidor, sem aspas.
    pub fn convar(&self, name: &str) -> Result<String> {
        self.server_cfg()?
            .lines()
            .find_map(|l| l.trim().strip_prefix("set ")?.trim().strip_prefix(name).map(|v| v.trim().trim_matches('"').to_string()))
            .with_context(|| format!("{} não define {name}", self.server.cfg))
    }

    /// Campos de mysql_connection_string ("server=...;uid=...;password=...;database=...;port=...").
    pub fn mysql(&self) -> Result<HashMap<String, String>> {
        Ok(self
            .convar("mysql_connection_string")?
            .split(';')
            .filter_map(|pair| pair.split_once('=').map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string())))
            .collect())
    }

    /// Token compartilhado por todos os processos do fxpilot (bridge e API do daemon).
    pub fn token(&self) -> Result<String> {
        let path = self.dir.join(".bridge-token");
        if let Ok(t) = std::fs::read_to_string(&path) {
            return Ok(t);
        }
        let mut bytes = [0u8; 24];
        getrandom::fill(&mut bytes).context("sem fonte de aleatoriedade")?;
        let t: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        std::fs::write(&path, &t)?;
        Ok(t)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config_com_cfg(cfg_text: &str) -> Config {
        let dir = std::env::temp_dir().join(format!("fxpilot-test-{}-{}", std::process::id(), cfg_text.len()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("server.cfg"), cfg_text).unwrap();
        let toml = format!(
            "[server]\ndir = '{d}'\nexe = 'FXServer.exe'\nargs = []\ncfg = 'server.cfg'\nendpoint = '127.0.0.1:30120'\nbridge_dir = 'resources'\n[db]\nbin_dir = '{d}'\nargs = []\n[client]\nexe = '{d}/FiveM.exe'\ndevtools = '127.0.0.1:13172'\n[daemon]\nlisten = '127.0.0.1:30125'\n",
            d = dir.display()
        );
        std::fs::write(dir.join("fxpilot.toml"), toml).unwrap();
        Config::load(&dir.join("fxpilot.toml")).unwrap()
    }

    #[test]
    fn le_convars_do_cfg_do_servidor() {
        let cfg = config_com_cfg(
            "# comentario\nset rcon_password \"segredo\"\n  set mysql_connection_string \"server=127.0.0.1;uid=root;password=p=1;database=fivem;port=3307\"\n",
        );
        assert_eq!(cfg.convar("rcon_password").unwrap(), "segredo");
        let m = cfg.mysql().unwrap();
        assert_eq!(m["server"], "127.0.0.1");
        assert_eq!(m["database"], "fivem");
        assert_eq!(m["port"], "3307");
        // O valor pode conter "=": só o primeiro separa chave de valor.
        assert_eq!(m["password"], "p=1");
        assert!(cfg.convar("nao_existe").is_err());
    }

    #[test]
    fn token_e_criado_uma_vez_e_reaproveitado() {
        let cfg = config_com_cfg("set rcon_password x\n");
        let first = cfg.token().unwrap();
        assert_eq!(first.len(), 48);
        assert_eq!(cfg.token().unwrap(), first);
    }
}
