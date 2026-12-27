# fxpilot for Claude Code

Program FiveM resources from Claude Code without FiveM or FXServer, and send it what you draw over the game. The Emulator, the default, needs Node.js 24.16+ and WebView2; it runs your server folder (a `.cfg` with `resources/`) or, without one, a basic server built into fxpilot. Game mode, with the real FXServer and FiveM, is optional. Windows only, for local development only. fxmind is not required.

```
/plugin install fxpilot --marketplace proelias7/fxpilot
```

In the desktop app: **+** next to the prompt box, **Plugins**, **Add marketplace** with `proelias7/fxpilot`, then add **fxpilot**.

## What it does

- **MCP** (`scripts/mcp.js`, the script runs on Node.js 18+, the Emulator needs 24.16+): starts `fxpilot mcp` for the project and passes its tools through. Without an `fxpilot.toml` it offers one tool, `fxpilot_setup`, which writes `.fxpilot/fxpilot.toml` from what it finds and never edits your server cfg. With no server folder, a project that is a resource runs in the basic server: a missing server, FXServer, FiveM or cfg line is reported as needed only for Game mode. It shows no tools outside Windows, in projects with no FiveM server folder and no resource, or where fxmind's `fivem` pack or your own `fxpilot` MCP entry already serves them.
- **Drawings** (`hooks/register.ts`): in a conversation that is on screen, it reads `~/.fxpilot/daemons/*.json` and, when one is for this folder, asks that local daemon each second for a drawing, sending the conversation's id, a short title and the time of your last message. A drawing you sent is submitted as your message in the conversation you chose in fxpilot (and so are log lines you select in the fxpilot window and send with a note), and `Read` of that one image needs no permission (a deny or a rule of yours still applies). With fxmind 1.2.61, which had this same feature, each drawing still arrives once.

## Network

- `github.com/proelias7/fxpilot`: the first setup downloads the latest release into `~/.fxpilot/bin/` when no fxpilot is found, checked against the SHA-256 in its manifest. fxpilot then updates itself (`[update] auto = false` turns that off).
- The drawings feature talks only to the fxpilot daemon on `127.0.0.1`.

## License

Free to use, under the [terms of use](https://github.com/proelias7/fxpilot/blob/master/LICENSE).
