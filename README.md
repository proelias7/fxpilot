# fxpilot

Local FiveM development environment for working with AI agents. It starts the database, FXServer and client, gathers the logs, and gives the agent an MCP to drive the game and the NUIs without using your keyboard, mouse or window focus.

**Website:** https://proelias7.github.io/fxpilot/

For local development only. The bridge runs arbitrary Lua on the server and the client.

## Parts

| Part | Where | What it does |
|---|---|---|
| Core | `src/` (Rust) | One binary with three modes: `mcp`, `daemon` and `install` |
| Bridge | `bridge/agent_bridge/` (Lua) | Resource that runs the actions in the game; embedded in the binary |
| Interface | `ui/` (Tauri + React) | Window with process state, logs and the docked game |

## How it works

- **Client actions:** the core talks to the FiveM NUI DevTools (`localhost:13172`) and calls a bridge NUI callback. It does not go through the server; about 10 ms per call.
- **Server Lua:** bridge HTTP route at `http://127.0.0.1:30120/agent_bridge/`, guarded by a token and restricted to `127.0.0.1` and `server_mode "development"`. About 50 ms.
- **NUI:** clicks, keys and DOM reads go through DevTools, without moving the cursor.
- **Daemon:** resident process that owns the database and any FXServer it starts. It exposes a local API (`daemon.listen`) used by the MCP and the interface. The MCP starts it on its own when needed.
- **Server logs:** complete when fxpilot starts the server (process output, also written to `logs/server.log`). With a server started elsewhere, only what the bridge captured since it came up.

## Installation (instructions for the agent)

Follow these steps in order. fxpilot only runs on Windows (it uses `.exe`, PowerShell and the `fivem://` protocol). All commands are PowerShell, run from the repository folder unless stated otherwise. Do not commit `fxpilot.toml`: it holds the machine's paths and is already in `.gitignore`.

Never make up paths, passwords or database names. Whatever you cannot find out with the commands below, ask the user.

### 1. Prerequisites

Check each one and install what is missing, asking the user for permission before installing:

| Item | How to check | If missing |
|---|---|---|
| Git | `git --version` | `winget install Git.Git` |
| Visual Studio Build Tools (C++), required by Rust on Windows | `& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath` (no output = missing) | `winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` |
| Rust | `cargo --version` | `winget install Rustlang.Rustup` |
| Node.js 20+ (only for the interface and the tests) | `node --version` | `winget install OpenJS.NodeJS.LTS` |
| Local FiveM server with FXServer | ask the user for the folder (the one with `server.cfg` and `resources/`) | — |
| MariaDB or MySQL | `Get-Command mysqld -ErrorAction SilentlyContinue` or `Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mysqld.exe"`; if not found, ask the user | — |
| FiveM client | `Test-Path "$env:LOCALAPPDATA\FiveM\FiveM.exe"` | — |

After installing Rust or Node, open a new PowerShell so the `PATH` is updated.

### 1.1 Get the repository

If you are not in it yet:

```powershell
git clone https://github.com/proelias7/fxpilot.git
cd fxpilot
```

### 2. Check the server cfg

The cfg the server loads with `+exec` must have these three lines. Do not make up values: if any is missing, show it to the user and ask them to set it.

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
| `db.bin_dir` | folder that contains `mysqld.exe`, `mysqldump.exe` and `mysql.exe` |
| `client.exe` | full path to `FiveM.exe` |
| `client.devtools` | leave `127.0.0.1:13172` (FiveM NUI DevTools) |
| `daemon.listen` | leave `127.0.0.1:30125`, or another free port |

Next to `fxpilot.toml`, fxpilot writes the token (`.bridge-token`), the logs (`logs/`) and the database snapshots (`snapshots/`). Without `--config`, it looks for `fxpilot.toml` in the current folder.

### 4. Build

To skip building, download the zip from the [latest release](https://github.com/proelias7/fxpilot/releases/latest): it ships `fxpilot.exe`, `fxpilot-ui.exe` and `fxpilot.example.toml`. Extract it to a folder, create `fxpilot.toml` next to the executables, and use that folder as `<repo>\target\release` in the next steps (`--config` points to its `fxpilot.toml`). In that case Rust and Node are not needed.

```powershell
cargo build --release
```

Interface (optional, needs Node.js and WebView2, which ships with an up-to-date Windows 10/11):

```powershell
cd ui; npm install; npm run tauri build
```

The core ends up in `target/release/fxpilot.exe` and the interface in `ui/src-tauri/target/release/fxpilot-ui.exe`. The interface finds `fxpilot.toml` by walking up the folders from the executable, or through the `FXPILOT_CONFIG` variable.

### 5. Register the MCP in Claude Code

Run it in the server project folder, with this repository's absolute paths:

```powershell
claude mcp add fxpilot --scope local -- "<repo>\target\release\fxpilot.exe" --config "<repo>\fxpilot.toml" mcp
```

Replace `<repo>` with this repository's absolute path (`(Get-Location).Path` inside it).

Other MCP clients (stdio transport), for example in a `.mcp.json`:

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

### 6. Verify

The MCP only shows up after the client session restarts. Then, through the tools:

1. `env_status` — shows database, server and client.
2. If the database is not up, `env_control` with `target: db`, `action: start`. Then, if the server is not up, `target: server`, `action: start`. (`target: all` starts database, server and client, in that order.)
3. `game_connect` — opens FiveM, connects and installs the bridge. The user picks the character, or use `nui_snapshot` and `nui_click` on the selection screen.
4. `game_state` — should return the player's position and health.

If the server is already running on its own, `fxpilot.exe --config fxpilot.toml install` only installs the bridge.

## MCP tools

| Group | Tools |
|---|---|
| Game | `game_state`, `game_lua`, `game_run`, `game_screenshot`, `game_connect` |
| NUI | `nui_list`, `nui_snapshot`, `nui_click`, `nui_type`, `nui_key`, `nui_eval`, `nui_screenshot` |
| Environment | `env_status`, `env_control`, `server_command`, `logs` |
| Database | `db_query`, `db_snapshot`, `db_restore`, `db_snapshots` |

`game_run` runs several steps in one call, stops at the first one that fails, and returns the player's final state and the new errors from all three logs.

## Caveats

- A number coming from JSON reaches Lua as an integer. Before passing it to a native with a float parameter, add `+ 0.0`.
- Stopping the daemon while it owns the server leaves FXServer with nowhere to write. Stop the server first (`env_control`).
- `db_restore` overwrites the current database with the snapshot.

## Tests

```powershell
cargo test
```

```powershell
node tests/e2e.mjs --reconnect
```

`cargo test` covers the pure parts of the core. `tests/e2e.mjs` exercises the tools through the MCP and needs the environment up, with the character in game. It was written against a specific server (its own panel, commands and login screen): on another server, some tests need adjusting. With `--reconnect` it also drops the client from the server and tests the way back, picking the `FXPILOT_E2E_CHARACTER` character at login.

## Releases

Update the version in `Cargo.toml`, `ui/src-tauri/Cargo.toml`, `ui/src-tauri/tauri.conf.json` and `ui/package.json`, add it to `CHANGELOG.md` and create the tag:

```powershell
git tag v0.1.1; git push origin v0.1.1
```

Or, without pushing a tag: Actions → Release → Run workflow, with `tag` = `v0.1.1` (the workflow creates the tag on the chosen commit).

The `Release` workflow builds on Windows and publishes the zip with `fxpilot.exe` and `fxpilot-ui.exe`.

## License

[MIT](LICENSE). Contributions are welcome through issues and pull requests.
