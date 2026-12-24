//! Embute o simulador (sim/dist, montado por `node sim/build.mjs`) no executável: assim ele chega junto
//! em qualquer instalação e atualização. Sem a pasta, o fxpilot compila igual e só o simulador falta. Num build de debug
//! nada é embutido: o simulador roda de sim/dist, e mudá-lo não recompila o fxpilot (src/sim.rs).

use std::path::Path;

fn main() {
    let pack = Path::new(&std::env::var_os("OUT_DIR").unwrap()).join("sim.pack");
    if std::env::var("PROFILE").as_deref() == Ok("debug") {
        println!("cargo:rerun-if-changed=build.rs");
        return std::fs::write(pack, []).unwrap();
    }
    // Uma pasta que não existe faria o cargo recompilar sempre; `sim` muda quando `dist` surge.
    println!("cargo:rerun-if-changed={}", if Path::new("sim/dist").exists() { "sim/dist" } else { "sim" });
    let mut all = Vec::new();
    let mut files: Vec<_> = std::fs::read_dir("sim/dist").into_iter().flatten().filter_map(|e| e.ok()).map(|e| e.path()).collect();
    files.sort();
    for file in files.iter().filter(|f| f.is_file()) {
        println!("cargo:rerun-if-changed={}", file.display());
        let name = file.file_name().unwrap().to_str().unwrap().as_bytes();
        let data = std::fs::read(file).unwrap();
        // Tamanho do nome, tamanho do conteúdo, nome, conteúdo.
        all.extend((name.len() as u32).to_le_bytes());
        all.extend((data.len() as u32).to_le_bytes());
        all.extend(name);
        all.extend(data);
    }
    std::fs::write(pack, all).unwrap();
}
