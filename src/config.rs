use crate::players::Player;
use anyhow::{Context, Result};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Deserialize, Clone)]
pub struct Config {
    pub server: Server,
    pub db: Db,
    pub client: Client,
    pub daemon: Daemon,
    /// Atualização automática pelo release do GitHub.
    #[serde(default)]
    pub update: Update,
    /// Ambiente simulado, sem FiveM nem FXServer (`env: "sim"` nas tools).
    #[serde(default)]
    pub sim: Sim,
    /// Esta config aponta para o simulador; ver `simulated`.
    #[serde(skip)]
    pub simulated: bool,
    /// Caminho do fxpilot.toml; a pasta dele guarda token, logs e snapshots.
    #[serde(skip)]
    pub path: PathBuf,
    #[serde(skip)]
    pub dir: PathBuf,
}

#[derive(Deserialize, Clone)]
pub struct Server {
    pub dir: PathBuf,
    pub exe: String,
    pub args: Vec<String>,
    pub cfg: String,
    pub endpoint: String,
    pub bridge_dir: String,
}

#[derive(Deserialize, Clone)]
pub struct Db {
    /// Pasta com os executáveis de um MariaDB/MySQL instalado por fora. Ignorada com `embedded = true`.
    #[serde(default)]
    pub bin_dir: Option<PathBuf>,
    /// Argumentos extras do mysqld.
    #[serde(default)]
    pub args: Vec<String>,
    /// true: o fxpilot baixa um MariaDB portátil para a pasta do fxpilot.toml e cuida dele sozinho.
    #[serde(default)]
    pub embedded: bool,
    /// Versão do MariaDB embutido (de archive.mariadb.org).
    #[serde(default = "mariadb_version")]
    pub version: String,
    /// heidisql.exe do botão "Banco de Dados". Sem ele: o instalado em Program Files ou o portátil baixado.
    #[serde(default)]
    pub editor: Option<PathBuf>,
}

fn mariadb_version() -> String {
    "11.8.3".into()
}

/// Dados de conexão tirados do mysql_connection_string do servidor.
pub struct MysqlConn {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: Option<String>,
}

#[derive(Deserialize, Clone)]
pub struct Client {
    pub exe: PathBuf,
    pub devtools: String,
    /// DevTools do player 2 (`FiveM.exe -cl2`). Sem ele: `[::1]` na porta de `devtools`.
    #[serde(default)]
    pub devtools2: Option<String>,
    /// Perfil gráfico leve, só para o FiveM aberto pelo fxpilot.
    #[serde(default)]
    pub light: Light,
    /// Abre a interface do fxpilot junto quando o fxpilot abre o FiveM (game_connect e env_control).
    #[serde(default = "open_ui")]
    pub open_ui: bool,
}

fn open_ui() -> bool {
    true
}

#[derive(Deserialize, Clone)]
#[serde(default)]
pub struct Light {
    pub enabled: bool,
    pub width: u32,
    pub height: u32,
    /// Desativa o ReShade do FiveM (plugins) enquanto o perfil leve estiver aplicado.
    pub disable_reshade: bool,
}

impl Default for Light {
    fn default() -> Self {
        Self { enabled: true, width: 1280, height: 720, disable_reshade: true }
    }
}

#[derive(Deserialize, Clone)]
pub struct Daemon {
    pub listen: String,
}

#[derive(Deserialize, Clone)]
#[serde(default)]
pub struct Update {
    pub auto: bool,
}

impl Default for Update {
    fn default() -> Self {
        Self { auto: true }
    }
}

#[derive(Deserialize, Clone)]
#[serde(default)]
pub struct Sim {
    /// Endereço do servidor simulado (HTTP das resources e RCON).
    pub listen: String,
    /// DevTools do player 1 simulado; os dos players 2 a 4 ficam nas portas seguintes.
    pub devtools: String,
    /// Só estas resources, com as dependências delas. Vazio: as do cfg do servidor.
    pub resources: Vec<String>,
    /// Deixa os scripts do servidor fazerem pedidos HTTP de verdade (webhooks, APIs).
    pub http: bool,
    /// Snapshot (db_snapshot) fixo para o banco simulado. Sem ele, uma cópia nova do banco real a cada início.
    pub seed: Option<String>,
    /// Cria, só na memória do emulador, as tabelas que os scripts usam e o banco não tem.
    pub create_tables: bool,
    /// Identificadores dos players simulados (license:..., steam:...). Sem eles, os de quem entrou no servidor de
    /// verdade pelo fxpilot (`identity_file`).
    pub identifiers: Vec<String>,
    /// Lê a colisão dos mapas das resources.
    pub map: bool,
    /// Pasta com os corpos freemode exportados do GTA V do usuário. Sem ela, `~/.fxpilot/peds`.
    pub peds: Option<PathBuf>,
    /// Pasta com as animações (.ycd) exportadas do GTA V do usuário. Sem ela, `~/.fxpilot/anims`.
    pub anims: Option<PathBuf>,
    /// node (22 ou mais novo) que roda o simulador.
    pub node: PathBuf,
    /// Edge ou Chrome que abre as NUIs, sem janela, quando o fxpilot-ui.exe não abre. No Windows, sem ele, dá erro.
    pub browser: Option<PathBuf>,
}

impl Default for Sim {
    fn default() -> Self {
        Self {
            listen: "127.0.0.1:30140".into(),
            devtools: "127.0.0.1:13182".into(),
            resources: Vec::new(),
            http: false,
            seed: None,
            create_tables: true,
            identifiers: Vec::new(),
            map: true,
            peds: None,
            anims: None,
            node: "node".into(),
            browser: None,
        }
    }
}

impl Config {
    /// A mesma config com o servidor e os clients trocados pelos do simulador. Ele fala os mesmos
    /// protocolos (HTTP, RCON e DevTools), então o resto do fxpilot não muda.
    pub fn simulated(&self) -> Self {
        let mut cfg = self.clone();
        cfg.simulated = true;
        cfg.server.endpoint = self.sim.listen.clone();
        cfg.client.devtools = self.sim.devtools.clone();
        cfg
    }

    /// Os identificadores que o servidor de verdade viu no player, para o simulado achar os personagens dele na cópia do banco.
    pub fn identity_file(&self) -> PathBuf {
        self.dir.join(".sim").join("identity.json")
    }

    /// Os identificadores dos players simulados; vazio: os de um player novo.
    pub fn identifiers(&self) -> Vec<String> {
        if !self.sim.identifiers.is_empty() {
            return self.sim.identifiers.clone();
        }
        std::fs::read_to_string(self.identity_file()).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }

    /// Porta de DevTools do simulador: a página de cada player é achada nela por `nui_root`.
    pub fn sim_devtools_port(&self) -> u16 {
        self.sim.devtools.rsplit_once(':').and_then(|(_, port)| port.parse().ok()).unwrap_or(13182)
    }

    pub fn load(path: &Path) -> Result<Self> {
        let path = std::path::absolute(path)?;
        let text = std::fs::read_to_string(&path).with_context(|| format!("não li {}", path.display()))?;
        let mut cfg: Config = toml::from_str(&text).with_context(|| format!("{} inválido", path.display()))?;
        cfg.dir = path.parent().unwrap_or(Path::new(".")).to_path_buf();
        cfg.path = path;
        Ok(cfg)
    }

    /// Endereço do DevTools da NUI do player. Os dois FiveM usam a mesma porta: o primeiro fica com o
    /// IPv4 e o segundo, achando a porta ocupada, com o IPv6.
    pub fn devtools(&self, player: Player) -> String {
        if self.simulated {
            return self.sim.devtools.clone();
        }
        match player {
            Player::One => self.client.devtools.clone(),
            // O Game não tem os players 3 e 4 (Players::get).
            _ => self.client.devtools2.clone().unwrap_or_else(|| {
                let port = self.client.devtools.rsplit_once(':').map_or("13172", |(_, port)| port);
                format!("[::1]:{port}")
            }),
        }
    }

    /// A página raiz da NUI do player. O navegador do simulador não tem o esquema nui:// e mostra a de todos os
    /// players, cada uma com o número no endereço (sim/src/browser.ts).
    pub fn nui_root(&self, player: Player) -> String {
        if self.simulated {
            return format!("https://cfx-nui-game/ui/root.html?player={}", player.number());
        }
        "nui://game/ui/root.html".into()
    }

    /// Linhas do cfg do servidor na ordem em que o FXServer as lê, seguindo cada `exec`
    /// (como o `dev/dev.cfg` que o fxmind gera e costuma incluir o `server.cfg`).
    fn server_cfg(&self) -> Result<Vec<String>> {
        let mut lines = Vec::new();
        let mut seen = Vec::new();
        self.read_cfg(&self.server.dir.join(&self.server.cfg), &mut lines, &mut seen, true)?;
        Ok(lines)
    }

    fn read_cfg(&self, path: &Path, lines: &mut Vec<String>, seen: &mut Vec<PathBuf>, top: bool) -> Result<()> {
        // Um exec em ciclo ou muito fundo é ignorado; o FXServer também não o executaria.
        if seen.contains(&path.to_path_buf()) || seen.len() > 16 {
            return Ok(());
        }
        seen.push(path.to_path_buf());
        let text = match std::fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) if top => return Err(e).with_context(|| format!("não li {}", path.display())),
            // Um exec para um arquivo que não existe só gera aviso no FXServer.
            Err(_) => return Ok(()),
        };
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(file) = trimmed.strip_prefix("exec ") {
                let file = file.trim().trim_matches('"');
                self.read_cfg(&self.server.dir.join(file), lines, seen, false)?;
            } else {
                lines.push(trimmed.to_string());
            }
        }
        Ok(())
    }

    /// Valor de `set <nome> ...` no cfg do servidor (e nos que ele inclui com `exec`), sem aspas.
    /// Vale o último, como no FXServer.
    pub fn convar(&self, name: &str) -> Result<String> {
        self.server_cfg()?
            .iter()
            .rev()
            .find_map(|l| {
                let rest = l.strip_prefix("set ").or_else(|| l.strip_prefix("sets "))?.trim_start();
                let value = rest.strip_prefix(name)?;
                // "rcon_password_x" não é "rcon_password".
                value.starts_with(char::is_whitespace).then(|| value.trim().trim_matches('"').to_string())
            })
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

    pub fn mysql_conn(&self) -> Result<MysqlConn> {
        let m = self.mysql()?;
        let get = |k: &str, default: &str| m.get(k).filter(|v| !v.is_empty()).cloned().unwrap_or_else(|| default.into());
        Ok(MysqlConn {
            host: get("server", "127.0.0.1"),
            port: get("port", "3306").parse().context("porta inválida no mysql_connection_string")?,
            user: m.get("uid").or_else(|| m.get("user")).filter(|v| !v.is_empty()).cloned().unwrap_or_else(|| "root".into()),
            password: m.get("password").or_else(|| m.get("pwd")).cloned().unwrap_or_default(),
            database: m.get("database").filter(|v| !v.is_empty()).cloned(),
        })
    }

    /// Usuário com direito de desligar o banco. No embutido é sempre o root, criado pelo fxpilot.
    pub fn mysql_admin(&self) -> Result<(String, String)> {
        let c = self.mysql_conn()?;
        Ok(if self.db.embedded && c.user != "root" { ("root".into(), String::new()) } else { (c.user, c.password) })
    }

    /// Pasta dos executáveis do banco: a do MariaDB embutido ou a de `db.bin_dir`.
    pub fn db_bin(&self) -> Result<PathBuf> {
        if self.db.embedded {
            return Ok(crate::mariadb::bin_dir(self));
        }
        self.db.bin_dir.clone().context("defina db.bin_dir no fxpilot.toml ou use db.embedded = true")
    }

    /// Primeiro executável de `names` que existe na pasta do banco (o MariaDB novo usa nomes mariadb-*).
    pub fn db_exe(&self, names: &[&str]) -> Result<PathBuf> {
        let bin = self.db_bin()?;
        Ok(names.iter().map(|n| bin.join(n)).find(|p| p.exists()).unwrap_or_else(|| bin.join(names[0])))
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
        let c = cfg.mysql_conn().unwrap();
        assert_eq!((c.host.as_str(), c.port, c.user.as_str(), c.password.as_str()), ("127.0.0.1", 3307, "root", "p=1"));
        assert_eq!(c.database.as_deref(), Some("fivem"));
        assert!(!cfg.db.embedded);
        assert_eq!(cfg.db_bin().unwrap(), cfg.db.bin_dir.clone().unwrap());
    }

    #[test]
    fn segue_exec_e_vale_o_ultimo_set() {
        let cfg = config_com_cfg("set rcon_password \"primeira\"\nexec dev/dev.cfg\nexec \"nao/existe.cfg\"\nexec server.cfg\n");
        let dev = cfg.server.dir.join("dev");
        std::fs::create_dir_all(&dev).unwrap();
        std::fs::write(
            dev.join("dev.cfg"),
            "set rcon_password_extra \"x\"\nset rcon_password \"do-dev\"\nset mysql_connection_string \"server=127.0.0.1;database=fx\"\n",
        )
        .unwrap();
        // O exec de server.cfg aponta para ele mesmo: o ciclo é ignorado.
        assert_eq!(cfg.convar("rcon_password").unwrap(), "do-dev");
        assert_eq!(cfg.mysql().unwrap()["database"], "fx");
    }

    #[test]
    fn embutido_usa_root_para_administrar() {
        let mut cfg = config_com_cfg("set mysql_connection_string \"server=127.0.0.1;uid=fx;password=abc;database=fivem;port=3399\"\n");
        cfg.db.embedded = true;
        assert_eq!(cfg.mysql_admin().unwrap(), ("root".into(), String::new()));
        assert!(cfg.db_bin().unwrap().starts_with(cfg.dir.join("mariadb")));
    }

    #[test]
    fn atualizacao_automatica_ligada_por_padrao() {
        let cfg = config_com_cfg("set rcon_password atualiza\n");
        assert!(cfg.update.auto);
        let text = std::fs::read_to_string(&cfg.path).unwrap() + "[update]\nauto = false\n";
        std::fs::write(&cfg.path, text).unwrap();
        assert!(!Config::load(&cfg.path).unwrap().update.auto);
    }

    #[test]
    fn interface_abre_junto_por_padrao() {
        let cfg = config_com_cfg("set rcon_password interface-junto\n");
        assert!(cfg.client.open_ui);
        let text = std::fs::read_to_string(&cfg.path).unwrap().replace("[client]\n", "[client]\nopen_ui = false\n");
        std::fs::write(&cfg.path, text).unwrap();
        assert!(!Config::load(&cfg.path).unwrap().client.open_ui);
    }

    #[test]
    fn devtools_do_player_2_e_o_ipv6_na_mesma_porta() {
        let cfg = config_com_cfg("set rcon_password devtools-player-2\n");
        assert_eq!(cfg.devtools(Player::One), "127.0.0.1:13172");
        assert_eq!(cfg.devtools(Player::Two), "[::1]:13172");
        assert!(cfg.devtools(Player::Two).parse::<std::net::SocketAddr>().unwrap().is_ipv6());
        let text = std::fs::read_to_string(&cfg.path).unwrap().replace("[client]\n", "[client]\ndevtools2 = '127.0.0.1:13173'\n");
        std::fs::write(&cfg.path, text).unwrap();
        assert_eq!(Config::load(&cfg.path).unwrap().devtools(Player::Two), "127.0.0.1:13173");
    }

    #[test]
    fn token_e_criado_uma_vez_e_reaproveitado() {
        let cfg = config_com_cfg("set rcon_password x\n");
        let first = cfg.token().unwrap();
        assert_eq!(first.len(), 48);
        assert_eq!(cfg.token().unwrap(), first);
    }
}
