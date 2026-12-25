//! O pedido de ajuda feito pelo botão do preview: o prompt que chega à conversa, com quem pediu e onde ele está no jogo.

use crate::actions::{Action, Actions};
use crate::agents::Message;
use crate::game::Game;
use crate::players::Player;
use crate::sim::Env;
use anyhow::{Result, ensure};
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::time::timeout;

/// Máximo do texto de um pedido, em caracteres.
const LIMIT: usize = 2000;
/// De quantos pedidos se guarda o dono, para avisá-lo se não entraram na conversa.
const RECENT: usize = 20;
/// Quanto esperar o client responder como está.
const PEEK: Duration = Duration::from_secs(3);
/// Começo do id de um pedido; o resto da caixa de saída são desenhos e logs.
pub const ID: &str = "ask-";

pub struct Asks {
    recent: Mutex<VecDeque<(String, Env, Player)>>,
    seq: AtomicU64,
}

impl Default for Asks {
    fn default() -> Self {
        // O horário na partida: um id não se repete depois de o daemon reiniciar.
        Self { recent: Mutex::default(), seq: AtomicU64::new(chrono::Utc::now().timestamp_millis() as u64) }
    }
}

impl Asks {
    /// O dono do pedido `id`, se é um dos últimos.
    pub fn owner(&self, id: &str) -> Option<(Env, Player)> {
        self.recent.lock().unwrap().iter().find(|(known, ..)| known == id).map(|(_, env, player)| (*env, *player))
    }

    fn remember(&self, env: Env, player: Player) -> String {
        let id = format!("{ID}{}", self.seq.fetch_add(1, Ordering::Relaxed));
        let mut recent = self.recent.lock().unwrap();
        recent.push_back((id.clone(), env, player));
        if recent.len() > RECENT {
            recent.pop_front();
        }
        id
    }

    /// A mensagem pronta para uma conversa. Um game que não responde não segura o pedido: ele vai sem a posição.
    pub async fn message(&self, actions: &Actions, game: &Game, env: Env, player: Player, text: &str) -> Result<Message> {
        let text = clean(text);
        ensure!(!text.is_empty(), "write what you need first");
        let state = match timeout(PEEK, game.peek("state", Value::Null)).await {
            Ok(Ok(state)) if state["coords"].is_object() => Some(state),
            _ => None,
        };
        // Um actions.json quebrado não segura o pedido: a ferramenta dirá o erro ao agente.
        let ready = actions.list().unwrap_or_default();
        Ok(Message {
            id: self.remember(env, player),
            // O plugin aceita como texto pronto só o que vem como "log".
            kind: "log",
            player: player.number(),
            path: String::new(),
            at: chrono::Local::now().to_rfc3339(),
            text: Some(prompt(&text, env, player, state.as_ref(), &ready)),
            note: text,
        })
    }
}

/// O texto de um pedido ou de uma resposta: sem caracteres de controle e não longo demais.
pub fn clean(text: &str) -> String {
    let text: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    text.trim().chars().take(LIMIT).collect()
}

/// O que a conversa recebe: o pedido e, entre colchetes, de onde veio e com que agir.
fn prompt(text: &str, env: Env, player: Player, state: Option<&Value>, actions: &[Action]) -> String {
    let (place, name) = match env {
        Env::Sim => ("in the emulator", "sim"),
        Env::Game => ("in the real game (local test server)", "game"),
    };
    let player = player.number();
    let at = state.map(|s| {
        let n = |v: &Value| v.as_f64().unwrap_or(0.0);
        let yes = |v: &Value| v.as_bool().unwrap_or_else(|| v.as_i64().is_some_and(|n| n != 0));
        let c = &s["coords"];
        let how = match s["vehicle"]["model"].as_str() {
            Some(model) if yes(&s["vehicle"]["driver"]) => format!("driving a {model}"),
            Some(model) => format!("in a {model}"),
            None => "on foot".into(),
        };
        let dead = if yes(&s["dead"]) { ", dead" } else { "" };
        format!(", at {:.1}, {:.1}, {:.1} (heading {:.0}), {how}{dead}", n(&c["x"]), n(&c["y"]), n(&c["z"]), n(&s["heading"]))
    });
    let at = at.unwrap_or_default();
    let ready: Vec<String> = actions.iter().filter(|a| a.name != "say").map(Action::hint).collect();
    let ready = ready.join(", ");
    format!(
        "{text}\n\n[Sent from the fxpilot preview, about player {player} {place}{at}. To act in the game use the fxpilot tools with env \
         \"{name}\" and player {player}. Ready actions for game_action: {ready}. When you find how this server does something that is not \
         there, save it with game_action_save. I am looking at the game: when you finish, also say it there with game_reply, one short \
         sentence in my language, even if you could not do it.]"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::testing::temp;
    use serde_json::json;

    #[test]
    fn o_prompt_diz_quem_onde_e_como_agir() {
        let actions = Actions::new(&temp("prompt")).list().unwrap();
        let state = json!({ "coords": { "x": -802.31, "y": 175.12, "z": 72.84 }, "heading": 110.2, "dead": false });
        let got = prompt("me dá um fuzil", Env::Sim, Player::One, Some(&state), &actions);
        assert!(got.starts_with("me dá um fuzil\n\n[Sent from the fxpilot preview, about player 1 in the emulator, at -802.3, 175.1, 72.8 (heading 110), on foot. "), "{got}");
        for part in ["env \"sim\" and player 1", "item {item, amount?}", "teleport {x?, y?, z?, heading?}", "game_reply"] {
            assert!(got.contains(part), "{part}: {got}");
        }
        assert!(got.ends_with("even if you could not do it.]"));

        let state = json!({ "coords": { "x": 1, "y": 2, "z": 3 }, "heading": 0, "dead": 1, "vehicle": { "model": "SULTAN", "driver": 1 } });
        let got = prompt("x", Env::Game, Player::Two, Some(&state), &[]);
        assert!(
            got.contains("about player 2 in the real game (local test server), at 1.0, 2.0, 3.0 (heading 0), driving a SULTAN, dead. "),
            "{got}"
        );
        assert!(got.contains("env \"game\" and player 2"));
        let state = json!({ "coords": { "x": 1, "y": 2, "z": 3 }, "vehicle": { "model": "BUS", "driver": false } });
        assert!(prompt("x", Env::Sim, Player::One, Some(&state), &[]).contains("in a BUS. "));
        assert!(prompt("x", Env::Sim, Player::One, None, &[]).contains("about player 1 in the emulator. To act"));
    }

    #[test]
    fn texto_sem_controle_e_com_limite() {
        assert_eq!(clean("  oi\n\u{1b}[31m "), "oi  [31m");
        assert_eq!(clean(&"é".repeat(2100)).chars().count(), 2000);
    }
}
