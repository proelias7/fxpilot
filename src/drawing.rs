//! Desenhos que o usuário faz por cima da tela do jogo na interface, em `drawings/` ao lado do fxpilot.toml.
//! O daemon grava e o processo MCP lê e marca como vistos: o `.json` é o que torna o desenho visível.

use crate::players::Player;
use anyhow::{Context, Result, ensure};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Quantos desenhos ficam em disco.
const KEEP: usize = 20;
/// Quantos desenhos novos uma leitura devolve.
const BATCH: usize = 4;
/// Começo do nome dos arquivos (ordenável) e o tamanho dele.
const STAMP: &str = "%Y%m%d-%H%M%S-%3f";
const STAMP_LEN: usize = 19;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Meta {
    pub player: u8,
    pub note: String,
    pub at: String,
    pub seen: bool,
}

pub struct Drawing {
    pub meta: Meta,
    /// Ainda não tinha sido visto antes desta leitura.
    pub new: bool,
    pub path: PathBuf,
    pub jpeg: Vec<u8>,
}

/// JPEG em base64 (sem o prefixo `data:`) para bytes.
pub fn decode(base64: &str) -> Result<Vec<u8>> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64).context("imagem em base64 inválido")?;
    ensure!(bytes.starts_with(&[0xff, 0xd8]), "a imagem não é um JPEG");
    Ok(bytes)
}

pub struct Drawings {
    dir: PathBuf,
}

impl Drawings {
    /// `base` é a pasta do fxpilot.toml.
    pub fn new(base: &Path) -> Self {
        Self { dir: base.join("drawings") }
    }

    /// Grava o desenho (imagem antes do json) e apaga os mais antigos. Devolve o caminho da imagem.
    pub fn save(&self, player: Player, note: &str, jpeg: &[u8]) -> Result<PathBuf> {
        std::fs::create_dir_all(&self.dir).with_context(|| format!("não criei {}", self.dir.display()))?;
        let now = chrono::Local::now();
        // O nome sempre depois do mais novo: a ordem dos nomes é a de chegada, mesmo com dois no mesmo milissegundo.
        let newest = self.images().pop().and_then(|p| {
            let stamp = p.file_name()?.to_str()?.get(..STAMP_LEN)?.to_string();
            chrono::NaiveDateTime::parse_from_str(&stamp, STAMP).ok()
        });
        let mut time = newest.map_or(now.naive_local(), |last| now.naive_local().max(last + chrono::Duration::milliseconds(1)));
        let (path, mut file) = loop {
            let path = self.dir.join(format!("{}-p{}.jpg", time.format(STAMP), player.number()));
            match std::fs::File::create_new(&path) {
                Ok(file) => break (path, file),
                // Envio simultâneo pegou o mesmo nome: fica com o milissegundo seguinte.
                Err(e) if e.kind() == ErrorKind::AlreadyExists => time += chrono::Duration::milliseconds(1),
                Err(e) => return Err(e).with_context(|| format!("não criei {}", path.display())),
            }
        };
        file.write_all(jpeg).with_context(|| format!("não gravei {}", path.display()))?;
        drop(file);
        let meta = Meta { player: player.number(), note: note.to_string(), at: now.to_rfc3339(), seen: false };
        write_meta(&path.with_extension("json"), &meta)?;
        self.prune();
        Ok(path)
    }

    /// Quantos desenhos ainda não foram vistos.
    pub fn pending(&self) -> usize {
        self.list().iter().filter(|(_, meta)| !meta.seen).count()
    }

    /// Os não vistos (os `BATCH` mais novos, do mais antigo ao mais novo), já marcados como vistos;
    /// sem nenhum novo, o mais recente. Vazio se não há desenho.
    pub fn take(&self) -> Result<Vec<Drawing>> {
        let mut all = self.list();
        let new = all.iter().any(|(_, meta)| !meta.seen);
        if new {
            all.retain(|(_, meta)| !meta.seen);
        }
        let skip = all.len().saturating_sub(if new { BATCH } else { 1 });
        let mut out = Vec::new();
        for (path, mut meta) in all.into_iter().skip(skip) {
            // Pode ter sido podado pelo daemon depois da listagem.
            let Ok(jpeg) = std::fs::read(&path) else { continue };
            if new {
                meta.seen = true;
                write_meta(&path.with_extension("json"), &meta)?;
            }
            out.push(Drawing { meta, new, path, jpeg });
        }
        Ok(out)
    }

    /// O desenho `id` que acabou de chegar pelo daemon, marcado como visto (ele já pode tê-lo marcado).
    pub fn get(&self, id: &str) -> Result<Option<Drawing>> {
        let Some(mut meta) = self.meta(id) else { return Ok(None) };
        let path = self.dir.join(format!("{id}.jpg"));
        let Ok(jpeg) = std::fs::read(&path) else { return Ok(None) };
        meta.seen = true;
        write_meta(&path.with_extension("json"), &meta)?;
        Ok(Some(Drawing { meta, new: true, path, jpeg }))
    }

    /// O json do desenho `id` (nome do arquivo sem extensão), se ele existe.
    pub fn meta(&self, id: &str) -> Option<Meta> {
        // Só os caracteres do nome gerado em `save`: o id vem de fora e não pode sair de `drawings/`.
        if !id.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b'p') {
            return None;
        }
        serde_json::from_slice(&std::fs::read(self.dir.join(format!("{id}.json"))).ok()?).ok()
    }

    /// Marca o desenho como visto ou não. Devolve se ele existe.
    pub fn set_seen(&self, id: &str, seen: bool) -> Result<bool> {
        let Some(mut meta) = self.meta(id) else { return Ok(false) };
        meta.seen = seen;
        write_meta(&self.dir.join(format!("{id}.json")), &meta)?;
        Ok(true)
    }

    /// Caminhos das imagens, da mais antiga para a mais nova (o nome começa pelo horário).
    fn images(&self) -> Vec<PathBuf> {
        let mut images: Vec<PathBuf> = std::fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "jpg"))
            .collect();
        images.sort();
        images
    }

    /// Desenhos completos (imagem e json), do mais antigo ao mais novo.
    fn list(&self) -> Vec<(PathBuf, Meta)> {
        self.images()
            .into_iter()
            .filter_map(|path| {
                let meta = serde_json::from_slice(&std::fs::read(path.with_extension("json")).ok()?).ok()?;
                Some((path, meta))
            })
            .collect()
    }

    fn prune(&self) {
        let images = self.images();
        for path in &images[..images.len().saturating_sub(KEEP)] {
            // O json primeiro: sem ele o desenho já não aparece para o leitor.
            let _ = std::fs::remove_file(path.with_extension("json"));
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Gravação atômica: o outro processo vê o json antigo ou o novo, nunca pela metade.
fn write_meta(path: &Path, meta: &Meta) -> Result<()> {
    // O contador separa gravações simultâneas deste processo.
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let tmp = path.with_extension(format!("json.{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&tmp, serde_json::to_vec(meta)?).with_context(|| format!("não gravei {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("não gravei {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const JPEG: [u8; 4] = [0xff, 0xd8, 0xff, 0xe0];

    /// Pasta própria e vazia.
    fn drawings(name: &str) -> Drawings {
        let base = std::env::temp_dir().join(format!("fxpilot-drawing-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        Drawings::new(&base)
    }

    #[test]
    fn grava_conta_marca_visto_e_repete_o_ultimo() {
        let store = drawings("ciclo");
        assert_eq!(store.pending(), 0);
        assert!(store.take().unwrap().is_empty());
        let first = store.save(Player::One, "aqui", &JPEG).unwrap();
        store.save(Player::Two, "", &JPEG).unwrap();
        assert!(first.with_extension("json").exists());
        assert_eq!(store.pending(), 2);

        let got = store.take().unwrap();
        assert_eq!(got.iter().map(|d| (d.meta.player, d.new, d.meta.seen)).collect::<Vec<_>>(), [(1, true, true), (2, true, true)]);
        assert_eq!((got[0].meta.note.as_str(), &got[0].path, got[0].jpeg.as_slice()), ("aqui", &first, &JPEG[..]));
        assert_eq!(store.pending(), 0);

        let again = store.take().unwrap();
        assert_eq!(again.iter().map(|d| (d.meta.player, d.new)).collect::<Vec<_>>(), [(2, false)]);
    }

    #[test]
    fn devolve_no_maximo_os_4_mais_novos() {
        let store = drawings("lote");
        for i in 0..6 {
            store.save(Player::One, &i.to_string(), &JPEG).unwrap();
        }
        let notes = |d: Vec<Drawing>| d.into_iter().map(|d| d.meta.note).collect::<Vec<_>>();
        assert_eq!(notes(store.take().unwrap()), ["2", "3", "4", "5"]);
        assert_eq!(store.pending(), 2);
        assert_eq!(notes(store.take().unwrap()), ["0", "1"]);
    }

    #[test]
    fn mantem_so_os_20_mais_novos() {
        let store = drawings("poda");
        let paths: Vec<PathBuf> = (0..23).map(|i| store.save(Player::One, &i.to_string(), &JPEG).unwrap()).collect();
        assert_eq!(store.pending(), KEEP);
        assert!(paths[..3].iter().all(|p| !p.exists() && !p.with_extension("json").exists()));
        assert!(paths[3..].iter().all(|p| p.exists()));
        assert_eq!(std::fs::read_dir(&store.dir).unwrap().count(), 2 * KEEP);
    }

    #[test]
    fn marca_visto_pelo_id_e_recusa_caminho() {
        let store = drawings("visto");
        let path = store.save(Player::One, "aqui", &JPEG).unwrap();
        let id = path.file_stem().unwrap().to_str().unwrap();
        // Um json fora de drawings/ que um id com caminho alcançaria.
        let outside = store.dir.parent().unwrap().join("fora.json");
        std::fs::copy(path.with_extension("json"), &outside).unwrap();
        let absolute = outside.with_extension("");
        for bad in ["", "../fora", "..\\fora", absolute.to_str().unwrap(), "20200101-000000-000-p1"] {
            assert!(!store.set_seen(bad, true).unwrap(), "{bad}");
        }
        assert_eq!(store.pending(), 1);
        assert!(std::fs::read_to_string(&outside).unwrap().contains("\"seen\":false"));
        assert!(store.set_seen(id, true).unwrap());
        assert_eq!(store.pending(), 0);
        assert!(store.set_seen(id, false).unwrap());
        assert_eq!(store.pending(), 1);
        let got = store.get(id).unwrap().unwrap();
        assert!(got.new && got.meta.seen && got.jpeg == JPEG);
        assert_eq!(store.pending(), 0);
        assert!(store.get("../fora").unwrap().is_none());
    }

    #[test]
    fn recusa_imagem_invalida() {
        assert_eq!(decode("/9j/4A==").unwrap(), JPEG);
        for bad in ["", "não é base64", "iVBORw0KGgo=", "data:image/jpeg;base64,/9j/4A=="] {
            assert!(decode(bad).is_err(), "{bad}");
        }
    }
}
