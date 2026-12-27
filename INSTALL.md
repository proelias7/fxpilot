# Installing fxpilot (instructions for the agent)

You are an AI agent installing fxpilot for the user. Follow the steps in order, in the user's project folder. Commands are PowerShell.

- fxpilot runs only on Windows.
- Ask the user before installing any program or changing a security setting.
- Never make up paths, passwords or database names. Ask for what you cannot find.

## 1. Look for an existing install

These checks only read:

```powershell
# Running now: the executable, and its fxpilot.toml after --config
Get-CimInstance Win32_Process -Filter "Name='fxpilot.exe'" | Format-List ExecutablePath, CommandLine
# Already registered in an agent
".mcp.json", ".cursor\mcp.json", ".codex\config.toml", ".gemini\settings.json", "opencode.json", "$env:USERPROFILE\.claude.json", "$env:USERPROFILE\.codex\config.toml" |
  Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Select-String -LiteralPath $_ -Pattern fxpilot -List | Select-Object Path }
# Downloaded before, by the installer or by fxmind
Get-ChildItem "$env:USERPROFILE\.fxpilot\bin\fxpilot.exe", "$env:USERPROFILE\.fxmind\tools\fxpilot\*\fxpilot.exe" -ErrorAction SilentlyContinue
```

| Found | Do |
|---|---|
| You already have the fxpilot tools (`env_status`, `game_connect`, ...), its own or served by fxmind | Nothing to install. Go to step 4 |
| An `fxpilot.exe` or `fxpilot.toml` somewhere else (an extracted zip, for example) | Keep using it: set `$env:FXPILOT_EXE` and `$env:FXPILOT_CONFIG` to their full paths before step 3 |
| Nothing | Continue |

Do not update, reinstall or stop a running fxpilot unless the user asks.

## 2. Check the requirements

| Item | Check | If missing |
|---|---|---|
| Node.js 24.16 or newer (not 25 or 26.0) | `node --version` | `winget install OpenJS.NodeJS.24`, then open a new terminal |
| Git | `git --version` | `winget install Git.Git`, then open a new terminal |
| WebView2 | comes with an up-to-date Windows | update Windows, or install the Microsoft Edge WebView2 Runtime |

FiveM, FXServer and a database are **not** needed.

## 3. Install

Run this in the project folder with the flag of the agent you are: `--claude`, `--codex`, `--cursor`, `--gemini`, `--opencode` or `--copilot`. Use more than one if the user works with several.

```powershell
npx --yes github:proelias7/fxpilot --codex
```

It finds the server folder (the one with `server.cfg` and `resources/`) in the project or up to three folders above, writes `.fxpilot/fxpilot.toml`, downloads the latest release to `~/.fxpilot/bin` (checked against its SHA-256) and adds fxpilot to the project's MCP configuration, keeping what is already there.

- **Server in another folder:** ask the user where it is and add `--server "D:/path/to/server"`.
- **No server:** fine. fxpilot uses the basic server built into it, enough for a resource that needs no framework (vRP, QBCore, ESX).
- **Claude Code:** the plugin is an alternative that also brings the user's drawings into the conversation: `claude plugin install fxpilot --marketplace proelias7/fxpilot`.
- **Another agent, or no MCP at all:** see [Register by hand](docs/agents.md#register-by-hand) and [Without MCP](docs/agents.md#without-mcp-shell-only).

Show the user the summary it prints and fix the problems it lists. The files it writes hold paths of this PC: do not commit them.

## 4. Restart and test

The tools show up after the agent restarts or reloads its MCP servers. Codex and Gemini CLI also need the project folder to be trusted; Cursor may need fxpilot turned on in its MCP settings. Ask the user to do it, then:

1. `game_connect` starts the Emulator and joins it. With the basic server, first add the resource with `env_server` and `add`.
2. `game_state` should return the player's position and health.
3. If the server has a character screen, use `nui_snapshot` and `nui_click` on it.

`ui_open` opens the fxpilot window for the user.

## 5. Game mode (only if the user asks for the real game)

It needs FXServer in the server folder, the FiveM client, and three lines in the development cfg. Show the user what is missing and let them set it, never in a production cfg: see [Server cfg](docs/configuration.md#server-cfg-game-mode).

Pass `env: "game"` to the tools:

1. `env_control` with `target: db`, `action: start`, then the same with `target: server`. `env_status` shows both.
2. `game_connect` opens FiveM, connects and installs the bridge. The user picks the character.
3. `game_state` should return the player's position and health.

Open the server and FiveM only through fxpilot. Never start `FiveM.exe`, a `fivem://` link or the server's `.bat` yourself: the game would open outside the fxpilot window, without logs.

## If something fails

- **`check` tells what is wrong:** `& "$env:USERPROFILE\.fxpilot\bin\fxpilot.exe" --config ".fxpilot\fxpilot.toml" check`. `problems` is what stops the Emulator; `game` is only for Game mode.
- **The executable disappears, or is blocked:** the antivirus may have quarantined it, because it is unsigned. With the user's permission, add its folder to the exclusions, in an **administrator** PowerShell: `Add-MpPreference -ExclusionPath "$env:USERPROFILE\.fxpilot\bin"`. With another antivirus, ask the user to add it by hand.
- **No Git, or `npx` cannot download:** get the zip from the [latest release](https://github.com/proelias7/fxpilot/releases/latest), extract it, create the [`fxpilot.toml`](docs/configuration.md) next to the executables and [register it by hand](docs/agents.md#register-by-hand).

- **Claude Code says the plugin's marketplace was not updated, because the address may belong to somebody else:** the repository was recreated in version 0.2.0. A plugin installed before that keeps working, but has to be added again once: `claude plugin marketplace remove fxpilot`, then `claude plugin marketplace add proelias7/fxpilot` and `claude plugin install fxpilot@fxpilot`.

Updates are automatic. To turn them off or uninstall, see [Configuration](docs/configuration.md#updates).
