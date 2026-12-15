//! MariaDB embutido (`db.embedded = true`): o fxpilot baixa o MariaDB portátil (zip oficial de
//! archive.mariadb.org) para `mariadb/` ao lado do fxpilot.toml, cria a pasta de dados, o banco e o
//! usuário do mysql_connection_string. Nada é instalado no Windows: apagar a pasta desfaz tudo.
//! Também abre o HeidiSQL já conectado, baixando a versão portátil se não houver um instalado.

use crate::config::Config;
use crate::proc::NoWindow;
use anyhow::{Context, Result, bail};
use mysql_async::prelude::Queryable;
use std::path::{Path, PathBuf};
use tokio::process::Command;

const HEIDISQL_VERSION: &str = "12.23";

pub fn root(cfg: &Config) -> PathBuf {
    cfg.dir.join("mariadb")
}

fn package(cfg: &Config) -> String {
    format!("mariadb-{}-winx64", cfg.db.version)
}

pub fn bin_dir(cfg: &Config) -> PathBuf {
    root(cfg).join(package(cfg)).join("bin")
}

pub fn data_dir(cfg: &Config) -> PathBuf {
    root(cfg).join("data")
}

pub fn url(version: &str) -> String {
    format!("https://archive.mariadb.org/mariadb-{version}/winx64-packages/mariadb-{version}-winx64.zip")
}

/// Identificador SQL entre crases.
fn ident(s: &str) -> String {
    format!("`{}`", s.replace('`', "``"))
}

/// Texto SQL entre aspas simples.
fn literal(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "''"))
}

/// Baixa `url` para `dest` e extrai o zip em `into`. Usa curl.exe e tar.exe, que vêm no Windows 10+.
async fn download_zip(url: &str, zip: &Path, into: &Path) -> Result<()> {
    std::fs::create_dir_all(into)?;
    let part = zip.with_extension("part");
    let out = Command::new("curl.exe")
        .args(["-fsSL", "--retry", "3", "-o"])
        .arg(&part)
        .arg(url)
        .no_window()
        .output()
        .await
        .context("não rodei o curl.exe")?;
    if !out.status.success() {
        let _ = std::fs::remove_file(&part);
        bail!("download de {url} falhou: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    std::fs::rename(&part, zip)?;
    let out = Command::new("tar.exe").arg("-xf").arg(zip).arg("-C").arg(into).no_window().output().await.context("não rodei o tar.exe")?;
    let _ = std::fs::remove_file(zip);
    if !out.status.success() {
        bail!("não extraí {}: {}", zip.display(), String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(())
}

/// Baixa e extrai o MariaDB, se ainda não estiver na pasta. Devolve true quando baixou.
pub async fn ensure_installed(cfg: &Config) -> Result<bool> {
    if cfg.db_exe(&["mariadbd.exe", "mysqld.exe"])?.exists() {
        return Ok(false);
    }
    let root = root(cfg);
    download_zip(&url(&cfg.db.version), &root.join(format!("{}.zip", package(cfg))), &root).await?;
    if !cfg.db_exe(&["mariadbd.exe", "mysqld.exe"])?.exists() {
        bail!("o zip do MariaDB {} não trouxe o mariadbd.exe em {}", cfg.db.version, bin_dir(cfg).display());
    }
    Ok(true)
}

/// Cria a pasta de dados na primeira vez, com o root usando a senha do connection string quando uid=root.
pub async fn ensure_datadir(cfg: &Config) -> Result<bool> {
    let data = data_dir(cfg);
    if data.join("mysql").exists() {
        return Ok(false);
    }
    if data.exists() {
        // Sobra de uma inicialização que falhou no meio: o install-db exige a pasta vazia.
        std::fs::remove_dir_all(&data)?;
    }
    let conn = cfg.mysql_conn()?;
    let (_, root_password) = cfg.mysql_admin()?;
    let mut cmd = Command::new(cfg.db_exe(&["mariadb-install-db.exe", "mysql_install_db.exe"])?);
    cmd.arg(format!("--datadir={}", data.display())).arg(format!("--port={}", conn.port));
    if !root_password.is_empty() {
        cmd.arg(format!("--password={root_password}"));
    }
    let out = cmd.no_window().output().await.context("não rodei o mariadb-install-db")?;
    if !out.status.success() {
        bail!("mariadb-install-db falhou: {}{}", String::from_utf8_lossy(&out.stdout).trim(), String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(true)
}

/// Argumentos do mariadbd para a pasta de dados do fxpilot, só em localhost.
pub fn server_args(cfg: &Config) -> Result<Vec<String>> {
    let conn = cfg.mysql_conn()?;
    Ok(vec![
        format!("--datadir={}", data_dir(cfg).display()),
        format!("--port={}", conn.port),
        "--bind-address=127.0.0.1".into(),
        "--character-set-server=utf8mb4".into(),
        "--collation-server=utf8mb4_unicode_ci".into(),
    ])
}

/// Cria o banco do connection string e, se o uid não for root, o usuário com acesso total a ele.
pub async fn provision(cfg: &Config) -> Result<()> {
    let conn = cfg.mysql_conn()?;
    let (admin, admin_password) = cfg.mysql_admin()?;
    let opts = mysql_async::OptsBuilder::default()
        .ip_or_hostname(conn.host.clone())
        .tcp_port(conn.port)
        .user(Some(admin))
        .pass(Some(admin_password));
    let mut c = mysql_async::Conn::new(opts).await.context("não conectei no MariaDB embutido como root")?;
    if let Some(db) = &conn.database {
        c.query_drop(format!("CREATE DATABASE IF NOT EXISTS {} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci", ident(db))).await?;
    }
    if conn.user != "root" {
        let user = format!("{}@'%'", literal(&conn.user));
        c.query_drop(format!("CREATE USER IF NOT EXISTS {user} IDENTIFIED BY {}", literal(&conn.password))).await?;
        let scope = conn.database.as_deref().map_or("*.*".into(), |db| format!("{}.*", ident(db)));
        c.query_drop(format!("GRANT ALL PRIVILEGES ON {scope} TO {user}")).await?;
    }
    c.disconnect().await?;
    Ok(())
}

/// heidisql.exe: o de `db.editor`, o instalado em Program Files ou o portátil baixado para `heidisql/`.
async fn heidisql(cfg: &Config) -> Result<PathBuf> {
    if let Some(path) = &cfg.db.editor {
        return Ok(path.clone());
    }
    let installed = ["ProgramFiles", "ProgramFiles(x86)"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|p| PathBuf::from(p).join("HeidiSQL").join("heidisql.exe"))
        .find(|p| p.exists());
    if let Some(path) = installed {
        return Ok(path);
    }
    let dir = cfg.dir.join("heidisql");
    let exe = dir.join("heidisql.exe");
    if !exe.exists() {
        let url = format!("https://github.com/HeidiSQL/HeidiSQL/releases/download/v{v}/HeidiSQL_{v}_64_Portable.zip", v = HEIDISQL_VERSION);
        download_zip(&url, &dir.join("heidisql.zip"), &dir).await?;
        // O arquivo portable.lock faz o HeidiSQL guardar as configurações na própria pasta.
        let _ = std::fs::write(dir.join("portable.lock"), "");
    }
    Ok(exe)
}

/// Linha de comando do HeidiSQL para abrir já conectado no banco do servidor. Ele lê a linha crua:
/// valores com ponto (o host) precisam de aspas duplas, então ela é montada à mão.
pub fn heidisql_args(cfg: &Config) -> Result<String> {
    let c = cfg.mysql_conn()?;
    let quote = |v: &str| format!("\"{}\"", v.replace('"', ""));
    let mut args = format!(
        "--description=fxpilot --nettype=0 --host={} --port={} --user={} --password={}",
        quote(&c.host),
        c.port,
        quote(&c.user),
        quote(&c.password)
    );
    if let Some(db) = c.database {
        args.push_str(&format!(" --databases={}", quote(&db)));
    }
    Ok(args)
}

/// Abre o HeidiSQL conectado no banco (sem esperar ele fechar).
pub async fn open_editor(cfg: &Config) -> Result<String> {
    let exe = heidisql(cfg).await?;
    let mut cmd = std::process::Command::new(&exe);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::raw_arg(&mut cmd, heidisql_args(cfg)?);
    #[cfg(not(windows))]
    cmd.args(heidisql_args(cfg)?.split(' '));
    cmd.spawn().with_context(|| format!("não abri {}", exe.display()))?;
    Ok(format!("HeidiSQL aberto ({})", exe.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapa_identificadores_e_textos() {
        assert_eq!(ident("fi`vem"), "`fi``vem`");
        assert_eq!(literal(r"a'b\c"), r"'a''b\\c'");
    }

    #[test]
    fn url_do_zip_oficial() {
        assert_eq!(url("11.8.3"), "https://archive.mariadb.org/mariadb-11.8.3/winx64-packages/mariadb-11.8.3-winx64.zip");
    }
}
