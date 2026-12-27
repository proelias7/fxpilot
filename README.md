# fxpilot

**Program and test FiveM resources without opening the game, on your own or with your AI agent.**

Claude Code · Codex · Cursor · Gemini CLI · OpenCode · Copilot

[Website](https://proelias7.github.io/fxpilot/) · [What's new](https://proelias7.github.io/fxpilot/patch-notes.html) · [Documentation](#documentation)

---

fxpilot is for people who write FiveM scripts, NUIs and mods. Its **Emulator** runs your resources in a light window, with no FiveM, FXServer or database server. You play in it, and your agent uses the same screen through MCP: it runs commands, clicks your NUIs, reads the logs and fixes what broke, without taking your mouse or keyboard.

- **Your server or a single resource.** It runs your server folder, or a basic server that comes with fxpilot.
- **Up to four players** on one screen, to test what happens between them.
- **Your data stays safe.** It works on a copy of your database.
- **The real game when you need it.** Game mode starts your database, FXServer and FiveM, with the same tools.

It is for local development only, and it is not the whole game: [see what the Emulator does not do](https://github.com/proelias7/fxpilot/blob/master/docs/emulator.md) and check your work in FiveM before you release.

## Install

You need Windows 10 or 11, [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 24.16 or newer (not 25 or 26.0).

**Ask your agent.** Paste this in the chat, inside your project:

```text
Install fxpilot in this project, following https://github.com/proelias7/fxpilot/blob/master/INSTALL.md
```

**Or in the terminal**, in your project folder, with the flag of your agent (`--claude`, `--codex`, `--cursor`, `--gemini`, `--opencode` or `--copilot`):

```powershell
npx --yes github:proelias7/fxpilot --codex
```

**Or as a plugin**, in Claude Code: `/plugin install fxpilot --marketplace proelias7/fxpilot`

Then restart your agent and ask: *"run my resource in fxpilot and test it"*.

## Your agent

The tools are the same in every agent. The setup was tested in Claude Code, Codex and OpenCode; Cursor, Gemini CLI and Copilot follow their documented format and still need a test. One thing works only with Claude for now: what you draw or write in the fxpilot window goes straight into the open conversation. In the others, it arrives with the agent's next fxpilot call, or right away if you ask the agent to wait for it. [More about each agent](https://github.com/proelias7/fxpilot/blob/master/docs/agents.md).

## Documentation

| | |
|---|---|
| [INSTALL.md](https://github.com/proelias7/fxpilot/blob/master/INSTALL.md) | Step-by-step installation, written for the agent |
| [AI agents](https://github.com/proelias7/fxpilot/blob/master/docs/agents.md) | What works in each one, registering by hand, the list of tools |
| [Using fxpilot](https://github.com/proelias7/fxpilot/blob/master/docs/usage.md) | Drawing for the agent, asking for things while you play, two players |
| [Emulator and Game modes](https://github.com/proelias7/fxpilot/blob/master/docs/emulator.md) | What the Emulator does and does not do, using models and sounds of your GTA V |
| [Configuration](https://github.com/proelias7/fxpilot/blob/master/docs/configuration.md) | `fxpilot.toml`, database, updates, uninstall |

It also works well with [fxmind](https://github.com/proelias7/fxmind), an optional sister project that gives your agents a shared memory of your code.

## License

fxpilot is free to use, also for commercial work. You may not sell, redistribute or copy it: see the [terms of use](LICENSE). It includes [third-party software](THIRD_PARTY_NOTICES.md) under its own licenses. Versions 0.1.x are MIT.

Report bugs and suggest ideas in the [GitHub issues](https://github.com/proelias7/fxpilot/issues).
