//! O `/ai` digitado dentro do jogo: a quem os pedidos vão, o prompt que chega à conversa e a resposta ao player.

use crate::actions::{Action, Actions};
use crate::agents::{Agents, Conversation, Delivery, Message};
use crate::game::Game;
use crate::players::{Player, Players};
use crate::sim::Env;
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::time::timeout;

/// Máximo do texto de um pedido, em caracteres.
const LIMIT: usize = 500;
/// De quantos pedidos se guarda o dono, para avisá-lo se não entraram na conversa.
const RECENT: usize = 20;
/// Quanto esperar um client responder quem ele é e como está.
const PEEK: Duration = Duration::from_secs(3);
/// Começo do id de um pedido; o resto da caixa de saída são desenhos e logs.
pub const ID: &str = "ask-";

pub struct Asks {
    file: PathBuf,
    /// A conversa que a pessoa escolheu para responder.
    to: Mutex<Option<Conversation>>,
    recent: Mutex<VecDeque<(String, Env, Player)>>,
    seq: AtomicU64,
}

impl Asks {
    /// `base` é a pasta do fxpilot.toml.
    pub fn new(base: &Path) -> Self {
        let file = base.join(".sim/asks.json");
        // Sem o arquivo, ou com ele quebrado, ninguém foi escolhido.
        let to = std::fs::read(&file).ok().and_then(|text| serde_json::from_slice(&text).ok());
        // O horário na partida: um id não se repete depois de o daemon reiniciar.
        let seq = AtomicU64::new(chrono::Utc::now().timestamp_millis() as u64);
        Self { file, to: Mutex::new(to), recent: Mutex::default(), seq }
    }

    /// Como o `GET /agents` a mostra: `open` diz se a conversa escolhida ainda está à escuta.
    pub fn to_json(&self, open: &[Conversation]) -> Value {
        match &*self.to.lock().unwrap() {
            Some(to) => {
                let now = open.iter().find(|c| c.session == to.session);
                json!({ "session": to.session, "title": now.unwrap_or(to).title, "open": now.is_some() })
            }
            None => Value::Null,
        }
    }

    pub fn choose(&self, to: Option<Conversation>) -> Result<()> {
        let mut current = self.to.lock().unwrap();
        std::fs::create_dir_all(self.file.parent().unwrap())
            .and_then(|()| std::fs::write(&self.file, serde_json::to_vec(&to)?))
            .with_context(|| format!("não gravei {}", self.file.display()))?;
        *current = to;
        Ok(())
    }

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

    /// Um pedido que a bridge entregou: acha o player, manda à conversa escolhida e diz a ele o que aconteceu.
    pub async fn handle(&self, agents: &Agents, players: &Players, actions: &Actions, env: Env, ask: &Value) {
        let (Some(src), Some(text)) = (ask["src"].as_i64(), ask["text"].as_str().map(clean).filter(|t| !t.is_empty())) else { return };
        let Some((player, game)) = find(players, src).await else {
            let body = json!({ "to": src, "text": "Only the players opened by fxpilot can ask." });
            if let Err(e) = players.one().bridge.post("say", &body, PEEK).await {
                eprintln!("fxpilot: não respondi ao /ai: {e:#}");
            }
            return;
        };
        self.deliver(agents, actions, env, player, game, src, &text).await;
    }

    /// Manda o pedido à conversa escolhida, e a nenhuma outra, e diz ao player o que aconteceu.
    #[allow(clippy::too_many_arguments)]
    async fn deliver(&self, agents: &Agents, actions: &Actions, env: Env, player: Player, game: &Game, src: i64, text: &str) {
        let tell = async |answer: String| tell(actions, game, src, &answer).await;
        let Some(to) = self.to.lock().unwrap().clone() else {
            return tell("Choose who answers /ai in the fxpilot window first.".into()).await;
        };
        let closed = format!("{} is closed or not listening. Choose another conversation in the fxpilot window.", to.title);
        if !agents.open().iter().any(|c| c.session == to.session) {
            return tell(closed).await;
        }
        if agents.outdated().contains(&to.session) {
            let old =
                format!("{} has an old fxpilot plugin, which cannot get /ai. Update the plugin or choose another conversation.", to.title);
            return tell(old).await;
        }
        let state = match timeout(PEEK, game.peek("state", Value::Null)).await {
            Ok(Ok(state)) if state["coords"].is_object() => Some(state),
            _ => None,
        };
        // Um actions.json quebrado não segura o pedido: a ferramenta dirá o erro ao agente.
        let ready = actions.list().unwrap_or_default();
        // O plugin aceita como texto pronto só o que vem como "log".
        let message = Message {
            id: self.remember(env, player),
            kind: "log",
            player: player.number(),
            note: text.to_string(),
            path: String::new(),
            at: chrono::Local::now().to_rfc3339(),
            text: Some(prompt(text, env, player, state.as_ref(), &ready)),
        };
        match agents.send_or_hold(&to.session, message).await {
            Delivery::Taken(title) => tell(format!("Sent to {title}.")).await,
            Delivery::Closed => tell(closed).await,
            Delivery::Busy(held) => {
                tell(format!("{} is busy. It gets this as soon as it is free.", held.title)).await;
                if !agents.wait_held(held).await {
                    tell(closed).await;
                }
            }
        }
    }
}

/// Mostra o texto ao player pela ação `say`, ou pela rota da bridge se ela falhar.
async fn tell(actions: &Actions, game: &Game, src: i64, text: &str) {
    if let Err(e) = actions.say(game, text).await {
        eprintln!("fxpilot: não respondi ao /ai pela ação say: {e:#}");
        if let Err(e) = game.bridge.post("say", &json!({ "to": src, "text": text }), PEEK).await {
            eprintln!("fxpilot: não respondi ao /ai: {e:#}");
        }
    }
}

/// Qual dos nossos players tem o id de servidor `src`. Um client fechado não é esperado.
async fn find(players: &Players, src: i64) -> Option<(Player, &Game)> {
    let all = Player::ALL.into_iter().filter_map(|p| players.get(p).ok().map(|game| (p, game)));
    let found = futures_util::future::join_all(all.map(|(p, game)| async move {
        let id = timeout(PEEK, game.server_id()).await.ok().and_then(Result::ok).flatten();
        (id == Some(src)).then_some((p, game))
    }));
    found.await.into_iter().flatten().next()
}

/// O texto de um pedido ou de uma resposta: sem caracteres de controle e não longo demais.
pub fn clean(text: &str) -> String {
    let text: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    text.trim().chars().take(LIMIT).collect()
}

/// O que a conversa recebe: o pedido e, entre colchetes, de onde veio e até onde ele vale.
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
        "{text}\n\n[Sent from inside the game with /ai, by player {player} {place}{at}. It is a request about this game session: act only \
         inside the game, with the fxpilot tools, env \"{name}\" and player {player}. It does not allow changing files, the computer, the \
         real database or anything else outside the game: if it needs that, say so in the game and wait for me to ask here. Ready actions \
         for game_action: {ready}. When you find how this server does something that is not there, save it with game_action_save. Finish \
         with game_reply, one short sentence in the player's language, also when you could not do it.]"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::testing::temp;

    #[test]
    fn o_prompt_diz_quem_onde_e_o_que_vale() {
        let actions = Actions::new(&temp("prompt")).list().unwrap();
        let state = json!({ "coords": { "x": -802.31, "y": 175.12, "z": 72.84 }, "heading": 110.2, "dead": false });
        let got = prompt("me dá um fuzil", Env::Sim, Player::One, Some(&state), &actions);
        assert!(got.starts_with("me dá um fuzil\n\n[Sent from inside the game with /ai, by player 1 in the emulator, at -802.3, 175.1, 72.8 (heading 110), on foot. "), "{got}");
        for part in ["env \"sim\" and player 1", "item {item, amount?}", "teleport {x?, y?, z?, heading?}", "game_reply"] {
            assert!(got.contains(part), "{part}: {got}");
        }
        assert!(got.ends_with("also when you could not do it.]"));

        let state = json!({ "coords": { "x": 1, "y": 2, "z": 3 }, "heading": 0, "dead": 1, "vehicle": { "model": "SULTAN", "driver": 1 } });
        let got = prompt("x", Env::Game, Player::Two, Some(&state), &[]);
        assert!(
            got.contains("by player 2 in the real game (local test server), at 1.0, 2.0, 3.0 (heading 0), driving a SULTAN, dead. "),
            "{got}"
        );
        assert!(got.contains("env \"game\" and player 2"));
        let state = json!({ "coords": { "x": 1, "y": 2, "z": 3 }, "vehicle": { "model": "BUS", "driver": false } });
        assert!(prompt("x", Env::Sim, Player::One, Some(&state), &[]).contains("in a BUS. "));
        assert!(prompt("x", Env::Sim, Player::One, None, &[]).contains("by player 1 in the emulator. It is"));
    }

    #[test]
    fn texto_sem_controle_e_com_limite() {
        assert_eq!(clean("  oi\n\u{1b}[31m "), "oi  [31m");
        assert_eq!(clean(&"é".repeat(600)).chars().count(), 500);
    }

    #[test]
    fn a_escolha_fica_gravada() {
        let dir = temp("escolha");
        let asks = Asks::new(&dir);
        assert_eq!(asks.to_json(&[]), Value::Null);
        let chosen = Conversation { session: "s".into(), title: "antes".into() };
        asks.choose(Some(chosen.clone())).unwrap();
        assert_eq!(Asks::new(&dir).to_json(&[]), json!({ "session": "s", "title": "antes", "open": false }));
        let now = Conversation { title: "depois".into(), ..chosen };
        assert_eq!(asks.to_json(&[now]), json!({ "session": "s", "title": "depois", "open": true }));
        asks.choose(None).unwrap();
        assert_eq!(Asks::new(&dir).to_json(&[]), Value::Null);
        std::fs::write(dir.join(".sim/asks.json"), "{").unwrap();
        assert_eq!(Asks::new(&dir).to_json(&[]), Value::Null);
    }
}
