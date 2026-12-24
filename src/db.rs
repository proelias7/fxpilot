//! Banco do servidor local: consulta SQL e snapshots (mysqldump) para resetar o estado de um teste.

use crate::config::Config;
use crate::proc::NoWindow;
use anyhow::{Context, Result, bail};
use mysql_async::prelude::Queryable;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::process::Command;

const MAX_ROWS: usize = 500;
/// Maior banco que o simulador copia: o Node lê o arquivo inteiro num texto, que não passa de 512 MB.
const MAX_COPY: u64 = 300 * 1024 * 1024;

pub struct Db {
    cfg: Arc<Config>,
}

/// `numeric`: a coluna é numérica; o protocolo de texto do MySQL entrega tudo como bytes.
fn to_json(v: mysql_async::Value, numeric: bool) -> Value {
    use mysql_async::Value as V;
    match v {
        V::NULL => Value::Null,
        V::Bytes(b) => {
            let text = String::from_utf8_lossy(&b).into_owned();
            match numeric.then(|| serde_json::from_str::<serde_json::Number>(&text).ok()).flatten() {
                Some(n) => Value::Number(n),
                None => Value::String(text),
            }
        }
        V::Int(i) => json!(i),
        V::UInt(u) => json!(u),
        V::Float(f) => json!(f),
        V::Double(d) => json!(d),
        other => Value::String(other.as_sql(true).trim_matches('\'').to_string()),
    }
}

impl Db {
    pub fn new(cfg: Arc<Config>) -> Self {
        Self { cfg }
    }

    /// Roda um SQL e devolve colunas e linhas (até 500) ou as linhas afetadas.
    pub async fn query(&self, sql: &str) -> Result<Value> {
        let c = self.cfg.mysql_conn()?;
        let opts = mysql_async::OptsBuilder::default()
            .ip_or_hostname(c.host)
            .tcp_port(c.port)
            .user(Some(c.user))
            .pass(Some(c.password))
            .db_name(c.database);
        let mut conn = mysql_async::Conn::new(opts).await.context("não conectei no banco")?;
        let mut result = conn.query_iter(sql).await?;
        let columns: Vec<String> = result.columns_ref().iter().map(|c| c.name_str().into_owned()).collect();
        let numeric: Vec<bool> = result.columns_ref().iter().map(|c| c.column_type().is_numeric_type()).collect();
        let affected = result.affected_rows();
        let all: Vec<mysql_async::Row> = result.collect().await?;
        let total = all.len();
        let rows: Vec<Value> = all
            .into_iter()
            .take(MAX_ROWS)
            .map(|row| {
                Value::Object(columns.iter().cloned().zip(row.unwrap().into_iter().zip(&numeric).map(|(v, n)| to_json(v, *n))).collect())
            })
            .collect();
        drop(result);
        conn.disconnect().await?;
        Ok(if columns.is_empty() {
            json!({ "affected": affected })
        } else {
            json!({ "rows": rows, "total": total, "truncated": total > MAX_ROWS })
        })
    }

    fn snapshot_path(&self, name: &str) -> Result<PathBuf> {
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            bail!("nome de snapshot inválido: use letras, números, _ e -");
        }
        let dir = self.cfg.dir.join("snapshots");
        std::fs::create_dir_all(&dir)?;
        Ok(dir.join(format!("{name}.sql")))
    }

    /// `names`: nomes do executável, do mais novo (mariadb-*) ao antigo (mysql*).
    fn tool(&self, names: &[&str]) -> Result<(Command, String)> {
        let c = self.cfg.mysql_conn()?;
        let mut cmd = Command::new(self.cfg.db_exe(names)?);
        cmd.args(["-h", &c.host, "-P", &c.port.to_string(), "-u", &c.user]).env("MYSQL_PWD", &c.password).no_window();
        Ok((cmd, c.database.context("mysql_connection_string sem database")?))
    }

    /// Salva o banco inteiro em snapshots/<nome>.sql.
    pub async fn snapshot(&self, name: &str) -> Result<Value> {
        let path = self.snapshot_path(name)?;
        self.dump(&path).await?;
        Ok(json!({ "ok": true, "snapshot": name, "bytes": std::fs::metadata(&path)?.len() }))
    }

    /// Cópia do banco para o simulador. A anterior só sai quando a nova está inteira.
    pub async fn copy_to(&self, path: &Path) -> Result<()> {
        let size = self.query("SELECT CAST(COALESCE(SUM(data_length), 0) AS UNSIGNED) AS bytes FROM information_schema.tables WHERE table_schema = DATABASE()").await?;
        let bytes = size["rows"][0]["bytes"].as_u64().unwrap_or(0);
        if bytes > MAX_COPY {
            bail!(
                "ele tem {} MB e o simulador guarda o banco na memória; faça um snapshot menor e aponte-o em sim.seed",
                bytes / 1024 / 1024
            );
        }
        std::fs::create_dir_all(path.parent().context("caminho sem pasta")?)?;
        let partial = path.with_extension("partial");
        let done = self.dump(&partial).await;
        if done.is_err() {
            let _ = std::fs::remove_file(&partial);
        }
        done?;
        std::fs::rename(&partial, path)?;
        Ok(())
    }

    async fn dump(&self, path: &Path) -> Result<()> {
        let (mut cmd, database) = self.tool(&["mariadb-dump.exe", "mysqldump.exe"])?;
        let out = cmd
            .args(["--single-transaction", "--routines", "--triggers"])
            .arg(format!("--result-file={}", path.display()))
            .arg(database)
            .output()
            .await?;
        if !out.status.success() {
            bail!("mysqldump falhou: {}", String::from_utf8_lossy(&out.stderr).trim());
        }
        Ok(())
    }

    /// Restaura snapshots/<nome>.sql por cima do banco atual.
    pub async fn restore(&self, name: &str) -> Result<Value> {
        let path = self.snapshot_path(name)?;
        if !path.exists() {
            bail!("snapshot '{name}' não existe");
        }
        let (mut cmd, database) = self.tool(&["mariadb.exe", "mysql.exe"])?;
        let out = cmd.arg(database).arg("-e").arg(format!("source {}", path.display().to_string().replace('\\', "/"))).output().await?;
        if !out.status.success() {
            bail!("restauração falhou: {}", String::from_utf8_lossy(&out.stderr).trim());
        }
        Ok(json!({ "ok": true, "restored": name }))
    }

    pub fn snapshots(&self) -> Result<Value> {
        let dir = self.cfg.dir.join("snapshots");
        let mut names: Vec<String> = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok())
            .filter_map(|e| e.path().file_stem().map(|s| s.to_string_lossy().into_owned()))
            .collect();
        names.sort();
        Ok(json!({ "snapshots": names }))
    }
}
