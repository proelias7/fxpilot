# Using fxpilot

How to show your agent what you mean, ask for things while you play, and test with two players. The modes and what the Emulator does are in [emulator.md](emulator.md).

## Show the agent what you mean

**Draw** (in the top bar) freezes the preview so you can draw on top of any player in it. **Send** delivers the annotated image to the agent, which reads it with `user_drawing`, and also copies it to the clipboard. With several players in the preview, the agent gets the view you drew on, or the whole preview, with the name of each player, when you drew on more than one.

In Game mode, **Control** (in the bar of the docked game) hands your keyboard and mouse to the game, until you press **Ctrl+F1** or left Ctrl+Alt, or switch windows. In the emulator, a click on a view already gives it your keyboard; **Control**, in the bar of the view next to the camera buttons, also locks the mouse to it, so that moving the mouse turns the camera; the button stays filled while it does. **Ctrl+F1**, left Ctrl+Alt or switching windows turns it off and gives the mouse back; only another click on Control locks it again. An interface with the cursor, the map and the F8 console borrow it while they are open, and Ctrl+F1 there keeps it from going back to the player.

### Straight to the open conversation

Draw, type in the balloon and press Enter. The message goes to the conversation you choose. How it gets there depends on your agent:

- **Claude Code**, with the [plugin](agents.md#claude-code-plugin): it arrives by itself in an open conversation of the project, as a prompt.
- **Claude app**: fxpilot pastes it into the window you pick.
- **Any other agent**: it arrives with the result of the agent's next fxpilot tool call, or right away while the agent is waiting with `user_drawing`. Ask it to "wait for my drawing".

The **To** list under your message says who gets it: the open conversations on this PC (Claude Code with the plugin, and any agent that is waiting), the open windows of the Claude desktop app, or nobody (the drawing is only saved). fxpilot never picks one for you. It remembers your choice for each server and asks again when that conversation is not open, or when two have the same name. It also asks for a message, so the agent does not have to guess what you want.

Pick a window of the Claude app when you are talking to Claude in the cloud, or the plugin is not installed: fxpilot pastes the image and your message there and sends them. It takes the keyboard for a few seconds, never touches a draft you left in the chat, sends nothing if the window moved to another conversation, and tells you when it could not send. In that case the drawing stays pending and the agent reads it with `user_drawing`.

Log lines work the same way: select them in the log panel, type in the balloon that opens next to them and press Enter. The agent gets the lines, which log they came from (server, client or NUI, player 1 or 2, simulator or real game) and your message, and the same **To** list says who gets them. Ctrl+C still copies the selection.

The plugin finds the daemon through `~/.fxpilot/daemons/<port>.json` (`%USERPROFILE%` on Windows), written when the daemon starts. It holds the local API token, so do not share it.

### Agents without the plugin

Codex, Cursor, Gemini CLI, OpenCode, Copilot and remote agents (for example one that reaches your PC through a connector and runs `fxpilot call`) get the drawing in tool results:

- Unseen drawings are appended to the result of any successful tool call, after its own content.
- While you are testing, the agent can wait for your next one with `user_drawing` and `{"wait_s": 50}`; the interface reports it as sent.
- With `"agent": "Codex"` too (a short name, always the same), it shows under that name in the **To** list, also across `fxpilot call` processes, and stays listed for 5 minutes after its last wait, so you can choose it in the window. A request made with **Ask your agent** while it is busy waits for it; drawings and log lines do not, and stay pending as before.
- It may use another `fxpilot.toml`: if a daemon of the same `server.dir` is already on the same `daemon.listen` (found through the file above, under the same user), it shares that daemon's token and drawings, and never restarts or stops it over a version difference.

## Ask for help while you play

Ask in the conversation with your agent, in your own words ("give me a rifle"), or click the chat icon on a player's bar in the preview: a field opens in the bar, without covering the game. Type and press Enter. There is no command to type in the game and nothing to turn on.

From the preview, the request goes with which player it is about, where they are and whether they are in a vehicle, to the conversation shown next to the field. It is the same **To** choice as for drawings and log lines, and it is remembered. The agent acts through the MCP and answers in the game too.

- A Claude Code conversation needs the [plugin](agents.md#claude-code-plugin) 0.1.2 or newer; the list marks the older ones. A window of the Claude app needs no plugin: fxpilot pastes the request there.
- An agent waiting with `user_drawing`, `wait_s` and `agent` (a short name) stays in the list for 5 minutes between calls: while it is busy, the request waits for it.
- Nothing is sent without a chosen conversation, and never to another one: if it closed, the window says so.

The agent has ready actions in `game_action`: `teleport`, `heal`, `vehicle`, `vehicle_fix`, `vehicle_flip`, `vehicle_delete`, `weapon`, `clothes`, `model`, `object`, `clear`, `item` and `money` (the last two for ox_inventory, qb/qbx, ESX and vRP). When your server does one of them differently, the agent saves it with `game_action_save` in `actions.json`, next to `fxpilot.toml`; you can edit that file. A saved action replaces the built-in one of the same name, and a saved `say` (args `{text}`) shows the answers in your own chat.

Some garage scripts turn the engine off in any vehicle that lacks what their own garage sets on it: a mark, a key or fuel. `vehicle` then says so in `note`. A saved action named `vehicle_created` (side `server`) runs on each vehicle that the built-in `vehicle` creates, with `vehicle` = the entity (and `a` and `src`), before the player gets in:

```json
{
  "vehicle_created": {
    "description": "What this server's garage sets on a vehicle",
    "side": "server",
    "code": "Entity(vehicle).state:set('hotwired', true, true)"
  }
}
```

`hotwired` is only an example: the key must be the one your server's garage writes. The file is read on every use, so no restart is needed.

## Testing multiplayer with a second player

In the emulator, `game_connect` with `player` 2, 3 or 4 is all it takes, and each one is its own account. The rest of this section is about the real game.

FiveM can run a second client on the same PC (`FiveM.exe -cl2`), and fxpilot drives both.

> **Experimental.** The second FiveM sometimes hangs while loading, right after it connects to the server. If `game_connect` with `{"env": "game", "player": 2}` takes more than 2 minutes, close it with `env_control` (`target: client2`, `action: stop`) and open it again.

1. `game_connect` with `{"env": "game"}` opens player 1.
2. `game_connect` with `{"env": "game", "player": 2}` opens player 2. Player 1 must already be open: both use DevTools port 13172, the first client gets `127.0.0.1` and the second falls back to IPv6 `[::1]` (`client.devtools2`).
3. On player 2's character screen, pick **another** character with `nui_snapshot` and `nui_click` with `"player": 2`. Both clients share the same license, and loading the same character on both gets one kicked.
4. Pass `env: "game"` and `player` to any client tool (`game_*`, `nui_*`, `logs`), or per step in `game_run` to interleave the two in one batch:

```json
{ "steps": [
  { "do": "command", "command": "trade" },
  { "do": "nui_click", "resource": "trade", "text": "Accept", "player": 2 }
], "env": "game" }
```

`env_control` with `target: client2` starts, stops or restarts only player 2; `client` only player 1. `all` never opens player 2, but its `stop` and `restart` close it. `env_status` reports it as `client2`.

Some frameworks reject a second connection with the same license: you may need to turn that duplicate-license check off on the development server.

fxpilot opens player 2 through a shortcut it writes next to `fxpilot.toml` (`fxpilot-player2.lnk`). The two clients share `gta5_settings.xml`, so the light profile is restored only after both are closed.

## Caveats

- A number coming from JSON reaches Lua as an integer. Before passing it to a native with a float parameter, add `+ 0.0`.
- Stopping the daemon while it owns the server leaves FXServer with nowhere to write. Stop the server first (`env_control`).
- `db_restore` overwrites the current database with the snapshot.
