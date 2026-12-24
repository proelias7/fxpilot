//! Quanto o fxpilot inteiro gasta de CPU e de memória, para o medidor por cima do preview.
//!
//! A conta é da família toda, e não de cada tela: as telas dos jogadores dividem um navegador e um emulador só.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;
use tauri::State;
use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2};
use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

/// O que o fxpilot abre para si: o emulador e os navegadores das janelas. O servidor, o banco e o FiveM não são dele.
const HELPERS: [&str; 2] = ["node.exe", "msedgewebview2.exe"];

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
    for pid in family(&processes().map_err(|e| e.to_string())?) {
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

/// Os processos do fxpilot e os ajudantes que eles abriram, em qualquer profundidade.
fn family(all: &[Process]) -> Vec<u32> {
    let mut ours: Vec<u32> = all.iter().filter(|(_, _, name)| name.starts_with("fxpilot")).map(|(pid, ..)| *pid).collect();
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
