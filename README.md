# fxpilot

Local FiveM development environment for working with AI agents. It starts the database, FXServer and client, gathers the logs, and gives the agent an MCP to drive the game and the NUIs without using your keyboard, mouse or window focus.

**Website:** https://proelias7.github.io/fxpilot/

For local development only. The bridge runs arbitrary Lua on the server and the client.

## Parts

| Part | Where | What it does |
|---|---|---|
| Core | `src/` (Rust) | One binary: the `mcp`, `daemon` and `install` modes, plus `call` to run one tool from a shell |
| Bridge | `bridge/agent_bridge/` (Lua) | Resource that runs the actions in the game; embedded in the binary |
| Emulator | `sim/` (TypeScript, on Node 22+) | A fake server and fake clients that run your resources without the game; embedded in the binary |
| Interface | `ui/` (Tauri + React) | Window with process state, logs and the docked game |
| Claude Code plugin | `plugins/fxpilot/` (JS) | Serves the MCP and brings what you draw over the game into the open conversation |

## How it works

- **Client actions:** the core talks to the FiveM NUI DevTools (`localhost:13172`) and calls a bridge NUI callback. It does not go through the server; about 10 ms per call.
- **Server Lua:** bridge HTTP route at `http://127.0.0.1:30120/agent_bridge/`, guarded by a token and restricted to `127.0.0.1` and `server_mode "development"`. About 50 ms.
- **NUI:** clicks, keys and DOM reads go through DevTools, without moving the cursor.
- **Daemon:** resident process that owns the database and any FXServer it starts. It exposes a local API (`daemon.listen`) used by the MCP and the interface. The MCP starts it on its own when needed. It leaves by itself after 10 minutes with no window open, no agent using it and nothing of yours to look after (the database or server it started, or an open FiveM). The daemon and the window are started through Explorer with shortcuts written next to `fxpilot.toml` (`fxpilot-daemon.lnk`, `fxpilot-ui.lnk`), so they survive the Claude app updating or closing.
- **Server logs:** complete when fxpilot starts the server (process output, also written to `logs/server.log`). With a server started elsewhere, only what the bridge captured since it came up.

## Claude Code plugin (recommended)

```
/plugin install fxpilot --marketplace proelias7/fxpilot
```

In the desktop app: **+** next to the prompt box, **Plugins**, **Add marketplace** with `proelias7/fxpilot`, then add **fxpilot**. It needs Node.js 18+ on the `PATH` for the tools, and nothing else: fxmind is not required.

- **The fxpilot tools.** Open Claude Code in your server project and ask it to run the game. If there is no `fxpilot.toml` yet, the plugin offers `fxpilot_setup`: it writes `.fxpilot/fxpilot.toml` from what it finds, asks you for the rest, and downloads the latest release into `~/.fxpilot/bin/` (checked against its SHA-256). An existing `fxpilot.toml` (project folder, `.fxpilot/`, `.fxmind/fxpilot/`, or up to three folders above) and an existing executable are used as they are. `FXPILOT_CONFIG` and `FXPILOT_EXE` point at specific ones.
- **Your drawings** arrive as your message in the open conversation ([details](#straight-to-the-open-conversation)).

If fxmind's `fivem` pack or your own `fxpilot` MCP entry already serves the tools in a project, the plugin does not serve them a second time (`FXPILOT_PLUGIN_MCP=1` forces it).

## With fxmind (optional)

[fxmind](https://github.com/proelias7/fxmind) gives your agent a memory of the project, and has an optional FiveM pack that also sets fxpilot up. In a project with fxmind and the `fivem` pack:

```powershell
fxmind fivem install
```

It downloads the pinned fxpilot release into `~/.fxmind/tools/fxpilot/`, writes `.fxmind/fxpilot/fxpilot.toml` from what it finds in the project (server folder, FXServer, cfg, FiveM client, MariaDB) and adds `server_mode "development"` to the dev cfg. The fxpilot tools (`game_run`, `nui_click`, `env_control`, ...) are then served by the fxmind MCP itself, with no second MCP to register. Values it cannot find stay as `<...>` in that file and `fxmind_fivem_status` lists them.

The steps below set fxpilot up by hand, for other agents or without the plugin.

## Installation (instructions for the agent)

Follow these steps in order. fxpilot only runs on Windows (it uses `.exe`, PowerShell and the `fivem://` protocol). All commands are PowerShell, run from the repository folder unless stated otherwise. Do not commit `fxpilot.toml`: it holds the machine's paths and is already in `.gitignore`.

Never make up paths, passwords or database names. Whatever you cannot find out with the commands below, ask the user.

### 0. Look for an existing install

Do this **before** cloning, downloading, building or stopping any process. These checks only read:

```powershell
# Running fxpilot: the executable, and the toml in --config on its command line
Get-CimInstance Win32_Process -Filter "Name='fxpilot.exe'" | Format-List ExecutablePath, CommandLine
# Already registered in an agent (add the other files of the step 5 table)
".mcp.json", ".cursor\mcp.json", "$env:USERPROFILE\.claude.json", "$env:USERPROFILE\.codex\config.toml" |
  Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Select-String -LiteralPath $_ -Pattern fxpilot }
# Installed by fxmind
Get-ChildItem "$env:USERPROFILE\.fxmind\tools\fxpilot\*\fxpilot.exe" -ErrorAction SilentlyContinue
# Clone or extracted release, in a folder the user mentions
Test-Path -LiteralPath "<folder>\target\release\fxpilot.exe", "<folder>\fxpilot.exe", "<folder>\fxpilot.toml"
```

Use `-LiteralPath`: FiveM folders often contain `[...]`, which PowerShell otherwise reads as a wildcard. Also look at your own tools: if the fxpilot ones are there, `env_status` returns the running `version`.

| Found | Do |
|---|---|
| fxpilot managed by fxmind (executable under `.fxmind\tools`, tools served by the fxmind MCP) | nothing to install; do not register a second MCP |
| executable and `fxpilot.toml` | run `& "<exe>" --config "<toml>" check`, fix only the reported problems (steps 2 and 3), do step 5 if it is not registered in this agent, then step 6 |
| executable without `fxpilot.toml` | steps 1.2, 2, 3, 5 and 6 |
| clone without executable | do not clone again; continue at step 1 |
| nothing | all the steps |

If there are several, use the one already registered or running; otherwise ask the user. Where the steps below say `<repo>\target\release\fxpilot.exe`, use the executable you found.

`check` prints JSON with `ok` and `problems` (exit code 0 or 1). It changes nothing and never prints passwords. fxpilot 0.1.4 and older have no `version` or `check` and answer with an error; that does not mean the build is broken: validate with steps 2 and 3 by hand and `env_status`.

**With an existing executable, do not clone, pull, rebuild or stop fxpilot processes unless the user asks for an update.** An older version is still usable: tell the user and offer the update.

**Updating:** Windows cannot overwrite a running `fxpilot.exe`. Only with the user's permission, first stop the server, database and client that fxpilot owns (`env_control`), then the fxpilot processes. If the build fails, keep using the existing executable.

### 1. Prerequisites

Check each one and install what is missing, asking the user for permission before installing. Git, the Build Tools and Rust are only needed to build from source (step 4):

| Item | How to check | If missing |
|---|---|---|
| Git | `git --version` | `winget install Git.Git` |
| Visual Studio Build Tools (C++), required by Rust on Windows | `& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath` (no output = missing) | `winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` |
| Rust | `cargo --version` | `winget install Rustlang.Rustup` |
| Node.js 20+ (only for the interface and the tests) | `node --version` | `winget install OpenJS.NodeJS.LTS` |
| Local FiveM server with FXServer | ask the user for the folder (the one with `server.cfg` and `resources/`) | — |
| MariaDB or MySQL (optional) | `Get-Command mysqld -ErrorAction SilentlyContinue` or `Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mysqld.exe"` | use the embedded database (`db.embedded = true`, see step 3.1) |
| FiveM client | `Test-Path "$env:LOCALAPPDATA\FiveM\FiveM.exe"` | — |

After installing Rust or Node, open a new PowerShell so the `PATH` is updated.

### 1.1 Get the repository

Skip if step 0 found a clone or an executable.

If you are not in it yet:

```powershell
git clone https://github.com/proelias7/fxpilot.git
cd fxpilot
```

### 1.2 Antivirus exclusion

Antivirus software often blocks or quarantines `fxpilot.exe`, `fxpilot-ui.exe` and the build output (unsigned executables that launch processes, open local ports and download MariaDB/HeidiSQL). Add the fxpilot folder (this repository, or the folder where you extracted the release) to the antivirus exclusions before building or running it.

Ask the user for permission first: it changes a security setting. For Windows Defender, run in an **administrator** PowerShell:

```powershell
Add-MpPreference -ExclusionPath "<fxpilot folder>"
Add-MpPreference -ExclusionProcess "<fxpilot folder>\target\release\fxpilot.exe", "<fxpilot folder>\ui\src-tauri\target\release\fxpilot-ui.exe"
```

Check it with `(Get-MpPreference).ExclusionPath`. If the PowerShell is not elevated, ask the user to run these lines as administrator. With another antivirus (Avast, Kaspersky, Norton, ...), ask the user to add the same folder to its exclusion list by hand.

If something stops working later (the executable disappears, `cargo build` fails with "access denied", or the daemon is killed), check the antivirus quarantine first.

### 2. Check the server cfg

The cfg the server loads with `+exec` (or a cfg it includes with `exec`) must have these three lines. Do not make up values: if any is missing, show it to the user and ask them to set it.

```cfg
set rcon_password "a-password"
set mysql_connection_string "server=127.0.0.1;uid=root;password=;database=database_name;port=3306"
set server_mode "development"
```

Without `server_mode "development"` the bridge does not open the server Lua route. Never put this line in a production cfg.

For `game_screenshot`, the server needs the `screenshot-basic` resource started.

### 3. Create `fxpilot.toml`

```powershell
Copy-Item fxpilot.example.toml fxpilot.toml
```

Replace each `<...>` with the real path, using `/`, and check the other keys. To convert a Windows path:

```powershell
"$env:LOCALAPPDATA\FiveM\FiveM.exe" -replace '\\', '/'
```

Keys:

| Key | Value |
|---|---|
| `server.dir` | server folder |
| `server.exe` | FXServer, relative to `server.dir` |
| `server.args` | the same arguments the user already uses to start the server (see their `.bat`/`.cmd`) |
| `server.cfg` | the `+exec` cfg, relative to `server.dir` |
| `server.endpoint` | `127.0.0.1:<endpoint_add_tcp port>` |
| `server.bridge_dir` | a folder inside `resources/`; fxpilot creates `agent_bridge` in it |
| `db.embedded` | `true` to let fxpilot run its own MariaDB (step 3.1); `false` to use the one already installed |
| `db.bin_dir` | only without `embedded`: folder that contains `mysqld.exe`, `mysqldump.exe` and `mysql.exe` |
| `db.editor` | optional: full path to `heidisql.exe` for the **Banco de Dados** button |
| `client.exe` | full path to `FiveM.exe` |
| `client.devtools` | leave `127.0.0.1:13172` (FiveM NUI DevTools) |
| `client.devtools2` | optional: NUI DevTools of player 2 (`FiveM.exe -cl2`). Default: `[::1]` with the port of `client.devtools` |
| `client.light` | optional `[client.light]` (`enabled`, `width`, `height`, `disable_reshade`): FiveM opened by fxpilot runs with low graphics in a small window; your `gta5_settings.xml` is backed up and restored when it closes (if it doesn't exist, one is created from `Documents/Rockstar Games/GTA V/settings.xml` or a minimal file, and deleted afterwards). With `disable_reshade = true` (default) ReShade DLLs in `FiveM.app/plugins` are renamed to `*.fxpilot-off` meanwhile. `game_connect` and `env_control` report the result in `light_profile`. `enabled = false` turns it off |
| `client.open_ui` | optional, under `[client]`, default `true`: `game_connect` and `env_control` (client/all) also open the fxpilot interface, and report it in `interface` (`opened`, `already_open`, `disabled` or `failed: reason`). A missing interface never stops the game from opening |
| `daemon.listen` | leave `127.0.0.1:30125`, or another free port. Each `fxpilot.toml` has its own token, so two of them cannot share a running daemon: the second one gets an error and nothing is stopped |

### 3.1 Embedded database (optional)

With `embedded = true` under `[db]`, fxpilot does not need a MariaDB or MySQL installed on the machine. On the first `env_control` with `target: db` (or `all`), it:

1. downloads the official portable MariaDB zip (`db.version`, default `11.8.3`) from archive.mariadb.org into `mariadb/` next to `fxpilot.toml`, using the `curl.exe` and `tar.exe` that ship with Windows 10/11;
2. creates the data folder `mariadb/data`;
3. starts `mariadbd` on `127.0.0.1` with the port from `mysql_connection_string`;
4. creates the database from `mysql_connection_string` and, if `uid` is not `root`, that user with full access to it. With `uid=root`, root gets the connection string password.

Nothing is installed in Windows: deleting `mariadb/` removes everything, data included. Pick a port that no other MySQL uses (for example `3307`), otherwise fxpilot sees the other server as already running. Snapshots and `db_query` work the same in both modes.

Leave `embedded` out (or `false`) to keep using the MariaDB or MySQL already on the machine through `db.bin_dir`.

### 3.2 Database editor

The **Banco de Dados** button in the interface (or `fxpilot.exe --config fxpilot.toml db-editor`) opens HeidiSQL already connected to the server database. It uses `db.editor` if set, otherwise HeidiSQL installed in Program Files, otherwise it downloads the portable HeidiSQL into `heidisql/` next to `fxpilot.toml`. It works with the embedded database and with an installed one.

Next to `fxpilot.toml`, fxpilot writes the token (`.bridge-token`), the logs (`logs/`), the database snapshots (`snapshots/`), the images saved by `call` (`screenshots/`) and the drawings sent from the interface (`drawings/`, the newest 20). Without `--config`, it looks for `fxpilot.toml` in the current folder.

### 4. Build

Skip if step 0 found an existing `fxpilot.exe` (unless the user asked for an update).

To skip building, download the zip from the [latest release](https://github.com/proelias7/fxpilot/releases/latest): it ships `fxpilot.exe`, `fxpilot-ui.exe` and `fxpilot.example.toml`. Extract it to a folder, create `fxpilot.toml` next to the executables, and use that folder as `<repo>\target\release` in the next steps (`--config` points to its `fxpilot.toml`). In that case Rust and Node are not needed.

```powershell
cargo build --release
```

Interface (optional, needs Node.js and WebView2, which ships with an up-to-date Windows 10/11):

```powershell
cd ui; npm install; npm run tauri build
```

The core ends up in `target/release/fxpilot.exe` and the interface in `ui/src-tauri/target/release/fxpilot-ui.exe`. The interface finds `fxpilot.toml` by walking up the folders from the executable, or through the `FXPILOT_CONFIG` variable.

### Auto-update

On Windows, `fxpilot.exe` checks the latest GitHub release in the background when it starts as `mcp`, `daemon` or `ui`, at most once every 6 hours. A newer version is downloaded, verified against the SHA-256 hashes in the release's `fxpilot-manifest.json`, and swapped in next to the running executable (`fxpilot.exe`, plus `fxpilot-ui.exe` if it is already there). It applies the next time fxpilot starts; the previous files are kept as `*.old` until then.

The fxpilot window also checks for an update when it opens and shows it with a **Download** button. Once downloaded, choose **Restart now** or **Install on next start**.

It is skipped for cargo builds (executables under a `target` folder) and for installs managed by fxmind (`.fxmind/tools/fxpilot`), which updates fxpilot itself. To disable it, set this in `fxpilot.toml`, or set the `FXPILOT_NO_UPDATE=1` environment variable:

```toml
[update]
auto = false
```

### 5. Register the MCP in your agent

Replace `<repo>` with this repository's absolute path (`(Get-Location).Path` inside it) and use absolute paths in the command and `--config` argument. When editing an existing config file, merge the `fxpilot` entry instead of overwriting existing servers.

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
| **VS Code Copilot** | `.vscode\mcp.json` | `servers` JSON |

**CLI commands** (run in the server project folder for local/project scope):

```powershell
# Claude Code
claude mcp add fxpilot --scope local -- "<repo>\target\release\fxpilot.exe" --config "<repo>\fxpilot.toml" mcp

# Codex
codex mcp add fxpilot -- "<repo>\target\release\fxpilot.exe" --config "<repo>\fxpilot.toml" mcp

# Grok
grok mcp add fxpilot -- "<repo>\target\release\fxpilot.exe" --config "<repo>\fxpilot.toml" mcp
```

**`mcpServers` JSON** (Claude Code `.mcp.json`, Cursor, Gemini CLI, Antigravity, Windsurf):

For **Antigravity**, always write to `%USERPROFILE%\.gemini\config\mcp_config.json` — do **not** put it in `%USERPROFILE%\.gemini\antigravity\mcp_config.json` (an empty file may exist there, which Antigravity ignores).

```json
{
  "mcpServers": {
    "fxpilot": {
      "command": "<repo>\\target\\release\\fxpilot.exe",
      "args": ["--config", "<repo>\\fxpilot.toml", "mcp"]
    }
  }
}
```

**TOML** (Codex `.codex\config.toml`, Grok `.grok\config.toml`):

```toml
[mcp_servers.fxpilot]
command = "<repo>\\target\\release\\fxpilot.exe"
args = ["--config", "<repo>\\fxpilot.toml", "mcp"]
```

**OpenCode** (`opencode.json` in the server project folder, or `%USERPROFILE%\.config\opencode\opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "fxpilot": {
      "type": "local",
      "command": ["<repo>\\target\\release\\fxpilot.exe", "--config", "<repo>\\fxpilot.toml", "mcp"],
      "enabled": true
    }
  }
}
```

**VS Code (GitHub Copilot)** (`.vscode\mcp.json` in the server project folder):

```json
{
  "servers": {
    "fxpilot": {
      "type": "stdio",
      "command": "<repo>\\target\\release\\fxpilot.exe",
      "args": ["--config", "<repo>\\fxpilot.toml", "mcp"]
    }
  }
}
```

### 6. Verify

The MCP only shows up after the client reloads its MCP servers (e.g., **Additional Options (...) > MCP Servers** in Antigravity) or restarts the session. Ask the user to reload or restart if the tools are not available yet. You can validate the configuration before that with `& "<repo>\target\release\fxpilot.exe" --config "<repo>\fxpilot.toml" check`. Then, through the tools:

1. `env_status` — shows database, server and client.
2. If the database is not up, `env_control` with `target: db`, `action: start`. Then, if the server is not up, `target: server`, `action: start`. (`target: all` starts database, server and client, in that order.)
3. `game_connect` — opens FiveM, connects and installs the bridge. The user picks the character, or use `nui_snapshot` and `nui_click` on the selection screen.
4. `game_state` — should return the player's position and health.

If the server is already running on its own, `fxpilot.exe --config fxpilot.toml install` only installs the bridge.

### Without MCP (shell only)

An agent that only has a shell does not need to write its own MCP client: `call` runs one tool and exits.

```powershell
$fx = "<repo>\target\release\fxpilot.exe"
$toml = "<repo>\fxpilot.toml"

& $fx --config $toml call                      # lists the tools, their arguments (* = required) and descriptions
& $fx --config $toml call env_status
'{"target":"server","action":"start"}' | & $fx --config $toml call env_control -
& $fx --config $toml call game_connect         # opens FiveM and the interface, and joins the server

Set-Content -Path args.json -Encoding utf8 -Value '{"target":"client","action":"start"}'
& $fx --config $toml call env_control '@args.json'
```

The arguments are a JSON object: inline, `@file` (UTF-8), `-` (stdin) or omitted. **Windows PowerShell 5.1 strips the inner double quotes of arguments passed to executables**, so use `@file` or pipe to `-` instead of inline JSON. Keep `'@args.json'` quoted (a bare `@args` is PowerShell splatting). When piping text with accents, use `@file`.

Text results go to stdout; images are saved as `.jpg` in `screenshots/` next to `fxpilot.toml` and only the path is printed. If the tool fails, the message goes to stderr and the exit code is 1. Each call is a new process, so nothing is remembered between calls: pass `resource` to `nui_type`, or group the steps in one `game_run`.

**Open the server and FiveM only through fxpilot** (`env_control`, `game_connect`). Never launch `FiveM.exe`, a `fivem://` link or the server `.bat` yourself: the game would float outside the interface, without logs.

## MCP tools

| Group | Tools |
|---|---|
| Game | `game_state`, `game_lua`, `game_run`, `game_screenshot`, `game_connect`, `user_drawing`, `game_action`, `game_action_save`, `game_reply`, `coords_check` (emulator maps), `perf_check` (emulator), `game_trace` (emulator), `asset_check` (emulator), `world_look` (emulator) |
| NUI | `nui_list`, `nui_snapshot`, `nui_click`, `nui_type`, `nui_key`, `nui_eval`, `nui_screenshot` |
| Environment | `env_status`, `env_control`, `server_command`, `logs`, `resource_info` (emulator) |
| Interface | `ui_open` |
| Database | `db_query`, `db_snapshot`, `db_restore`, `db_snapshots`, `db_tables` (emulator) |

`ui_open` opens the fxpilot interface window (`fxpilot-ui.exe`, next to `fxpilot.exe`) and confirms the process is running; it fails if the window does not appear within 15 s. `game_connect` and `env_control` (client/all) already open it along with the game (`client.open_ui`); call `ui_open` when the user asks only to open fxpilot, or when `interface` came back as `failed`. The same thing is available from the shell as `fxpilot.exe --config fxpilot.toml ui`.

`game_run` runs several steps in one call, stops at the first one that fails, and returns the player's final state and the new errors from all three logs. When the last step is `nui_click`, `nui_key` or `command`, it also waits up to `settle_ms` (default 1000, 0 turns it off) for the interface to react and returns it in `screen`: the new `nui_snapshot`, the interfaces that opened or closed, or a note that nothing changed. The standalone `nui_click` and `nui_key` do the same, so the agent does not need a second call to see the result. Its steps also include `key` (a key as the player presses it, firing controls and `RegisterKeyMapping`; emulator), `look_at` (points the gameplay camera at a position or entity) and `skip` (moves the game clock and the scripts' `os.time` and `NOW()` up to 2 hours ahead, with every `Wait` running; emulator).

`game_trace` records, in order, what goes between the scripts in the emulator: events with their sender and handlers (`handled: false` when nobody takes one), NUI messages and callbacks with their answers, queries with rows and errors, commands and state bags. It hooks nothing until `start` and nothing after `stop`. `game_run` with `trace: true` returns only what its steps caused.

## Emulator and Game modes

fxpilot has two modes. The agent picks one by context and prefers Emulator; the window follows its choice, and you can switch at the top left. The buttons of the window are icons: point at one to see its name. Switching starts and stops nothing.

| Mode | `env` | What runs | Use it for |
|---|---|---|---|
| **Emulator** | `"sim"` (default) | An emulated server (**Server**) with up to 4 players inside it. No FiveM, FXServer or MariaDB | Logic, events, commands, NUI and database |
| **Game** | `"game"` | The real database, FXServer and FiveM, with player 2 | Physics, vehicles, animations, visuals and the GTA map |

### Emulator: test without the game

Every game, NUI, server, log and database tool takes `env`, and acts on the emulator without it. The emulator runs the resources of `server.dir` in a fake server with fake clients, with no FiveM, FXServer or MariaDB, and it stays up between calls.

```json
{"steps": [
  {"do": "command", "command": "painel"},
  {"do": "nui_click", "resource": "painel", "text": "Sacar"}
]}
```

1. `game_connect` starts it and joins. `player: 2`, `3` or `4` joins another player, up to four.
2. Use the same tools you would use on the game. For the real one, pass `env: "game"`.
3. After editing a script, `server_command` with `restart <resource>` reads it from disk again. For a model or texture in a `stream` folder, `refresh` is enough: objects already in the scene change too.
4. `env_control` with `target: sim` starts, stops or restarts it. It is not part of `all`.

What it does:

- Runs client and server Lua and JavaScript, events, exports, state bags, commands and `oxmysql`, on the [FiveRunner](https://github.com/DariusHQ/fiverunner) engine (MIT).
- Shows the NUIs in a real browser, so clicks, keys and screenshots work as in the game. On Windows it is a WebView2 window that fxpilot puts on its stage: you and the agent use the same page. It never opens your Edge or Chrome: if `fxpilot-ui.exe` is missing or does not start, joining fails and says why, unless `sim.browser` points to a browser to use with no window. Then only the agent can use it.
- Reads the collision of the maps your resources stream (`.ybn`, placed by `.ymap`): walls stop the ped, `go_to` walks around them, and ground height, raycasts and line of sight answer from it.
- Draws what the game camera sees, from behind the player: the player and everyone around as low-poly stand-in figures, vehicles at their real size (those a started resource streams have the real body, glass, wheels, textures and paint colors of the mod; doors do not open and tuning parts and liveries from `carcols.meta` are not applied yet), objects with the real shape and textures of the models that started resources have in their `stream` folders (those of the base game show as one see-through collision box, whatever number of pieces they have), the buildings and interiors of your maps with their real models and textures (what is near the camera; plain walls and floors where a model cannot be read), and what scripts draw: markers of every type, lines, boxes, texts and sprites, with the textures the scripts create and those of your `stream` folders (`.ytd`), live DUI pages (`CreateDui`) included, also over the texture of a streamed model (`AddReplaceTexture`). A texture of the base game shows as a frame with its name. `game_screenshot` returns that view, and the fxpilot window shows it live: WASD moves the player where the camera looks, dragging turns the camera, scrolling moves it closer. The ground is the drawn map of Los Santos, laid flat. It is only a background and says nothing about collision. Its tiles are downloaded from [gtav-map-tiles](https://github.com/VIRUXE/gtav-map-tiles) as you look at them and kept in `~/.fxpilot/map`; the artwork belongs to Rockstar Games. Offline, the ground is plain.
- Does what the game itself does with your keys: **F** gets in and out of vehicles, **Space** jumps, or pulls the handbrake at the wheel, left **Ctrl** crouches, **E** is the horn and **H** the headlights. Scripts have the last word, as in the game: a disabled control, a locked door or a task given to the ped stops the key. Every default keyboard and mouse control of GTA V reaches `IsControlPressed` and the like.
- Drives cars, bikes and trucks with physics: engine and gears, tyres that slide, brakes and handbrake, suspension, weight, jumps, falls, and crashes with walls, objects and other vehicles, which get pushed and damaged. The `handling.meta` of a started resource applies to its vehicle, and the handling natives change a vehicle while it moves, so you can compare one setup with another. It is an approximation of the game, not its engine: a base game vehicle without a `handling.meta` uses its known top speed, acceleration, braking and grip, and what is usual in its class for the rest; tyre grip does not depend on the surface; tuning parts do not change it; wheels do not turn or move apart from the body; peds are not run over; bikes do not fall. Boats, planes and helicopters keep a simple arcade drive. Only a vehicle that moves costs CPU.
- Has the weapons of the game: hold the right mouse button to aim, the left one shoots or punches (with no gun in hand, dragging still turns the camera), and **R** reloads. Damage, rate of fire, range, clip and pellets are those of each GTA V weapon, or of the `weapons.meta` of your resources, and a bullet hurts by where it lands (head, torso or limb) and how far it came from. The gun in the hand, the aim, the shot, the ammo and the explosions show on every player's screen. As in the game, a player hurts another only after a script allows it (`NetworkSetFriendlyFireOption`, `SetCanAttackFriendly`), and the victim dies below 100 of health. Scripts get the same events: `CEventNetworkEntityDamage` in `gameEventTriggered`, `entityDamaged`, and on the server `weaponDamageEvent` and `explosionEvent`, which `CancelEvent()` stops. `IsPedShooting`, `IsPlayerFreeAiming`, `DisablePlayerFiring`, `GetPedCauseOfDeath` and the like answer from it, and NPCs fight with `TaskCombatPed`, `TaskShootAtEntity` and `TaskAimGunAtEntity`. Bullets fly at once and drop nothing, and recoil only shows on the figure.
- Tells what is there without a picture. `world_look` returns the player (position, health, vehicle, weapon, camera, NUI focus), the entities around, nearest first, with model, distance and the resource that created each, and the markers, blips and texts scripts are drawing. `resource_info` without a name lists what started, what did not and why; with one, its state, manifest, files, stream, exports, commands, key mappings, events, NUI callbacks, live entities and recent errors. Both only read: nothing runs or is hooked while nobody asks.
- Takes pictures from anywhere. `game_screenshot` with `camera` shoots a `target` (the player, their vehicle, an entity or a point) from the `front`, `back`, `left`, `right`, `top` or `three_quarter`, up to four in one call, or looks from `at` to `look`. It is only for the picture: your screen, the scripts' camera and the ped stay as they are, and no HUD or interface is drawn.
- Shows the map from above, too: **Map** has the player in the middle, **City** the whole map with every player, vehicle and blip, and **Camera** goes back. Clicking the map sets the waypoint, and clicking the waypoint removes it. **Free camera** detaches the view from the player, who stays still: drag to look around, **W A S D** to fly, **E** and **Q** for up and down, **Shift** to go faster, the wheel to change the speed, and **Esc** or **P** to go back. Scripts and the agent's screenshots keep the player's camera.
- Puts up to four players on the stage. **Add player** in the sidebar creates one, drag the gaps between the views to resize them, and the arrows at the end of a player's bar, or the same button under its icon in the sidebar, give it the whole preview and bring the others back.
- Has the pause menu: **Esc** or **P** opens the map of the city, and again goes back to the player. As in the game, an interface with the focus gets the Esc first, and scripts can tell the menu is open (`IsPauseMenuActive`), open it, close it or keep it from opening.
- Joins as the game does: with the window open, the loading screen of the server (`loadscreen` in a manifest) covers the view until the scripts shut it down, with its progress, its cursor and what `deferrals.handover` sent. Then come the character selection and the spawn.
- Has the F8 console: **F8** opens a field over the view that runs a command as that player and shows the answer. The arrows bring back earlier commands, and **Esc** closes only the field.
- Has the minimap of the game, in the corner of each player's screen: it turns with the camera, tilts while driving and shows blips, the waypoint and the north. Scripts show, hide, move, zoom and lock it as in the game, and a mask that a resource streams (`AddReplaceTexture` on `radarmasksm`) cuts it. Its place, size, colors and zoom were measured on a FiveM screenshot. It has no route to the waypoint and no health or armour bars.
- Shows the script interfaces (NUI) over that view. Click it and the keyboard and mouse go to the emulated game, or to the interface that has the focus; **Interfaces** hides them. **Settings**, in the top bar, holds what applies to every player: the FPS limit (30 or 60) and **Map textures**, which turns off the textures of the maps in your resources, so they load faster, as shapes only.
- Plays the animations of your resources (`.ycd` in a `stream` folder) on the figures, bone by bone and on every player's screen, with their real duration. A prop attached to a hand follows it. The animations of the base game are not in your resources: they do not show, and count as 1 second long.
- Dresses the figures with the clothes your started resources stream (`.ydd` and `.ytd`): packs for the freemode peds, pieces that replace those of the game and whole peds, with their real model and texture, moved by the bones as the ped walks, aims or plays an animation. The number a script sets picks the same piece as in the game, from `sv_enforceGameBuild` 2944 on. The pieces of the base game are not in your resources, so there the stand-in body shows, unless you export the two freemode bodies of your own GTA V once: with [OpenIV](https://openiv.com), extract the folders `mp_m_freemode_01` and `mp_f_freemode_01` and the two `.yft` of the same names from `x64v.rpf\models\cdimages\streamedpeds_mp.rpf` to `~/.fxpilot/peds` (or the folder in `sim.peds`). Then players have the real body, with the head and the skin tone a script sets. The clothes of later updates are in the packs of the game: export the `mp_m_freemode_01_*` and `mp_f_freemode_01_*` folders of each one (`update\x64\dlcpacks\mpbiker\dlc.rpf\x64\models\cdimages\mpbiker_male.rpf`, for example) to a folder with the name of the pack, such as `~/.fxpilot/peds/dlc/mpbiker`. The numbers follow the order of the packs, so export the older ones first. A piece that is in no file does not replace the one the ped was wearing, and the emulator notes say which it was. fxpilot neither ships nor copies these files. Stopping the resource takes the clothes off. Props (hats, glasses), hair colour, face features and overlays such as tattoos are not drawn yet.
- Shows what a script camera sees while one is on (character selection and creation, clothes, barber, garage). Where no started resource has the piece, everyone has the same body, clothes and skin tone, and only the colour of the clothes changes: player 1 wears blue, 2 purple, 3 teal and 4 pink until they change clothes, each other outfit has a colour of its own, and going back to an outfit brings its colour back. Scripts still read the pieces they set. A character the script hid is see-through.
- Keeps the state scripts set and read back: vehicle models, parts, damage and paint, weapons and ammo, ragdoll, scenarios, synchronized scenes, particles, relationship groups, the HUD. The server reads what each client did to its entities. The models are those of GTA V, plus the ones in the `vehicles.meta` and `weapons.meta` of your resources.
- Lists the natives that do nothing in it, and return zero, in `logs` with `source: simulator`.
- Checks coordinates. `coords_check` says whether a ped fits at a position, whether it is inside a wall, under the ground or in the air, and the nearest free spot. Where no resource brings a map it answers `unknown`, never free: the GTA base map is not read.
- Checks mod files. `asset_check` reads a resource (started or not) without the game and lists what it brings (vehicles, props, clothes with the drawable number a script uses, weapons, maps with their center, animations) and what is wrong with it, worst first: unreadable files (Git LFS, escrow), manifest entries missing or pointing nowhere, memory above 16 MiB, bad textures, heavy vehicles, props without collision and repeated names. With `file` it details one file: size, LODs, triangles, textures and where each comes from.
- Reports performance problems. `perf_check` lists the resources with problems and where each one is (file, line, function and reason), plus what `resmon` shows for every resource on the server and on the client (ms, time %, inclusive ms and memory), and its peak, threads, natives, events and queries. `all` returns every resource and `side` picks one side. Streaming memory is not measured. Counts (`measured`) hold in the game; what depends on time (`suspect`) is to be confirmed with `resmon`: the milliseconds here are only for comparing resources, and before and after a change. In the window, the pulse icon in the log panel shows the same report, with the server and the client scripts apart (side by side when there is room), and a click on a file copies its path and line.
- Skips waiting: while a call waits on the game (`Wait`, `go_to`, `wait_until`) and nothing else is going on, its clock runs as fast as the machine allows.
- Keeps the database in memory, starting from a copy of the real one made at every start. The real database is only read; if it is stopped, fxpilot starts it for the copy and stops it again. The copy stays in `.sim/database.sql`, next to `fxpilot.toml`, and holds the same data as your database, so do not share it. To always start from the same data, point `sim.seed` at a `db_snapshot`. Your server folder is only read.
- Creates the tables your scripts use and the real database lacks, in memory only, and says so in the server console. The structure comes from a `.sql` of the resources, from the `CREATE TABLE` of a script or, with neither, from a guess by the queries, adjusted to the values the scripts send. Tables with a definition are created at start; one that would be a guess only when a script first queries it, and `db_tables` shows it as `pending` until then. `db_tables` lists them, and `define` replaces a wrong guess. The real database still lacks them: run the SQL there yourself. `sim.create_tables = false` turns it off.

It does not stay behind: closing the fxpilot window stops the emulator and the screen of each player, unless an agent used it in the last two minutes. An agent can also use it with no window; it then stops 10 minutes after the last tool call. Players 2 to 4 have accounts of their own, each with its own license, and each number is always the same account. The first time one of them joins without a character, it gets a ready one: a copy of the most complete character of player 1, with another name (`Player 2`), phone and documents, and without the cars, houses and jobs. It shows on the character screen of your server, where a new one can be created too. The accounts and characters these players create, and what they get in the game, come back at the next start: they are kept in `.sim/players.json`, next to `fxpilot.toml`, and never reach the real database. To test a brand new account, use `game_connect` with `new_account: true`; deleting `.sim/players.json` forgets everyone. They get ids in a range of their own (1001 and up in a small database), so they do not clash with the ids of the real one.

What it does not do: the base map of GTA V and its roads, physics, traffic, sound and 3D images. An animation or scene counts as playing, always for one second, but moves nobody. Maps encrypted by Cfx escrow cannot be read, and natives the engine does not implement return zero and are listed in the `simulator` log. Check the work in the real game before calling it done.

It needs Node 22 or newer. The optional `[sim]` section of `fxpilot.toml` is described in `fxpilot.example.toml`.

## Show the agent what you mean

**Draw** (in the top bar) freezes the preview so you can draw on top of any player in it. **Send** delivers the annotated image to the agent, which reads it with `user_drawing`, and also copies it to the clipboard. With several players in the preview, the agent gets the view you drew on, or the whole preview, with the name of each player, when you drew on more than one.

In Game mode, **Control** (gamepad, in the bar of the docked game) hands your keyboard and mouse to the game, until you press left Ctrl+Alt or switch windows. In the emulator, a click on a view already gives it your keyboard; **Control**, in the bar of the view after the position, also locks the mouse to it, so that moving the mouse turns the camera. Left Ctrl+Alt or switching windows gives the mouse back, and an interface with the cursor, the map and the F8 console borrow it while they are open.

### Straight to the open conversation

Draw, type in the balloon and press Enter. With the [fxpilot plugin for Claude Code](#claude-code-plugin-recommended) installed, the message can go straight to an open Claude Code conversation of the project, which receives it as a prompt.

The **To** list under your message says who gets it: the Claude Code conversations open on this PC, the open windows of the Claude desktop app, or nobody (the drawing is only saved). fxpilot never picks one for you. It remembers your choice for each server and asks again when that conversation is not open, or when two have the same name. It also asks for a message, so the agent does not have to guess what you want.

Pick a window of the Claude app when you are talking to Claude in the cloud, or the plugin is not installed: fxpilot pastes the image and your message there and sends them. It takes the keyboard for a few seconds, never touches a draft you left in the chat, sends nothing if the window moved to another conversation, and tells you when it could not send. In that case the drawing stays pending and the agent reads it with `user_drawing`.

Log lines work the same way: select them in the log panel, type in the balloon that opens next to them and press Enter. The agent gets the lines, which log they came from (server, client or NUI, player 1 or 2, simulator or real game) and your message, and the same **To** list says who gets them. Ctrl+C still copies the selection.

The plugin finds the daemon through `~/.fxpilot/daemons/<port>.json` (`%USERPROFILE%` on Windows), written when the daemon starts. It holds the local API token, so do not share it.

A remote agent (for example one that reaches your PC through Portspace and runs `fxpilot mcp` or `fxpilot call`) has no plugin to receive prompts, so the drawing comes back in tool results instead:

- Unseen drawings are appended to the result of any successful tool call, after its own content.
- While you are testing, the agent can wait for your next one with `user_drawing` and `{"wait_s": 50}`; the interface reports it as sent.
- With `"agent": "cloud"` too (a short name, always the same), it is one destination across `fxpilot call` processes and stays listed for 5 minutes after its last wait, so you can choose it in the window. A request made with **Ask Claude** while it is busy waits for it; drawings and log lines do not, and stay pending as before.
- It may use another `fxpilot.toml`: if a daemon of the same `server.dir` is already on the same `daemon.listen` (found through the file above, under the same user), it shares that daemon's token and drawings, and never restarts or stops it over a version difference.

## Ask for help while you play

Ask in the Claude conversation, in your own words ("give me a rifle"), or click the chat icon on a player's bar in the preview: a field opens in the bar, without covering the game. Type and press Enter. There is no command to type in the game and nothing to turn on.

From the preview, the request goes with which player it is about, where they are and whether they are in a vehicle, to the conversation shown next to the field. It is the same **To** choice as for drawings and log lines, and it is remembered. The agent acts through the MCP and answers in the game too.

- A Claude Code conversation needs the [plugin](#claude-code-plugin-recommended) 0.1.2 or newer; the list marks the older ones. A window of the Claude app needs no plugin: fxpilot pastes the request there.
- An agent waiting with `user_drawing`, `wait_s` and `agent` (a short name) stays in the list for 5 minutes between calls: while it is busy, the request waits for it.
- Nothing is sent without a chosen conversation, and never to another one: if it closed, the window says so.

The agent has ready actions in `game_action`: `teleport`, `heal`, `vehicle`, `weapon`, `clothes`, `model`, `object`, `clear`, `item` and `money` (the last two for ox_inventory, qb/qbx, ESX and vRP). When your server does one of them differently, the agent saves it with `game_action_save` in `actions.json`, next to `fxpilot.toml`; you can edit that file. A saved action replaces the built-in one of the same name, and a saved `say` (args `{text}`) shows the answers in your own chat.

## Testing multiplayer with a second player

In the emulator, `game_connect` with `player` 2, 3 or 4 is all it takes, and each one is its own account. The rest of this section is about the real game.

FiveM can run a second client on the same PC (`FiveM.exe -cl2`), and fxpilot drives both.

> **Experimental.** The second FiveM sometimes hangs while loading, right after it connects to the server. If `game_connect` with `{"player": 2}` takes more than 2 minutes, close it with `env_control` (`target: client2`, `action: stop`) and open it again.

1. `game_connect` opens player 1.
2. `game_connect` with `{"player": 2}` opens player 2. Player 1 must already be open: both use DevTools port 13172, the first client gets `127.0.0.1` and the second falls back to IPv6 `[::1]` (`client.devtools2`).
3. On player 2's character screen, pick **another** character with `nui_snapshot` and `nui_click` with `"player": 2`. Both clients share the same license, and loading the same character on both gets one kicked.
4. Pass `player` to any client tool (`game_*`, `nui_*`, `logs`), or per step in `game_run` to interleave the two in one batch:

```json
{ "steps": [
  { "do": "command", "command": "trade" },
  { "do": "nui_click", "resource": "trade", "text": "Accept", "player": 2 }
] }
```

`env_control` with `target: client2` starts, stops or restarts only player 2; `client` only player 1. `all` never opens player 2, but its `stop` and `restart` close it. `env_status` reports it as `client2`.

Some frameworks reject a second connection with the same license: you may need to turn that duplicate-license check off on the development server.

fxpilot opens player 2 through a shortcut it writes next to `fxpilot.toml` (`fxpilot-player2.lnk`). The two clients share `gta5_settings.xml`, so the light profile is restored only after both are closed.

## Caveats

- A number coming from JSON reaches Lua as an integer. Before passing it to a native with a float parameter, add `+ 0.0`.
- Stopping the daemon while it owns the server leaves FXServer with nowhere to write. Stop the server first (`env_control`).
- `db_restore` overwrites the current database with the snapshot.

## Developing

```powershell
node scripts/dev.mjs --config <fxpilot.toml>
```

Opens the window from source. Changes in `ui/src` show up at once, changes in `sim/` are bundled again in about a second and apply when the emulator restarts, and changes in Rust are compiled in debug with the window still open, which then reopens. Closing the window (or Ctrl+C) stops everything it started: the daemon, the emulator and the Vite server. Debug builds read the emulator from `sim/dist` instead of embedding it.

## Tests

```powershell
cargo test
```

```powershell
node tests/e2e.mjs --reconnect
```

```powershell
node sim/build.mjs; cargo build; node sim/test/run.mjs
```

`sim/build.mjs` downloads the engine at the commit in `sim/engine.json` and bundles the emulator into `sim/dist`, which `cargo build` embeds. Without it fxpilot still builds, and only the emulator is missing. `sim/test/run.mjs` tests the emulator through the MCP and needs no game.

`cargo test` covers the pure parts of the core. `tests/e2e.mjs` exercises the tools through the MCP and needs the environment up, with the character in game. It was written against a specific server (its own panel, commands and login screen): on another server, some tests need adjusting. With `--reconnect` it also drops the client from the server and tests the way back, picking the `FXPILOT_E2E_CHARACTER` character at login.

## Before pushing

GitHub Actions runs only when a version is going to production, so build and test locally before every push:

```powershell
cargo fmt --all --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
cargo build --release --locked
node --test plugins/fxpilot/scripts/mcp.test.js
```

When changing `ui/`, also run `npm ci` and `npm run tauri build` inside it.

## Releases

Merging to `master` a change in `src/`, `ui/`, `bridge/` or the Cargo files publishes a new version automatically.

To pick the version yourself, update it in `Cargo.toml`, `ui/src-tauri/Cargo.toml`, `ui/src-tauri/tauri.conf.json` and `ui/package.json`, add it to `CHANGELOG.md` and create the tag:

```powershell
git tag v0.1.1; git push origin v0.1.1
```

Or, without pushing a tag: Actions → Release → Run workflow, with `tag` = `v0.1.1` (the workflow creates the tag on the chosen commit).

The `Release` workflow runs the CI checks first and, only if they pass, builds on Windows and publishes the zip with `fxpilot.exe` and `fxpilot-ui.exe`.

## License

[MIT](LICENSE). Contributions are welcome through issues and pull requests.
