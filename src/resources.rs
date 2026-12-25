//! A lista de resources da janela: o que cada uma é, se está no ar, e iniciar, parar e reiniciar.
//! No Emulator quem responde é o motor (sim/src/resources.ts); no Game, o FXServer, pela bridge e pelo RCON.

use crate::bridge::Bridge;
use crate::game::Side;
use crate::players::Players;
use crate::sim::Env;
use crate::supervisor::port_open;
use anyhow::{Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::time::Duration;

/// A pasta são os nomes entre colchetes depois de `resources`: o caminho do servidor também pode ter alguns.
const LIST: &str = r#"
local out = {}
for i = 0, GetNumResources() - 1 do
    local name = GetResourceByFindIndex(i)
    if name and name ~= 'agent_bridge' and name ~= '_cfx_internal' then
        local path, folder = ('/' .. (GetResourcePath(name) or '')):gsub('\\', '/'):gsub('/+', '/'), {}
        for part in (path:match('.*/resources/(.*)') or ''):gmatch('%[[^/]*%]') do folder[#folder + 1] = part end
        out[#out + 1] = {
            name = name,
            state = GetResourceState(name),
            folder = table.concat(folder, '/'),
            version = GetResourceMetadata(name, 'version', 0),
            author = GetResourceMetadata(name, 'author', 0),
            description = GetResourceMetadata(name, 'description', 0),
        }
    end
end
return out
"#;

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Start,
    Stop,
    Restart,
    /// Lê as pastas de novo, para achar uma resource nova.
    Refresh,
}

pub async fn list(players: &Players, env: Env) -> Result<Value> {
    if env == Env::Sim {
        return players.sim("resources", &json!({})).await;
    }
    let game = players.one();
    // Com o servidor parado, a bridge insistiria em se instalar por 90 s.
    if !port_open(game.bridge.endpoint()).await {
        bail!("{}", game.bridge.stopped());
    }
    let answer = game.lua(Side::Server, LIST).await?;
    ensure!(answer["ok"] == true, "{}", answer["error"].as_str().unwrap_or("o servidor não listou as resources"));
    Ok(answer["result"].clone())
}

/// `also` são as que pararam junto, por dependerem de uma da lista; `failed`, as que não chegaram ao estado pedido.
pub async fn manage(players: &Players, env: Env, action: Action, names: &[String]) -> Result<Value> {
    if let Some(bad) = names.iter().find(|name| !valid(name)) {
        bail!("nome de resource inválido: {bad:?}");
    }
    if env == Env::Sim {
        let action = format!("{action:?}").to_lowercase();
        return players.sim("manage", &json!({ "action": action, "names": names })).await;
    }
    let bridge = &players.one().bridge;
    if action == Action::Refresh {
        return Ok(json!({ "also": [], "failed": [], "output": run(bridge, "refresh", &[]).await? }));
    }
    let before = up(&list(players, env).await?);
    let mut output = String::new();
    if action != Action::Start {
        output += &run(bridge, "stop", names).await?;
    }
    let mut after = up(&list(players, env).await?);
    let mut also: Vec<String> = before.iter().filter(|name| !after.contains(*name) && !names.contains(name)).cloned().collect();
    also.sort();
    if action != Action::Stop {
        // Reiniciar uma derruba quem depende dela: no FXServer, elas ficariam paradas.
        output += &run(bridge, "start", names).await?;
        output += &run(bridge, "start", &also).await?;
        after = up(&list(players, env).await?);
        also.retain(|name| !after.contains(name));
    }
    let failed: Vec<_> = names.iter().filter(|name| after.contains(*name) == (action == Action::Stop)).collect();
    Ok(json!({ "also": also, "failed": failed, "output": output.trim() }))
}

/// O nome vai numa linha do console: nada que feche as aspas ou comece outro comando. A da bridge é do fxpilot.
fn valid(name: &str) -> bool {
    !name.is_empty() && name != "agent_bridge" && !name.starts_with('[') && !name.contains(|c: char| c.is_control() || "\";".contains(c))
}

fn up(list: &Value) -> HashSet<String> {
    let started = |r: &&Value| matches!(r["state"].as_str(), Some("started" | "starting"));
    list.as_array().into_iter().flatten().filter(started).filter_map(|r| r["name"].as_str().map(str::to_string)).collect()
}

async fn run(bridge: &Bridge, command: &str, names: &[String]) -> Result<String> {
    // Sem saída, o FXServer não responde: basta esperar um pouco.
    let wait = Duration::from_millis(1500);
    if names.is_empty() {
        return if command == "refresh" { bridge.rcon(command, wait).await } else { Ok(String::new()) };
    }
    let mut output = String::new();
    for name in names {
        output += &bridge.rcon(&format!("{command} \"{name}\""), wait).await?;
    }
    Ok(crate::logbuf::clean(&output).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nome_nao_leva_outro_comando() {
        for good in ["hud", "ox_lib", "core-inventory", "meu mod", "a.b"] {
            assert!(valid(good), "{good}");
        }
        for bad in ["", "agent_bridge", "[core]", "a\"; quit", "a;quit", "a\nquit"] {
            assert!(!valid(bad), "{bad}");
        }
    }

    #[test]
    fn no_ar_e_iniciada_ou_iniciando() {
        let list = json!([{ "name": "a", "state": "started" }, { "name": "b", "state": "starting" }, { "name": "c", "state": "stopped" }]);
        assert_eq!(up(&list), HashSet::from(["a".to_string(), "b".to_string()]));
    }
}
