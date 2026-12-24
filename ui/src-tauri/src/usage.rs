//! Quanto esta janela do fxpilot gasta de CPU e de memória, para o medidor por cima do preview.
//!
//! A conta é da família toda, e não de cada tela: as telas dos jogadores dividem um navegador e um emulador só.
//! Outras cópias do fxpilot abertas no PC ficam de fora.

use serde::Serialize;
use std::collections::HashMap;
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::State;
use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2};
use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

/// O que o fxpilot abre para si: o emulador, as telas dele e os navegadores das janelas. O servidor, o banco e o
/// FiveM não são dele.
const HELPERS: [&str; 4] = ["node.exe", "msedgewebview2.exe", "fxpilot.exe", "fxpilot-ui.exe"];

#[derive(Serialize)]
pub struct Usage {
    /// Porcentagem da máquina toda, como no Gerenciador de Tarefas. None na primeira leitura, que não tem com o que comparar.
    cpu: Option<f64>,
    memory_mb: u64,
}

/// A leitura anterior: quando foi e o tempo de CPU de cada processo, em unidades de 100 ns.
#[derive(Default)]
pub struct LastUsage(Mutex<Option<(Instant, HashMap<u32, u64>)>>);

/// Fora da thread da janela: a lista de processos leva alguns milissegundos.
#[tauri::command(async)]
pub fn usage(last: State<LastUsage>) -> Result<Usage, String> {
    let mut times = HashMap::new();
    let mut memory = 0;
    let all = processes().map_err(|e| e.to_string())?;
    for pid in family(&all, std::process::id(), daemon_pid()) {
        // Um processo pode sair no meio da conta.
        if let Some((time, bytes)) = measure(pid) {
            times.insert(pid, time);
            memory += bytes;
        }
    }
    let now = Instant::now();
    let mut last = last.0.lock().unwrap();
    let cpu = last.as_ref().map(|(then, before)| {
        let spent: u64 = times.iter().filter_map(|(pid, time)| Some(time.saturating_sub(*before.get(pid)?))).sum();
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
        spent as f64 / 1e7 / now.duration_since(*then).as_secs_f64().max(0.001) / cores as f64 * 100.0
    });
    *last = Some((now, times));
    Ok(Usage { cpu, memory_mb: memory / (1 << 20) })
}

/// Um processo aberto: ele, quem o abriu e o nome do executável, em minúsculas.
type Process = (u32, u32, String);

fn processes() -> windows::core::Result<Vec<Process>> {
    let mut found = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?;
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut next = Process32FirstW(snapshot, &mut entry);
        while next.is_ok() {
            let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]).to_lowercase();
            found.push((entry.th32ProcessID, entry.th32ParentProcessID, name));
            next = Process32NextW(snapshot, &mut entry);
        }
        let _ = CloseHandle(snapshot);
    }
    Ok(found)
}

/// O pid que o daemon desta config anunciou em `~/.fxpilot/daemons/<porta>.json`. None se ele não responde.
fn daemon_pid() -> Option<u32> {
    let cfg: toml::Table = std::fs::read_to_string(crate::config_path().ok()?).ok()?.parse().ok()?;
    let addr: SocketAddr = cfg.get("daemon")?.get("listen")?.as_str()?.parse().ok()?;
    // O arquivo de um daemon que caiu fica para trás.
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).ok()?;
    let home = PathBuf::from(std::env::var_os("USERPROFILE")?);
    let file = home.join(".fxpilot").join("daemons").join(format!("{}.json", addr.port()));
    let info: serde_json::Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    info["pid"].as_u64()?.try_into().ok()
}

/// A janela, o daemon que ela usa e o que os dois abriram, em qualquer profundidade. O daemon entra à parte porque
/// pode não ser filho dela: um agente ou o shell pode tê-lo aberto antes.
fn family(all: &[Process], window: u32, daemon: Option<u32>) -> Vec<u32> {
    let mut ours = vec![window];
    // O pid anunciado pode já ser de outro programa.
    ours.extend(daemon.filter(|d| *d != window && all.iter().any(|(pid, _, name)| pid == d && name.starts_with("fxpilot"))));
    let mut seen = 0;
    while seen < ours.len() {
        let parent = ours[seen];
        for (pid, from, name) in all {
            if *from == parent && HELPERS.contains(&name.as_str()) && !ours.contains(pid) {
                ours.push(*pid);
            }
        }
        seen += 1;
    }
    ours
}

/// O tempo de CPU já gasto, em unidades de 100 ns, e a memória que é só dele, em bytes.
fn measure(pid: u32) -> Option<(u64, u64)> {
    let ticks = |t: FILETIME| u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime);
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
        let timed = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user).is_ok();
        let bytes = memory(|counters, size| GetProcessMemoryInfo(process, counters, size).is_ok());
        let _ = CloseHandle(process);
        timed.then_some((ticks(kernel) + ticks(user), bytes))
    }
}

/// A memória que o Gerenciador de Tarefas mostra. Um Windows 10 antigo não a informa, e fica a que inclui a dividida.
fn memory(read: impl Fn(*mut PROCESS_MEMORY_COUNTERS, u32) -> bool) -> u64 {
    let mut full = PROCESS_MEMORY_COUNTERS_EX2::default();
    if read((&raw mut full).cast(), size_of_val(&full) as u32) {
        return full.PrivateWorkingSetSize as u64;
    }
    let mut basic = PROCESS_MEMORY_COUNTERS::default();
    read(&mut basic, size_of_val(&basic) as u32);
    basic.WorkingSetSize as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(list: &[(u32, u32, &str)]) -> Vec<Process> {
        list.iter().map(|(pid, from, name)| (*pid, *from, name.to_string())).collect()
    }

    fn sorted(mut pids: Vec<u32>) -> Vec<u32> {
        pids.sort();
        pids
    }

    #[test]
    fn so_conta_a_arvore_desta_janela() {
        // Duas cópias abertas: a 10, com o daemon 20 aberto pelo shell, e a 110, com o daemon 120 que ela abriu.
        let all = open(&[
            (1, 0, "cmd.exe"),
            (10, 1, "fxpilot-ui.exe"),
            (11, 10, "msedgewebview2.exe"),
            (12, 11, "msedgewebview2.exe"),
            (20, 1, "fxpilot.exe"),
            (21, 20, "node.exe"),
            (22, 21, "fxpilot-ui.exe"),
            (23, 22, "msedgewebview2.exe"),
            (24, 20, "fxserver.exe"),
            (25, 24, "node.exe"),
            (26, 20, "mariadbd.exe"),
            (110, 1, "fxpilot-ui.exe"),
            (111, 110, "msedgewebview2.exe"),
            (120, 110, "fxpilot.exe"),
            (121, 120, "node.exe"),
            (122, 121, "fxpilot-ui.exe"),
        ]);
        assert_eq!(sorted(family(&all, 10, Some(20))), [10, 11, 12, 20, 21, 22, 23]);
        assert_eq!(sorted(family(&all, 110, Some(120))), [110, 111, 120, 121, 122]);
        // Sem resposta do daemon, só a janela.
        assert_eq!(sorted(family(&all, 10, None)), [10, 11, 12]);
    }

    #[test]
    fn pid_reaproveitado_nao_entra_nem_faz_laco() {
        let all = open(&[(10, 30, "fxpilot-ui.exe"), (20, 1, "chrome.exe"), (21, 20, "node.exe"), (30, 10, "node.exe")]);
        assert_eq!(sorted(family(&all, 10, Some(20))), [10, 30]);
    }
}
