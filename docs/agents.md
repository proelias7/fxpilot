# AI agents

fxpilot is a standard MCP server (stdio), so its tools work the same in any agent that supports MCP. The [installer](../INSTALL.md) registers it in your project for these:

| Agent | Flag | File it writes |
|---|---|---|
| Claude Code | `--claude` | `.mcp.json` (or use the [plugin](#claude-code-plugin)) |
| Codex | `--codex` | `.codex/config.toml` |
| Cursor | `--cursor` | `.cursor/mcp.json` |
| Gemini CLI | `--gemini` | `.gemini/settings.json` |
| OpenCode | `--opencode` | `opencode.json` |
| GitHub Copilot | `--copilot` | `.mcp.json` |

For version 0.2.0, the generated files were loaded in Claude Code, Codex and OpenCode, and fxpilot connected in all three. The files for Cursor, Gemini CLI and Copilot follow the format in their documentation, but were not opened in those apps yet. If one of them does not find fxpilot, please [open an issue](https://github.com/proelias7/fxpilot/issues).

## What only works with Claude for now

| | Claude Code with the plugin | Claude app window | Other agents |
|---|---|---|---|
| All the tools | yes | yes, with the MCP | yes |
| Drawings, log lines and **Ask your agent** requests | arrive by themselves, as a prompt | pasted into the window you pick | drawings and log lines arrive with the next tool call; while the agent waits with `user_drawing`, all three arrive at once |

In the other agents, ask for it in the chat: "wait for my drawing". The agent shows up in the **To** list of the fxpilot window while it waits. Details in [usage.md](usage.md#show-the-agent-what-you-mean).

## Claude Code plugin

```
/plugin install fxpilot --marketplace proelias7/fxpilot
```

In the desktop app: **+** next to the prompt box, **Plugins**, **Add marketplace** with `proelias7/fxpilot`, then add **fxpilot**. The tools need Node.js 18+ on the `PATH` and the Emulator needs 24.16+. fxmind is not required.

- **The fxpilot tools.** Open Claude Code in your server project and ask it to run your resources. They run in the Emulator, with no FiveM or FXServer. If there is no `fxpilot.toml` yet, the plugin offers `fxpilot_setup`: it writes `.fxpilot/fxpilot.toml` from what it finds, uses the [basic server](emulator.md#basic-server) if it finds no server folder (what Game mode still lacks is just reported), and downloads the latest release into `~/.fxpilot/bin/` (checked against its SHA-256). An existing `fxpilot.toml` (project folder, `.fxpilot/`, `.fxmind/fxpilot/`, or up to three folders above) and an existing executable are used as they are. `FXPILOT_CONFIG` and `FXPILOT_EXE` point at specific ones.
- **Your drawings** arrive as your message in the open conversation ([details](usage.md#straight-to-the-open-conversation)).

If fxmind's `fivem` pack or your own `fxpilot` MCP entry already serves the tools in a project, the plugin does not serve them a second time (`FXPILOT_PLUGIN_MCP=1` forces it).

## With fxmind (optional)

[fxmind](https://github.com/proelias7/fxmind) gives your agent a memory of the project, and has an optional FiveM pack that also sets fxpilot up. In a project with fxmind and the `fivem` pack:

```powershell
fxmind fivem install
```

It downloads the pinned fxpilot release into `~/.fxmind/tools/fxpilot/`, writes `.fxmind/fxpilot/fxpilot.toml` from what it finds in the project (server folder, FXServer, cfg, FiveM client, MariaDB) and adds `server_mode "development"` to the dev cfg. The fxpilot tools (`game_run`, `nui_click`, `env_control`, ...) are then served by the fxmind MCP itself, with no second MCP to register. Values it cannot find stay as `<...>` in that file and `fxmind_fivem_status` lists them.

## Register by hand

For an agent the installer does not cover, or a global registration. `<exe>` is the full path of `fxpilot.exe` and `<toml>` the full path of `fxpilot.toml`. Merge the `fxpilot` entry into an existing file instead of replacing it.

| Agent | Config location (project or global) | Format |
|---|---|---|
| **Claude Code** | `claude mcp add` or `.mcp.json` | CLI / `mcpServers` JSON |
| **Cursor** | `.cursor\mcp.json` or `%USERPROFILE%\.cursor\mcp.json` | `mcpServers` JSON |
| **Gemini CLI** | `.gemini\settings.json` or `%USERPROFILE%\.gemini\settings.json` | `mcpServers` JSON |
| **Antigravity** | `%USERPROFILE%\.gemini\config\mcp_config.json` *(not `antigravity\mcp_config.json`)* | `mcpServers` JSON |
| **Windsurf** | `%USERPROFILE%\.codeium\windsurf\mcp_config.json` | `mcpServers` JSON |
| **Codex** | `codex mcp add`, `.codex\config.toml`, or `%USERPROFILE%\.codex\config.toml` | CLI / TOML |
| **Grok** | `grok mcp add`, `.grok\config.toml`, or `%USERPROFILE%\.grok\config.toml` *(also reads `.mcp.json`)* | CLI / TOML |
| **OpenCode** | `opencode.json` or `%USERPROFILE%\.config\opencode\opencode.json` | `opencode` JSON |
| **GitHub Copilot** (VS Code and CLI) | `.mcp.json` or `%USERPROFILE%\.copilot\mcp-config.json` | `mcpServers` JSON |

**CLI commands** (run in the server project folder for local/project scope):

```powershell
# Claude Code
claude mcp add fxpilot --scope local -- "<exe>" --config "<toml>" mcp

# Codex
codex mcp add fxpilot -- "<exe>" --config "<toml>" mcp

# Grok
grok mcp add fxpilot -- "<exe>" --config "<toml>" mcp
```

**`mcpServers` JSON** (Claude Code, Copilot, Cursor, Gemini CLI, Antigravity, Windsurf):

For **Antigravity**, always write to `%USERPROFILE%\.gemini\config\mcp_config.json` — do **not** put it in `%USERPROFILE%\.gemini\antigravity\mcp_config.json` (an empty file may exist there, which Antigravity ignores).

```json
{
  "mcpServers": {
    "fxpilot": {
      "command": "<exe>",
      "args": ["--config", "<toml>", "mcp"]
    }
  }
}
```

**TOML** (Codex `.codex\config.toml`, Grok `.grok\config.toml`):

```toml
[mcp_servers.fxpilot]
command = "<exe>"
args = ["--config", "<toml>", "mcp"]
```

**OpenCode** (version 2 also takes the entry under `mcp.servers`; `opencode.json` in the server project folder, or `%USERPROFILE%\.config\opencode\opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "fxpilot": {
      "type": "local",
      "command": ["<exe>", "--config", "<toml>", "mcp"],
      "enabled": true
    }
  }
}
```

**Older VS Code** (`.vscode\mcp.json`, deprecated by VS Code in favor of `.mcp.json`):

```json
{
  "servers": {
    "fxpilot": {
      "type": "stdio",
      "command": "<exe>",
      "args": ["--config", "<toml>", "mcp"]
    }
  }
}
```

Codex and Gemini CLI ignore the files of a project folder you have not marked as trusted.

## Without MCP (shell only)

An agent that only has a shell does not need to write its own MCP client: `call` runs one tool and exits.

```powershell
$fx = "<exe>"
$toml = "<toml>"

& $fx --config $toml call                      # lists the tools, their arguments (* = required) and descriptions
& $fx --config $toml call env_status
& $fx --config $toml call game_connect         # starts the Emulator and joins

# Game mode only
'{"target":"server","action":"start"}' | & $fx --config $toml call env_control -
'{"env":"game"}' | & $fx --config $toml call game_connect -   # opens FiveM and the interface, and joins the server
Set-Content -Path args.json -Encoding utf8 -Value '{"target":"client","action":"start"}'
& $fx --config $toml call env_control '@args.json'
```

The arguments are a JSON object: inline, `@file` (UTF-8), `-` (stdin) or omitted. **Windows PowerShell 5.1 strips the inner double quotes of arguments passed to executables**, so use `@file` or pipe to `-` instead of inline JSON. Keep `'@args.json'` quoted (a bare `@args` is PowerShell splatting). When piping text with accents, use `@file`.

Text results go to stdout; images are saved as `.jpg` in `screenshots/` next to `fxpilot.toml` and only the path is printed. If the tool fails, the message goes to stderr and the exit code is 1. Each call is a new process, so nothing is remembered between calls: pass `resource` to `nui_type`, or group the steps in one `game_run`.

**Open the server and FiveM only through fxpilot** (`env_control`, `game_connect`). Never launch `FiveM.exe`, a `fivem://` link or the server `.bat` yourself: the game would float outside the interface, without logs.

## Tools

| Group | Tools |
|---|---|
| Game | `game_state`, `game_lua`, `game_run`, `game_screenshot`, `game_connect`, `user_drawing`, `game_action`, `game_action_save`, `game_reply`, `coords_check` (emulator maps), `perf_check` (emulator), `game_trace` (emulator), `asset_check` (emulator), `world_look` (emulator) |
| NUI | `nui_list`, `nui_snapshot`, `nui_click`, `nui_type`, `nui_key`, `nui_eval`, `nui_screenshot` |
| Environment | `env_status`, `env_control`, `env_load` (emulator), `env_server` (emulator), `server_command`, `logs`, `resource_info` (emulator) |
| Interface | `ui_open` |
| Database | `db_query`, `db_snapshot`, `db_restore`, `db_snapshots`, `db_tables` (emulator) |

`ui_open` opens the fxpilot interface window (`fxpilot-ui.exe`, next to `fxpilot.exe`) and confirms the process is running; it fails if the window does not appear within 15 s. `game_connect` with `env: "game"` and `env_control` (client/all) already open it along with the game (`client.open_ui`); call `ui_open` when the user asks only to open fxpilot, or when `interface` came back as `failed`. The same thing is available from the shell as `fxpilot.exe --config fxpilot.toml ui`.

`game_run` runs several steps in one call, stops at the first one that fails, and returns the player's final state and the new errors from all three logs. When the last step is `nui_click`, `nui_key` or `command`, it also waits up to `settle_ms` (default 1000, 0 turns it off) for the interface to react and returns it in `screen`: the new `nui_snapshot`, the interfaces that opened or closed, or a note that nothing changed. The standalone `nui_click` and `nui_key` do the same, so the agent does not need a second call to see the result. Its steps also include `key` (a key as the player presses it, firing controls and `RegisterKeyMapping`; emulator), `look_at` (points the gameplay camera at a position or entity) and `skip` (moves the game clock and the scripts' `os.time` and `NOW()` up to 2 hours ahead, with every `Wait` running; emulator).

`game_trace` records, in order, what goes between the scripts in the emulator: events with their sender and handlers (`handled: false` when nobody takes one), NUI messages and callbacks with their answers, queries with rows and errors, commands and state bags. It hooks nothing until `start` and nothing after `stop`. `game_run` with `trace: true` returns only what its steps caused.
