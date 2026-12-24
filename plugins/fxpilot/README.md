# fxpilot for Claude Code

Run and drive a local FiveM from Claude Code, and send it what you draw over the game. Windows only, for local development only. fxmind is not required.

```
/plugin install fxpilot --marketplace proelias7/fxpilot
```

In the desktop app: **+** next to the prompt box, **Plugins**, **Add marketplace** with `proelias7/fxpilot`, then add **fxpilot**.

## What it does

- **MCP** (`scripts/mcp.js`, needs Node.js 18+): starts `fxpilot mcp` for the project and passes its tools through. Without an `fxpilot.toml` it offers one tool, `fxpilot_setup`, which writes `.fxpilot/fxpilot.toml` from what it finds and never edits your server cfg. It shows no tools outside Windows, in projects with no FiveM server, or where fxmind's `fivem` pack or your own `fxpilot` MCP entry already serves them.
- **Drawings** (`hooks/register.ts`): in a conversation that is on screen, it reads `~/.fxpilot/daemons/*.json` and, when one is for this folder, asks that local daemon each second for a drawing, sending the conversation's id, a short title and the time of your last message. A drawing you sent is submitted as your message in the conversation you chose in fxpilot (and so are log lines you select in the fxpilot window and send with a note), and `Read` of that one image needs no permission (a deny or a rule of yours still applies). With fxmind 1.2.61, which had this same feature, each drawing still arrives once.

## Network

- `github.com/proelias7/fxpilot`: the first setup downloads the latest release into `~/.fxpilot/bin/` when no fxpilot is found, checked against the SHA-256 in its manifest. fxpilot then updates itself (`[update] auto = false` turns that off).
- The drawings feature talks only to the fxpilot daemon on `127.0.0.1`.
