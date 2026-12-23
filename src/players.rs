//! Player 1 e player 2 (um segundo FiveM no mesmo PC, `FiveM.exe -cl2`) e o executor do `game_run`,
//! que pode intercalar os dois num único lote.

use crate::bridge::Bridge;
use crate::config::Config;
use crate::game::{Game, Step};
use anyhow::Result;
use rmcp::schemars::{self, JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Instant;

/// Nos argumentos e na API é o número 1 ou 2.
#[derive(Deserialize, Default, Clone, Copy, PartialEq, Debug)]
#[serde(try_from = "i64")]
pub enum Player {
    #[default]
    One,
    Two,
}

impl TryFrom<i64> for Player {
    type Error = String;

    fn try_from(n: i64) -> Result<Self, String> {
        match n {
            1 => Ok(Player::One),
            2 => Ok(Player::Two),
            _ => Err(format!("player inválido: {n} (use 1 ou 2)")),
        }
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
        json_schema!({ "type": "integer", "enum": [1, 2] })
    }
}

impl Player {
    pub const ALL: [Player; 2] = [Player::One, Player::Two];

    pub fn number(self) -> u8 {
        match self {
            Player::One => 1,
            Player::Two => 2,
        }
    }

    pub fn other(self) -> Self {
        match self {
            Player::One => Player::Two,
            Player::Two => Player::One,
        }
    }

    /// Nome do client no status, no `env_control`, nas rotas de log e em `newErrors`.
    pub fn client_name(self) -> &'static str {
        match self {
            Player::One => "client",
            Player::Two => "client2",
        }
    }

    /// Nome do console das NUIs nas rotas de log e em `newErrors`.
    pub fn nui_name(self) -> &'static str {
        match self {
            Player::One => "nui",
            Player::Two => "nui2",
        }
    }
}

/// Um passo do `game_run`, opcionalmente em outro player.
#[derive(Deserialize, JsonSchema)]
pub struct RunStep {
    /// Player deste passo (1 ou 2). Sem ele, o `player` da chamada.
    #[serde(default)]
    #[schemars(with = "Player")]
    pub player: Option<Player>,
    #[serde(flatten)]
    pub step: Step,
}

pub struct Players {
    pub one: Game,
    pub two: Game,
}

impl Players {
    pub fn new(cfg: Arc<Config>) -> Result<Self> {
        // Uma bridge só: a instalação no servidor é uma e não pode rodar em paralelo.
        let bridge = Arc::new(Bridge::new(cfg.clone())?);
        Ok(Self { one: Game::new(cfg.clone(), bridge.clone(), Player::One)?, two: Game::new(cfg, bridge, Player::Two)? })
    }

    /// Pedido ao próprio simulador; só vale numa config simulada.
    pub async fn sim(&self, route: &str, body: &Value) -> Result<Value> {
        self.one.bridge.sim(route, body).await
    }

    pub fn get(&self, player: Player) -> &Game {
        match player {
            Player::One => &self.one,
            Player::Two => &self.two,
        }
    }

    /// Roda os passos em ordem e para no primeiro que falhar. Devolve o resultado de cada um,
    /// o estado final dos players usados e os erros novos dos logs. `settle_ms` vale só para o último passo.
    pub async fn run(&self, player: Player, steps: &[RunStep], settle_ms: u64) -> Value {
        let other = player.other();
        let mut involved = vec![player];
        if steps.iter().any(|s| s.player == Some(other)) {
            involved.push(other);
        }
        let mut marks = Vec::new();
        for (i, p) in involved.iter().enumerate() {
            // O log do servidor é o mesmo para os dois: só o primeiro marca.
            marks.push(self.get(*p).marks(i == 0).await);
        }
        let mut done = Vec::new();
        let mut stopped_at = None;
        for (i, RunStep { player: own, step }) in steps.iter().enumerate() {
            let p = own.unwrap_or(player);
            let started = Instant::now();
            let settle = if i + 1 == steps.len() { settle_ms } else { 0 };
            let (ok, result) = match self.get(p).step(step, settle).await {
                Ok(v) => (v.get("ok").and_then(Value::as_bool).unwrap_or(true), v),
                Err(e) => (false, json!({ "error": format!("{e:#}") })),
            };
            let mut entry = json!({ "do": step.name(), "ok": ok, "ms": started.elapsed().as_millis() as u64, "result": result });
            if p == Player::Two {
                entry["player"] = p.number().into();
            }
            done.push(entry);
            if !ok {
                stopped_at = Some(i);
                break;
            }
        }
        // Estados e logs são independentes: lidos ao mesmo tempo.
        let (state, other_state, logs) = tokio::join!(
            self.get(player).state(),
            async {
                match involved.len() > 1 {
                    true => Some(self.get(other).state().await),
                    false => None,
                }
            },
            futures_util::future::join_all(involved.iter().zip(&marks).map(|(p, marks)| self.get(*p).errors_since(marks))),
        );
        let mut out = json!({
            "ok": stopped_at.is_none(),
            "steps": done,
            "stoppedAt": stopped_at,
            "state": state,
        });
        out["newErrors"] = Value::Object(logs.into_iter().flatten().collect());
        if let Some(other_state) = other_state {
            // "state1" ou "state2": o estado do player que não é o da chamada.
            out[format!("state{}", other.number())] = other_state;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn player_vem_como_1_ou_2() {
        assert_eq!(serde_json::from_value::<Player>(json!(1)).unwrap(), Player::One);
        assert_eq!(serde_json::from_value::<Player>(json!(2)).unwrap(), Player::Two);
        let error = serde_json::from_value::<Player>(json!(3)).unwrap_err().to_string();
        assert!(error.contains("player inválido: 3 (use 1 ou 2)"), "{error}");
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
        for bad in [json!({ "do": "nao_existe", "player": 2 }), json!({ "do": "sleep", "ms": 1, "player": 3 })] {
            assert!(serde_json::from_value::<RunStep>(bad.clone()).is_err(), "{bad}");
        }
    }
}
