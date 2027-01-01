# fxpilot for Claude Code

Program FiveM resources from Claude Code, run them in an emulator or on a local FiveM, and send Claude what you draw over the game. Windows only, for local development only. **fxpilot itself is private and is not included**: the plugin needs the `fxpilot.exe` and `fxpilot-ui.exe` you received. The Emulator, the default, needs WebView2; Game mode, with the real FXServer and FiveM, is optional.

## Install

1. Put `fxpilot.exe` and `fxpilot-ui.exe` in `%USERPROFILE%\.fxpilot\bin`.
2. Add the plugin (Git must be installed). In Claude Code:

   ```
   /plugin marketplace add proelias7/fxpilot
   /plugin install fxpilot@fxpilot
   ```

   Or in a terminal:

   ```
   claude plugin marketplace add proelias7/fxpilot
   claude plugin install fxpilot@fxpilot
   ```

   Or in the desktop app: **+** next to the prompt box, **Plugins**, **Add marketplace** with `proelias7/fxpilot`, then add **fxpilot**.
3. Restart Claude Code in your FiveM project and ask it to set up fxpilot.

If the project already has fxpilot in `.mcp.json` or through fxmind, those keep serving the tools and the plugin only adds the drawings.

### Update

```
claude plugin marketplace update fxpilot
claude plugin update fxpilot@fxpilot
```

This updates the plugin only. Restart Claude Code afterwards.

### Remove

```
claude plugin uninstall fxpilot@fxpilot
```

## What it does

- **MCP** (`scripts/mcp.cmd`): runs `fxpilot.exe plugin` with the first of `FXPILOT_EXE`, `%USERPROFILE%\.fxpilot\bin\`, or the most recently modified version folder in `%USERPROFILE%\.fxmind\tools\fxpilot\`. That starts `fxpilot mcp` for the project and passes its tools through. Without an `fxpilot.toml` it offers one tool, `fxpilot_setup`, which writes `.fxpilot/fxpilot.toml` from what it finds and never edits your server cfg. It shows no tools in projects with no FiveM server folder and no resource, or where fxmind's `fivem` pack or your own `fxpilot` MCP entry already serves them. With no `fxpilot.exe` at all, `scripts/mcp.ps1` offers only `fxpilot_setup`, in a FiveM project.
- **Drawings** (`hooks/register.ts`): in a conversation that is on screen, it reads `~/.fxpilot/daemons/*.json` and, when one is for this folder, asks that local daemon each second for a drawing, sending the conversation's id, a short title and the time of your last message. A drawing you sent is submitted as your message in the conversation you chose in fxpilot (and so are log lines you select in the fxpilot window and send with a note), and `Read` of that one image needs no permission (a deny or a rule of yours still applies).

## Network

- The drawings feature talks only to the fxpilot daemon on `127.0.0.1`.
- `fxpilot_setup` tries the releases of `github.com/proelias7/fxpilot` only when no `fxpilot.exe` is found. If there is no release to download, use the executables you received.

## Rights

Copyright (c) 2026 proelias7. All rights reserved.
