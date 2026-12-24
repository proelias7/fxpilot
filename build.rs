//! Embute o simulador (sim/dist, montado por `node sim/build.mjs`) no executável: assim ele chega junto
//! em qualquer instalação e atualização. Sem a pasta, o fxpilot compila igual e só o simulador falta.

use std::path::Path;

fn main() {
    // Uma pasta que não existe faria o cargo recompilar sempre; `sim` muda quando `dist` surge.
    println!("cargo:rerun-if-changed={}", if Path::new("sim/dist").exists() { "sim/dist" } else { "sim" });
    let mut pack = Vec::new();
    let mut files: Vec<_> = std::fs::read_dir("sim/dist").into_iter().flatten().filter_map(|e| e.ok()).map(|e| e.path()).collect();
    files.sort();
    for file in files.iter().filter(|f| f.is_file()) {
        println!("cargo:rerun-if-changed={}", file.display());
        let name = file.file_name().unwrap().to_str().unwrap().as_bytes();
        let data = std::fs::read(file).unwrap();
        // Tamanho do nome, tamanho do conteúdo, nome, conteúdo.
        pack.extend((name.len() as u32).to_le_bytes());
        pack.extend((data.len() as u32).to_le_bytes());
        pack.extend(name);
        pack.extend(data);
    }
    let out = std::env::var_os("OUT_DIR").unwrap();
    std::fs::write(Path::new(&out).join("sim.pack"), pack).unwrap();
}
