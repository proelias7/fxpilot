# Configuration

`fxpilot.toml` tells fxpilot where your server is. The [installer](../INSTALL.md) writes it to `.fxpilot/fxpilot.toml` in your project; this page describes every key. Do not commit it: it holds paths of your PC.

## `fxpilot.toml`

To run your own server, the Emulator needs only its folder (without one, it runs the [basic server](emulator.md#basic-server)). This is enough:

```toml
[server]
dir = "D:/fivem/my-server"   # the folder with the cfg and resources/
cfg = "server.cfg"           # the cfg that ensures the resources, relative to dir
```

Every other key has a default. To have the Emulator start from a copy of your own database, also set `[db]` (`db.bin_dir` or `db.embedded`) and keep `mysql_connection_string` in the cfg. To start from the full model, with the Game mode keys commented out:

```powershell
Copy-Item fxpilot.example.toml fxpilot.toml   # from the repository or the release zip
```

Set `server.dir` to the real folder, using `/`, and check the other keys. To convert a Windows path:

```powershell
"$env:LOCALAPPDATA\FiveM\FiveM.exe" -replace '\\', '/'
```

An older `fxpilot.exe` (0.1.x) needs `[server]`, `[db]`, `[client]` and `[daemon]` filled in.

Keys:

| Key | Used by | Value |
|---|---|---|
| `server.dir` | both | server folder. Without it, the Emulator runs the [basic server](emulator.md#basic-server) |
| `server.cfg` | both | the `+exec` cfg, relative to `server.dir`. Default `server.cfg` |
| `server.exe` | Game | FXServer, relative to `server.dir`. Default `artifacts/FXServer.exe` |
| `server.args` | both | the same arguments the user already uses to start the server (see their `.bat`/`.cmd`); the Emulator reads the `+set` and `+exec` ones. Default `+set onesync on +exec <server.cfg>` |
| `server.endpoint` | Game | `127.0.0.1:<endpoint_add_tcp port>`. Default `127.0.0.1:30120` |
| `server.bridge_dir` | Game | a folder inside `resources/`; fxpilot creates `agent_bridge` in it. Default `resources/[local]` |
| `db.embedded` | Game, and the Emulator's database copy | optional `[db]`: `true` to let fxpilot run its own MariaDB ([embedded database](#embedded-database-optional)); `false` to use the one already installed |
| `db.bin_dir` | Game, and the Emulator's database copy | only without `embedded`: folder that contains `mysqld.exe`, `mysqldump.exe` and `mysql.exe` |
| `db.editor` | Game | optional: full path to `heidisql.exe` for the **Database** button |
| `client.exe` | Game | full path to `FiveM.exe`. Default `%LOCALAPPDATA%\FiveM\FiveM.exe` |
| `client.devtools` | Game | leave `127.0.0.1:13172` (FiveM NUI DevTools) |
| `client.devtools2` | Game | optional: NUI DevTools of player 2 (`FiveM.exe -cl2`). Default: `[::1]` with the port of `client.devtools` |
| `client.light` | Game | optional `[client.light]` (`enabled`, `width`, `height`, `disable_reshade`): FiveM opened by fxpilot runs with low graphics in a small window; your `gta5_settings.xml` is backed up and restored when it closes (if it doesn't exist, one is created from `Documents/Rockstar Games/GTA V/settings.xml` or a minimal file, and deleted afterwards). With `disable_reshade = true` (default) ReShade DLLs in `FiveM.app/plugins` are renamed to `*.fxpilot-off` meanwhile. `game_connect` and `env_control` report the result in `light_profile`. `enabled = false` turns it off |
| `client.open_ui` | Game | optional, under `[client]`, default `true`: `game_connect` with `env: "game"` and `env_control` (client/all) also open the fxpilot interface, and report it in `interface` (`opened`, `already_open`, `disabled` or `failed: reason`). A missing interface never stops the game from opening |
| `daemon.listen` | both | leave `127.0.0.1:30125`, or another free port. Each `fxpilot.toml` has its own token, so two of them cannot share a running daemon: the second one gets an error and nothing is stopped |

## Server cfg (Game mode)

Only for Game mode: the Emulator does not need these lines, although `mysql_connection_string` is also what lets it copy your own database.

The cfg the server loads with `+exec` (or a cfg it includes with `exec`) must have these three lines. Do not make up values: if any is missing, show it to the user and ask them to set it.

```cfg
set rcon_password "a-password"
set mysql_connection_string "server=127.0.0.1;uid=root;password=;database=database_name;port=3306"
set server_mode "development"
```

Without `server_mode "development"` the bridge does not open the server Lua route. Never put this line in a production cfg.

For `game_screenshot`, the server needs the `screenshot-basic` resource started.

## Embedded database (optional)

With `embedded = true` under `[db]`, fxpilot does not need a MariaDB or MySQL installed on the machine. On the first `env_control` with `target: db` (or `all`), it:

1. downloads the official portable MariaDB zip (`db.version`, default `11.8.3`) from archive.mariadb.org into `mariadb/` next to `fxpilot.toml`, using the `curl.exe` and `tar.exe` that ship with Windows 10/11;
2. creates the data folder `mariadb/data`;
3. starts `mariadbd` on `127.0.0.1` with the port from `mysql_connection_string`;
4. creates the database from `mysql_connection_string` and, if `uid` is not `root`, that user with full access to it. With `uid=root`, root gets the connection string password.

The Emulator does not need any of this: without a database on the machine it starts with an empty one, and nothing is downloaded.

Nothing is installed in Windows: deleting `mariadb/` removes everything, data included. Pick a port that no other MySQL uses (for example `3307`), otherwise fxpilot sees the other server as already running. Snapshots and `db_query` work the same in both modes.

Leave `embedded` out (or `false`) to keep using the MariaDB or MySQL already on the machine through `db.bin_dir`.

## Database editor

The **Database** icon in the top bar, in Game mode with the database running, (or `fxpilot.exe --config fxpilot.toml db-editor`) opens HeidiSQL already connected to the server database. It uses `db.editor` if set, otherwise HeidiSQL installed in Program Files, otherwise it downloads the portable HeidiSQL into `heidisql/` next to `fxpilot.toml`. It works with the embedded database and with an installed one.

Next to `fxpilot.toml`, fxpilot writes the token (`.bridge-token`), the logs (`logs/`), the database snapshots (`snapshots/`), the images saved by `call` (`screenshots/`) and the drawings sent from the interface (`drawings/`, the newest 20). Without `--config`, it looks for `fxpilot.toml` in the current folder.

## Updates

On Windows, `fxpilot.exe` checks the latest GitHub release in the background when it starts as `mcp`, `daemon` or `ui`, at most once every 6 hours. A newer version is downloaded, verified against the SHA-256 hashes in the release's `fxpilot-manifest.json`, and swapped in next to the running executable (`fxpilot.exe`, plus `fxpilot-ui.exe` if it is already there). It applies the next time fxpilot starts; the previous files are kept as `*.old` until then.

The fxpilot window also checks for an update when it opens and shows it with a **Download** button. Once downloaded, choose **Restart now** or **Install on next start**.

It is skipped for installs managed by fxmind (`.fxmind/tools/fxpilot`), which updates fxpilot itself. To disable it, set this in `fxpilot.toml`, or set the `FXPILOT_NO_UPDATE=1` environment variable:

```toml
[update]
auto = false
```

## Uninstall

There is no installer, so nothing is left in the Windows registry. Stop what fxpilot started (`env_control`, or **Stop** in the window) and close the window and the agent, then delete:

- the folder with `fxpilot.exe`, and the `fxpilot.toml` of your project with the `logs/`, `snapshots/` and `.sim/` next to it;
- `resources/.../agent_bridge` in your server, in the folder set in `bridge_dir`;
- `%LOCALAPPDATA%\fxpilot` (updates) and `~/.fxpilot` (the executables, the emulator, the map and the game files you exported);
- the MCP entry in your agent.

With `db.embedded = true`, the database is in `mariadb/`, next to `fxpilot.toml`: make a copy first if you need its data.
