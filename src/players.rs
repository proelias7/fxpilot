//! Os players: até 4 no Emulator, e 2 no Game (o segundo FiveM no mesmo PC, `FiveM.exe -cl2`). E o executor do
//! `game_run`, que pode intercalá-los num único lote.

use crate::bridge::Bridge;
use crate::config::Config;
use crate::game::{Game, Step};
use anyhow::{Context, Result};
use rmcp::schemars::{self, JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Instant;

/// Nos argumentos e na API é o número, de 1 a 4.
#[derive(Deserialize, Default, Clone, Copy, PartialEq, Debug)]
#[serde(try_from = "i64")]
pub enum Player {
    #[default]
    One,
    Two,
    Three,
    Four,
}

impl TryFrom<i64> for Player {
    type Error = String;

    fn try_from(n: i64) -> Result<Self, String> {
        Self::ALL
            .into_iter()
            .find(|p| i64::from(p.number()) == n)
            .ok_or_else(|| format!("player inválido: {n} (use de 1 a {})", Self::ALL.len()))
    }
}

impl JsonSchema for Player {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "Player".into()
    }

    fn inline_schema() -> bool {
        true
    }

    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({ "type": "integer", "enum": Self::ALL.map(Self::number) })
    }
}

impl Player {
    pub const ALL: [Player; 4] = [Player::One, Player::Two, Player::Three, Player::Four];
    /// Os do Game: o FiveM não abre uma terceira instância no mesmo PC.
    pub const REAL: [Player; 2] = [Player::One, Player::Two];

    pub fn number(self) -> u8 {
        self as u8 + 1
    }

    /// Nome do client no status, no `env_control`, nas rotas de log e em `newErrors`.
    pub fn client_name(self) -> &'static str {
        ["client", "client2", "client3", "client4"][self as usize]
    }

    /// Nome do console das NUIs nas rotas de log e em `newErrors`.
    pub fn nui_name(self) -> &'static str {
        ["nui", "nui2", "nui3", "nui4"][self as usize]
    }
}

/// Um passo do `game_run`, opcionalmente em outro player.
#[derive(Deserialize, JsonSchema)]
pub struct RunStep {
    /// Player deste passo (1 a 4; no game, 1 ou 2). Sem ele, o `player` da chamada.
    #[serde(default)]
    #[schemars(with = "Player")]
    pub player: Option<Player>,
    #[serde(flatten)]
    pub step: Step,
}

pub struct Players {
    games: Vec<Game>,
}

impl Players {
    pub fn new(cfg: Arc<Config>) -> Result<Self> {
        // Uma bridge só: a instalação no servidor é uma e não pode rodar em paralelo.
        let bridge = Arc::new(Bridge::new(cfg.clone())?);
        let players: &[Player] = if cfg.simulated { &Player::ALL } else { &Player::REAL };
        Ok(Self { games: players.iter().map(|p| Game::new(cfg.clone(), bridge.clone(), *p)).collect::<Result<_>>()? })
    }

    /// O player 1, que também fala pelo servidor.
    pub fn one(&self) -> &Game {
        &self.games[0]
    }

    /// Pedido ao próprio simulador; só vale numa config simulada.
    pub async fn sim(&self, route: &str, body: &Value) -> Result<Value> {
        self.one().bridge.sim(route, body).await
    }

    pub fn get(&self, player: Player) -> Result<&Game> {
        self.games
            .get(player as usize)
            .with_context(|| format!("o Game só tem os players 1 e 2; o player {} existe só no Emulator (env \"sim\")", player.number()))
    }

    /// Roda os passos em ordem e para no primeiro que falhar. Devolve o resultado de cada um,
    /// o estado final dos players usados e os erros novos dos logs. `settle_ms` vale só para o último passo.
    pub async fn run(&self, player: Player, steps: &[RunStep], settle_ms: u64) -> Result<Value> {
        // O da chamada vem primeiro, e cada um dos outros uma vez.
        let mut involved = vec![(player, self.get(player)?)];
        for other in steps.iter().filter_map(|s| s.player) {
            if !involved.iter().any(|(p, _)| *p == other) {
                involved.push((other, self.get(other)?));
            }
        }
        let mut marks = Vec::new();
        for (i, (_, game)) in involved.iter().enumerate() {
            // O log do servidor é o mesmo para todos: só o primeiro marca.
            marks.push(game.marks(i == 0).await);
        }
        let mut done = Vec::new();
        let mut stopped_at = None;
        for (i, RunStep { player: own, step }) in steps.iter().enumerate() {
            let p = own.unwrap_or(player);
            let started = Instant::now();
            let settle = if i + 1 == steps.len() { settle_ms } else { 0 };
            let (ok, result) = match self.get(p)?.step(step, settle).await {
                Ok(v) => (v.get("ok").and_then(Value::as_bool).unwrap_or(true), v),
                Err(e) => (false, json!({ "error": format!("{e:#}") })),
            };
            let mut entry = json!({ "do": step.name(), "ok": ok, "ms": started.elapsed().as_millis() as u64, "result": result });
            if p != Player::One {
                entry["player"] = p.number().into();
            }
            done.push(entry);
            if !ok {
                stopped_at = Some(i);
                break;
            }
        }
        // Estados e logs são independentes: lidos ao mesmo tempo.
        let (states, logs) = tokio::join!(
            futures_util::future::join_all(involved.iter().map(|(_, game)| game.state())),
            futures_util::future::join_all(involved.iter().zip(&marks).map(|((_, game), marks)| game.errors_since(marks))),
        );
        let mut out = json!({
            "ok": stopped_at.is_none(),
            "steps": done,
            "stoppedAt": stopped_at,
        });
        for (i, ((p, _), state)) in involved.iter().zip(states).enumerate() {
            // "state" é o do player da chamada; "state1" a "state4", os dos outros.
            let name = if i == 0 { "state".to_string() } else { format!("state{}", p.number()) };
            out[name] = state;
        }
        out["newErrors"] = Value::Object(logs.into_iter().flatten().collect());
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn player_vem_como_1_a_4() {
        assert_eq!(serde_json::from_value::<Player>(json!(1)).unwrap(), Player::One);
        assert_eq!(serde_json::from_value::<Player>(json!(2)).unwrap(), Player::Two);
        assert_eq!(serde_json::from_value::<Player>(json!(4)).unwrap(), Player::Four);
        for bad in [0, 5] {
            let error = serde_json::from_value::<Player>(json!(bad)).unwrap_err().to_string();
            assert!(error.contains(&format!("player inválido: {bad} (use de 1 a 4)")), "{error}");
        }
        assert!(serde_json::from_value::<Player>(json!("2")).is_err());
    }

    #[test]
    fn passos_do_game_run_aceitam_player() {
        let steps: Vec<RunStep> = serde_json::from_value(json!([
            { "do": "command", "command": "trocar" },
            { "do": "nui_click", "resource": "troca", "text": "Aceitar", "player": 2 },
            { "do": "controls", "controls": [{ "id": 31, "value": -1 }], "ms": 500, "player": 1 },
        ]))
        .unwrap();
        assert_eq!(steps.iter().map(|s| s.step.name()).collect::<Vec<_>>(), ["command", "nui_click", "controls"]);
        assert_eq!(steps.iter().map(|s| s.player).collect::<Vec<_>>(), [None, Some(Player::Two), Some(Player::One)]);
        for bad in [json!({ "do": "nao_existe", "player": 2 }), json!({ "do": "sleep", "ms": 1, "player": 5 })] {
            assert!(serde_json::from_value::<RunStep>(bad.clone()).is_err(), "{bad}");
        }
    }
}
