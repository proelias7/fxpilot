//! Sobe, para e observa banco, FXServer e client FiveM. Um processo que já estava aberto por fora
//! aparece como "externo": dá para parar, mas o log só existe para o que o fxpilot iniciou.

use crate::config::Config;
use crate::db::Db;
use crate::logbuf::{LogBuf, clean};
use crate::mariadb;
use crate::players::Player;
use crate::proc::NoWindow;
use crate::sim::{Seed, Simulator};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::io::Write;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::{sleep, timeout};

pub struct Supervisor {
    cfg: Arc<Config>,
    db: Mutex<Option<Child>>,
    server: Mutex<Option<Child>>,
    pub server_log: Arc<StdMutex<LogBuf>>,
    pub sim: Simulator,
    sim_starting: Mutex<()>,
}

pub async fn port_open(addr: &str) -> bool {
    timeout(Duration::from_millis(400), TcpStream::connect(addr)).await.is_ok_and(|r| r.is_ok())
}

async fn wait_port(addr: &str, open: bool, secs: u64) -> bool {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < deadline {
        if port_open(addr).await == open {
            return true;
        }
        sleep(Duration::from_millis(500)).await;
    }
    false
}

fn alive(child: &mut Option<Child>) -> bool {
    child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)))
}

/// PowerShell que encerra os processos cujo executável está dentro de `dir`. Com `player`, só os daquele
/// FiveM: o segundo roda como `FiveM_cl2_*` ou com `-cl2` na linha de comando.
fn kill_script(dir: &str, player: Option<Player>) -> String {
    const SECOND: &str = r#"($_.Name -like 'FiveM_cl2_*' -or $_.CommandLine -match '(\s|\x22)-cl2(\s|\x22|$)')"#;
    let filter = match player {
        None => String::new(),
        Some(Player::One) => format!(" -and -not {SECOND}"),
        Some(_) => format!(" -and {SECOND}"),
    };
    format!(
        "Get-CimInstance Win32_Process | Where-Object {{ $_.ExecutablePath -and $_.ExecutablePath.StartsWith('{}', 'OrdinalIgnoreCase'){filter} }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}",
        dir.replace('/', "\\").replace('\'', "''")
    )
}

async fn kill_under(dir: &str, player: Option<Player>) -> Result<()> {
    Command::new("powershell").args(["-NoProfile", "-Command", &kill_script(dir, player)]).no_window().status().await?;
    Ok(())
}

/// Copia a saída do processo, linha a linha, para o buffer e para o arquivo de log.
fn pump(stream: impl AsyncRead + Unpin + Send + 'static, log: Arc<StdMutex<LogBuf>>, file: Arc<StdMutex<std::fs::File>>) {
    tokio::spawn(async move {
        let mut reader = BufReader::new(stream);
        let mut bytes = Vec::new();
        while reader.read_until(b'\n', &mut bytes).await.is_ok_and(|n| n > 0) {
            // O buffer guarda a linha com as cores ANSI do FXServer (a interface as desenha); o arquivo, sem.
            let raw = String::from_utf8_lossy(&bytes).trim_end().to_string();
            let time = chrono::Local::now().format("%H:%M:%S");
            let _ = writeln!(file.lock().unwrap(), "{time} {}", clean(&raw));
            log.lock().unwrap().push(format!("{time} {raw}"));
            bytes.clear();
        }
    });
}

impl Supervisor {
    pub fn new(cfg: Arc<Config>) -> Self {
        Self {
            sim: Simulator::new(cfg.clone()),
            sim_starting: Mutex::new(()),
            cfg,
            db: Mutex::new(None),
            server: Mutex::new(None),
            server_log: Arc::new(StdMutex::new(LogBuf::new(20000))),
        }
    }

    fn db_addr(&self) -> Result<String> {
        let c = self.cfg.mysql_conn()?;
        Ok(format!("{}:{}", c.host, c.port))
    }

    pub async fn server_owned(&self) -> bool {
        alive(&mut *self.server.lock().await)
    }

    pub async fn status(&self) -> Result<Value> {
        let state = |running: bool, owned: bool| json!({ "running": running, "owned": owned });
        let db_owned = alive(&mut *self.db.lock().await);
        let server_owned = self.server_owned().await;
        // Uma base sem banco, como a de quem só faz um mod, não define a conexão: a janela mostra o resto.
        let db = async {
            match self.db_addr() {
                Ok(addr) => port_open(&addr).await,
                Err(_) => false,
            }
        };
        let (one, two) = (self.cfg.devtools(Player::One), self.cfg.devtools(Player::Two));
        // Juntas: o Windows demora a dizer que uma porta está fechada, e em fila a resposta levava mais de 1,5 s.
        let (db, server, client, client2, sim) =
            tokio::join!(db, port_open(&self.cfg.server.endpoint), port_open(&one), port_open(&two), self.sim.status());
        Ok(json!({
            "db": state(db, db_owned),
            "server": state(server, server_owned),
            "client": state(client, false),
            "client2": state(client2, false),
            "sim": sim,
        }))
    }

    /// Há algo que dependa do daemon: um processo dele ou um FiveM aberto, que ele devolve ao normal no fim.
    pub async fn busy(&self) -> bool {
        let Ok(status) = self.status().await else { return false };
        ["db", "server"].iter().any(|name| status[name]["owned"] == true)
            || ["client", "client2", "sim"].iter().any(|name| status[name]["running"] == true)
    }

    async fn start_db(&self) -> Result<&'static str> {
        let addr = self.db_addr()?;
        if port_open(&addr).await {
            return Ok("o banco já estava rodando");
        }
        let mut args = Vec::new();
        if self.cfg.db.embedded {
            mariadb::ensure_installed(&self.cfg).await?;
            mariadb::ensure_datadir(&self.cfg).await?;
            args = mariadb::server_args(&self.cfg)?;
        }
        let child = Command::new(self.cfg.db_exe(&["mariadbd.exe", "mysqld.exe"])?)
            .args(&args)
            .args(&self.cfg.db.args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .no_window()
            .spawn()
            .context("não iniciei o mysqld")?;
        *self.db.lock().await = Some(child);
        if !wait_port(&addr, true, 40).await {
            bail!("o banco não abriu a porta {addr} em 40 s");
        }
        if self.cfg.db.embedded {
            mariadb::provision(&self.cfg).await?;
        }
        Ok("banco iniciado")
    }

    async fn stop_db(&self) -> Result<&'static str> {
        let addr = self.db_addr()?;
        if !port_open(&addr).await {
            return Ok("o banco já estava parado");
        }
        let c = self.cfg.mysql_conn()?;
        let (user, password) = self.cfg.mysql_admin()?;
        // Desligamento limpo: matar o mysqld pode corromper tabelas.
        Command::new(self.cfg.db_exe(&["mariadb-admin.exe", "mysqladmin.exe"])?)
            .args(["-h", &c.host, "-P", &c.port.to_string(), "-u", &user, "shutdown"])
            .env("MYSQL_PWD", password)
            .no_window()
            .status()
            .await
            .context("não rodei o mysqladmin")?;
        if !wait_port(&addr, false, 40).await {
            bail!("o banco não fechou a porta {addr} em 40 s");
        }
        // A porta fecha antes de o mysqld liberar os arquivos do InnoDB: espera o processo sair, sem matar.
        // O lock é solto antes da espera para o status não travar.
        let child = self.db.lock().await.take();
        if let Some(mut child) = child
            && timeout(Duration::from_secs(40), child.wait()).await.is_err()
        {
            self.db.lock().await.get_or_insert(child);
            bail!("o processo do banco não saiu em 40 s depois de fechar a porta {addr}");
        }
        Ok("banco parado")
    }

    /// Sobe o simulador com uma cópia nova do banco real.
    /// `watched`: a janela do fxpilot está aberta, e vai mostrar quem entrar.
    pub async fn start_sim(&self, joining: Option<Player>, watched: bool) -> Result<String> {
        // Um pedido por vez: dois ao mesmo tempo fariam a cópia duas vezes e um pararia o banco do outro.
        let _starting = self.sim_starting.lock().await;
        if port_open(&self.cfg.sim.listen).await {
            return self.sim.start(Seed::default(), joining, watched).await;
        }
        self.sim.start(self.seed().await?, joining, watched).await
    }

    /// O que enche o banco simulado: o snapshot de `sim.seed` ou, sem ele, uma cópia do banco real, que só é
    /// lido. Falta de banco não impede o simulador de subir: o motivo vai em `problem`.
    async fn seed(&self) -> Result<Seed> {
        if let Some(name) = &self.cfg.sim.seed {
            let path = self.cfg.dir.join("snapshots").join(format!("{name}.sql"));
            if !path.exists() {
                bail!("sim.seed: o snapshot '{name}' não existe; crie-o com db_snapshot (env \"game\") ou tire sim.seed do fxpilot.toml");
            }
            return Ok(Seed { path: Some(path), problem: None });
        }
        let copy = self.cfg.dir.join(".sim").join("database.sql");
        Ok(match self.copy_db(&copy).await {
            Ok(()) => Seed { path: Some(copy), problem: None },
            // Com o banco fora do ar, a cópia da última vez ainda serve.
            Err(e) if copy.exists() => {
                eprintln!("fxpilot: usando a cópia anterior do banco no emulador: {e:#}");
                Seed { path: Some(copy), problem: None }
            }
            Err(e) => Seed {
                path: None,
                problem: Some(format!(
                    "não copiei o banco real ({e:#}). Confira a seção [db] do fxpilot.toml e se env_control (db, start) funciona, e reinicie o emulador"
                )),
            },
        })
    }

    /// Copia o banco real para `path`. Se ele estiver parado, sobe só para isto e para em seguida.
    async fn copy_db(&self, path: &Path) -> Result<()> {
        let stopped = !port_open(&self.db_addr()?).await;
        if stopped {
            if self.cfg.db.embedded && !mariadb::data_dir(&self.cfg).join("mysql").exists() {
                bail!("o banco embutido ainda não foi criado");
            }
            self.start_db().await?;
        }
        let copied = Db::new(self.cfg.clone()).copy_to(path).await;
        if stopped && let Err(e) = self.stop_db().await {
            eprintln!("fxpilot: o banco subiu para a cópia do emulador e não parou: {e:#}");
        }
        copied
    }

    async fn start_server(&self) -> Result<&'static str> {
        let endpoint = &self.cfg.server.endpoint;
        if port_open(endpoint).await {
            return Ok("o servidor já estava rodando");
        }
        std::fs::create_dir_all(self.cfg.dir.join("logs"))?;
        let file =
            Arc::new(StdMutex::new(std::fs::OpenOptions::new().create(true).append(true).open(self.cfg.dir.join("logs/server.log"))?));
        let mut child = Command::new(self.cfg.server.dir.join(&self.cfg.server.exe))
            .args(&self.cfg.server.args)
            .current_dir(&self.cfg.server.dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .no_window()
            .spawn()
            .context("não iniciei o FXServer")?;
        self.server_log.lock().unwrap().push("──────── fxpilot: servidor iniciado ────────".into());
        pump(child.stdout.take().unwrap(), self.server_log.clone(), file.clone());
        pump(child.stderr.take().unwrap(), self.server_log.clone(), file);
        *self.server.lock().await = Some(child);
        if !wait_port(endpoint, true, 180).await {
            bail!("o servidor não abriu {endpoint} em 180 s; veja o log do servidor");
        }
        // A porta abre antes de as resources carregarem: espera o log ficar 4 s sem linha nova.
        let deadline = Instant::now() + Duration::from_secs(300);
        let mut last = (self.server_log.lock().unwrap().seq, Instant::now());
        while last.1.elapsed() < Duration::from_secs(4) && Instant::now() < deadline {
            sleep(Duration::from_millis(500)).await;
            let seq = self.server_log.lock().unwrap().seq;
            if seq != last.0 {
                last = (seq, Instant::now());
            }
        }
        Ok("servidor iniciado")
    }

    async fn stop_server(&self) -> Result<&'static str> {
        let endpoint = &self.cfg.server.endpoint;
        let mut guard = self.server.lock().await;
        if alive(&mut guard) {
            let child = guard.as_mut().unwrap();
            if let Some(stdin) = child.stdin.as_mut() {
                let _ = stdin.write_all(b"quit\n").await;
            }
            if timeout(Duration::from_secs(8), child.wait()).await.is_err() {
                child.kill().await?;
            }
        } else if port_open(endpoint).await {
            // Iniciado por fora (dev_start.bat): encerra pelo caminho do executável.
            let exe = self.cfg.server.dir.join(&self.cfg.server.exe);
            kill_under(&exe.parent().unwrap_or(&self.cfg.server.dir).to_string_lossy(), None).await?;
        } else {
            return Ok("o servidor já estava parado");
        }
        *guard = None;
        if !wait_port(endpoint, false, 20).await {
            bail!("o servidor não fechou {endpoint} em 20 s");
        }
        Ok("servidor parado")
    }

    /// Devolve a mensagem, o status do perfil leve (None se o FiveM já estava aberto) e o da interface.
    async fn start_client(&self, player: Player) -> Result<(&'static str, Option<String>, String)> {
        // Antes do FiveM, para o game já abrir encaixado; vale também com o FiveM já aberto.
        let interface = crate::ui::open_with_game(&self.cfg).await;
        let devtools = self.cfg.devtools(player);
        if port_open(&devtools).await {
            let msg = match player {
                Player::One => "o FiveM já estava aberto (use game_connect para entrar no servidor)",
                _ => "o FiveM do player 2 já estava aberto (use game_connect com player 2 para entrar no servidor)",
            };
            return Ok((msg, None, interface));
        }
        let light = crate::launch::open_client(&self.cfg, player).await?;
        if !wait_port(&devtools, true, 120).await {
            bail!("o FiveM do player {} não abriu o DevTools em {devtools} em 120 s", player.number());
        }
        let msg = match player {
            Player::One => "FiveM aberto (use game_connect para entrar no servidor)",
            _ => "FiveM do player 2 aberto (use game_connect com player 2 para entrar no servidor)",
        };
        Ok((msg, Some(light), interface))
    }

    async fn stop_client(&self, player: Player) -> Result<&'static str> {
        let devtools = self.cfg.devtools(player);
        if !port_open(&devtools).await {
            return Ok(match player {
                Player::One => "o FiveM já estava fechado",
                _ => "o FiveM do player 2 já estava fechado",
            });
        }
        kill_under(&self.cfg.client.exe.parent().context("client.exe sem pasta")?.to_string_lossy(), Some(player)).await?;
        wait_port(&devtools, false, 15).await;
        Ok(match player {
            Player::One => "FiveM fechado",
            _ => "FiveM do player 2 fechado",
        })
    }

    /// target: db | server | client | client2 | all | sim. O `all` não abre o player 2, só o fecha.  action: start | stop | restart.
    pub async fn control(&self, target: &str, action: &str) -> Result<Value> {
        let mut done: Vec<String> = Vec::new();
        let mut light_profile: Option<String> = None;
        let mut interface: Option<String> = None;
        let stop = matches!(action, "stop" | "restart");
        let start = matches!(action, "start" | "restart");
        if !stop && !start {
            bail!("ação desconhecida: {action} (use start, stop ou restart)");
        }
        // Fora do `all`: é outro ambiente, não uma parte deste.
        if target == "sim" {
            if stop {
                done.push(self.sim.stop().await?.into());
            }
            if start {
                done.push(self.start_sim(None, false).await?);
            }
            return Ok(json!({ "done": done, "status": { "sim": self.sim.status().await } }));
        }
        let has = |name: &str| target == name || target == "all";
        if !["db", "server", "client", "client2", "all"].contains(&target) {
            bail!("alvo desconhecido: {target} (use db, server, client, client2, all ou sim)");
        }
        // Para na ordem inversa da dependência e sobe na ordem direta.
        if stop {
            if target == "client2" {
                done.push(self.stop_client(Player::Two).await?.into());
            } else if target == "all" && port_open(&self.cfg.devtools(Player::Two)).await {
                let mut msg = self.stop_client(Player::Two).await?.to_string();
                if start {
                    msg.push_str(" (o restart não o reabre: use game_connect com player 2)");
                }
                done.push(msg);
            }
            if has("client") {
                done.push(self.stop_client(Player::One).await?.into());
            }
            if has("server") {
                done.push(self.stop_server().await?.into());
            }
            if has("db") {
                done.push(self.stop_db().await?.into());
            }
        }
        if start {
            if has("db") {
                done.push(self.start_db().await?.into());
            }
            if has("server") {
                done.push(self.start_server().await?.into());
            }
            // "all" sobe só o player 1.
            let player = match target {
                "client" | "all" => Some(Player::One),
                "client2" => Some(Player::Two),
                _ => None,
            };
            if let Some(player) = player {
                let (msg, light, ui) = self.start_client(player).await?;
                interface = Some(ui);
                done.push(msg.into());
                light_profile = light;
            }
        }
        let mut result = json!({ "done": done, "status": self.status().await? });
        if let Some(l) = light_profile {
            result["light_profile"] = l.into();
        }
        if let Some(i) = interface {
            result["interface"] = i.into();
        }
        Ok(result)
    }
}

#[cfg(test)]
mod script_tests {
    use super::*;

    #[test]
    fn encerra_so_os_processos_do_player_pedido() {
        let all = kill_script("D:/o'neil/server", None);
        assert!(all.contains(r"StartsWith('D:\o''neil\server', 'OrdinalIgnoreCase') }"), "{all}");
        assert!(!all.contains("cl2"));
        let second = "($_.Name -like 'FiveM_cl2_*' -or $_.CommandLine -match ";
        let one = kill_script("C:/FiveM", Some(Player::One));
        assert!(one.contains(&format!("'OrdinalIgnoreCase') -and -not {second}")), "{one}");
        let two = kill_script("C:/FiveM", Some(Player::Two));
        assert!(two.contains(&format!("'OrdinalIgnoreCase') -and {second}")), "{two}");
    }

    #[tokio::test]
    async fn base_sem_banco_tem_estado() {
        let dir = std::env::temp_dir().join(format!("fxpilot-sem-banco-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("server.cfg"), "ensure meucarro\n").unwrap();
        let toml = format!(
            "[server]\ndir = '{d}'\nexe = 'FXServer.exe'\nargs = []\ncfg = 'server.cfg'\nendpoint = '127.0.0.1:1'\nbridge_dir = 'resources'\n[db]\nbin_dir = '{d}'\nargs = []\n[client]\nexe = '{d}/FiveM.exe'\ndevtools = '127.0.0.1:1'\n[daemon]\nlisten = '127.0.0.1:1'\n[sim]\nlisten = '127.0.0.1:1'\n",
            d = dir.display().to_string().replace('\\', "/")
        );
        std::fs::write(dir.join("fxpilot.toml"), toml).unwrap();
        let cfg = Arc::new(Config::load(&dir.join("fxpilot.toml")).unwrap());
        let status = Supervisor::new(cfg).status().await.unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!((&status["db"]["running"], &status["sim"]["running"]), (&json!(false), &json!(false)), "{status}");
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::db::Db;

    /// Baixa o MariaDB de verdade (~90 MB): roda só com `cargo test -- --ignored` (CI no Windows).
    #[tokio::test]
    #[ignore]
    async fn banco_embutido_sobe_responde_e_para() {
        let dir = std::env::temp_dir().join(format!("fxpilot-embedded-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("server.cfg"),
            "set mysql_connection_string \"server=127.0.0.1;uid=fx;password=se'nha;database=fivem;port=3399\"\n",
        )
        .unwrap();
        let toml = format!(
            "[server]\ndir = '{d}'\nexe = 'FXServer.exe'\nargs = []\ncfg = 'server.cfg'\nendpoint = '127.0.0.1:30199'\nbridge_dir = 'resources'\n[db]\nembedded = true\n[client]\nexe = '{d}/FiveM.exe'\ndevtools = '127.0.0.1:13199'\n[daemon]\nlisten = '127.0.0.1:30198'\n",
            d = dir.display().to_string().replace('\\', "/")
        );
        std::fs::write(dir.join("fxpilot.toml"), toml).unwrap();
        let cfg = Arc::new(Config::load(&dir.join("fxpilot.toml")).unwrap());
        let sup = Supervisor::new(cfg.clone());
        let db = Db::new(cfg.clone());

        let r = sup.control("db", "start").await.unwrap();
        assert_eq!(r["status"]["db"]["running"], true, "{r}");
        db.query("CREATE TABLE t (id INT PRIMARY KEY, nome VARCHAR(20))").await.unwrap();
        db.query("INSERT INTO t VALUES (1, 'a')").await.unwrap();
        db.snapshot("base").await.unwrap();
        db.query("DELETE FROM t").await.unwrap();
        db.restore("base").await.unwrap();
        let rows = db.query("SELECT nome FROM t").await.unwrap();
        assert_eq!(rows["rows"][0]["nome"], "a", "{rows}");

        // Reinício usa a pasta de dados já criada.
        sup.control("db", "restart").await.unwrap();
        assert_eq!(db.query("SELECT COUNT(*) AS n FROM t").await.unwrap()["rows"][0]["n"], 1);
        let r = sup.control("db", "stop").await.unwrap();
        assert_eq!(r["status"]["db"]["running"], false, "{r}");
    }
}
