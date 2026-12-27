#!/usr/bin/env node
"use strict";

/**
 * MCP do plugin: acha (ou baixa) o fxpilot.exe e o fxpilot.toml do projeto e repassa tudo para `fxpilot mcp`.
 *
 * - Sem fxpilot.toml, num projeto com servidor FiveM, serve só a tool fxpilot_setup, que o escreve e então
 *   liga as tools de verdade (tools/list_changed).
 * - Fica vazio fora do Windows, em projeto sem servidor FiveM e quando o MCP do fxmind (pack fivem) ou um
 *   registro próprio do fxpilot já serve estas tools aqui. FXPILOT_PLUGIN_MCP=1 ignora esse último caso.
 *
 * FXPILOT_EXE e FXPILOT_CONFIG apontam para um executável e um toml específicos.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");

const RELEASES = "https://github.com/proelias7/fxpilot/releases";
const EXES = ["fxpilot.exe", "fxpilot-ui.exe"];
const CONFIG_REL = ".fxpilot/fxpilot.toml";
const CONFIG_NAMES = ["fxpilot.toml", CONFIG_REL, ".fxmind/fxpilot/fxpilot.toml"];
const MAX_ZIP = 128 << 20;

const slash = (p) => String(p).replace(/\\/g, "/");
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const readText = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const readdir = (p) => { try { return fs.readdirSync(p); } catch { return []; } };

/** A pasta e até três acima dela. */
function upward(root) {
  const dirs = [path.resolve(root)];
  while (dirs.length < 4 && path.dirname(dirs.at(-1)) !== dirs.at(-1)) dirs.push(path.dirname(dirs.at(-1)));
  return dirs;
}

/** <...> que sobraram, fora dos comentários. */
const placeholders = (text) => [...new Set(text.replace(/^\s*#.*$/gm, "").match(/<[A-Z_]+>/g) || [])];

/** Os que impedem as tools de ligar: só o de server.dir. Os outros são coisas do modo Game. */
const blocking = (text) => placeholders(text.match(/^\s*dir\s*=.*$/m)?.[0] ?? "");

function findConfig(root, env = process.env) {
  if (env.FXPILOT_CONFIG) return path.resolve(env.FXPILOT_CONFIG);
  for (const dir of upward(root)) {
    const found = CONFIG_NAMES.map((name) => path.join(dir, name)).find(isFile);
    if (found) return found;
  }
  return null;
}

// ---- quem já serve as tools ----

/** O MCP que já serve as tools do fxpilot neste projeto ("fxmind" ou "fxpilot"), ou null. */
function servedBy(root, env = process.env, home = os.homedir()) {
  if (env.FXPILOT_PLUGIN_MCP === "1") return null;
  const user = readJSON(path.join(home, ".claude.json"));
  const project = Object.entries(user?.projects ?? {}).find(([dir]) => slash(dir).toLowerCase() === slash(path.resolve(root)).toLowerCase());
  const servers = { ...user?.mcpServers, ...project?.[1]?.mcpServers, ...readJSON(path.join(root, ".mcp.json"))?.mcpServers };
  if (servers.fxpilot) return "fxpilot";
  const packs = readJSON(path.join(root, ".fxmind", "packs.json"))?.packs;
  if (!Array.isArray(packs) || !packs.some((pack) => (pack?.id ?? pack) === "fivem")) return null;
  // O último arquivo que fala do plugin decide.
  let plugin = false;
  const settings = [path.join(home, ".claude", "settings.json"), path.join(root, ".claude", "settings.json"), path.join(root, ".claude", "settings.local.json")];
  for (const file of settings) {
    for (const [id, on] of Object.entries(readJSON(file)?.enabledPlugins ?? {})) if (id.startsWith("fxmind@")) plugin = on !== false;
  }
  return servers.fxmind || plugin ? "fxmind" : null;
}

// ---- executável ----

function findExe(config, env = process.env, home = os.homedir()) {
  if (env.FXPILOT_EXE) return env.FXPILOT_EXE;
  const managed = path.join(home, ".fxmind", "tools", "fxpilot");
  const newest = readdir(managed)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const candidates = [
    ...(config ? [path.join(path.dirname(config), "fxpilot.exe"), path.join(path.dirname(config), "target", "release", "fxpilot.exe")] : []),
    path.join(home, ".fxpilot", "bin", "fxpilot.exe"),
    ...newest.map((version) => path.join(managed, version, "fxpilot.exe")),
  ];
  return candidates.find(isFile) || null;
}

/** Arquivos de um .zip (guardados ou deflate) cujo nome está em `wanted`, pelo diretório central. */
function unzip(zip, wanted) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("the fxpilot download is not a zip");
  const found = {};
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n -= 1) {
    const nameLength = zip.readUInt16LE(at + 28);
    const name = path.posix.basename(slash(zip.toString("utf8", at + 46, at + 46 + nameLength)));
    if (wanted.includes(name)) {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      found[name] = zip.readUInt16LE(at + 10) === 0 ? data : zlib.inflateRawSync(data, { maxOutputLength: MAX_ZIP });
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return found;
}

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} (${url})`);
  return Buffer.from(await res.arrayBuffer());
}

/** Baixa o release mais novo para ~/.fxpilot/bin, conferindo os SHA-256 do manifest. Depois o fxpilot se atualiza sozinho. */
async function install(home = os.homedir(), fetcher = get) {
  const manifest = JSON.parse(String(await fetcher(`${RELEASES}/latest/download/fxpilot-manifest.json`)));
  const { tag, archive, archiveSHA, files } = manifest;
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || archive !== `fxpilot-${tag}-windows-x64.zip`) throw new Error("the fxpilot release manifest is invalid");
  const zip = await fetcher(`${RELEASES}/download/${tag}/${archive}`);
  if (sha256(zip) !== archiveSHA) throw new Error("the fxpilot download does not match its SHA-256");
  const found = unzip(zip, EXES);
  for (const name of EXES) if (!found[name] || sha256(found[name]) !== files?.[name]) throw new Error(`${name} does not match its SHA-256`);
  const dir = path.join(home, ".fxpilot", "bin");
  fs.mkdirSync(dir, { recursive: true });
  // O fxpilot.exe por último: é ele que diz que a instalação está completa.
  for (const name of [...EXES].reverse()) {
    const tmp = path.join(dir, `${name}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, found[name]);
    fs.renameSync(tmp, path.join(dir, name));
  }
  return path.join(dir, "fxpilot.exe");
}

// ---- fxpilot.toml ----

const cfgOf = (dir) => ["dev/dev.cfg", "server.cfg"].find((cfg) => isFile(path.join(dir, cfg)));

/** Pasta do servidor: a do projeto ou uma acima, com FXServer ou com cfg e resources/. */
function detectServer(root) {
  const exeOf = (dir) => ["artifacts/FXServer.exe", "FXServer.exe"].find((exe) => isFile(path.join(dir, exe)));
  const dirs = upward(root);
  const dir = dirs.find(exeOf) || dirs.find((d) => cfgOf(d) && isDir(path.join(d, "resources")));
  return dir ? { dir, exe: exeOf(dir) || null } : null;
}

/** O projeto é uma resource, ou uma pasta com resources direto nela: roda no servidor básico do fxpilot. */
const hasResource = (root) => ["", ...readdir(root)].some((name) => ["fxmanifest.lua", "__resource.lua"].some((file) => isFile(path.join(root, name, file))));

/** Linhas do cfg e dos que ele inclui com exec. */
function cfgLines(dir, rel, seen = new Set()) {
  const file = path.join(dir, rel);
  if (seen.has(file) || seen.size > 16) return [];
  seen.add(file);
  return readText(file).split(/\r?\n/).flatMap((raw) => {
    const line = raw.trim();
    const exec = /^exec\s+"?([^"]+)"?/.exec(line);
    return exec ? cfgLines(dir, exec[1].trim(), seen) : [line];
  });
}

/** bin de um MariaDB/MySQL já instalado, ou null. */
function detectDb(env = process.env) {
  const programs = env.ProgramFiles || "C:/Program Files";
  const under = (base, prefix) => readdir(base).filter((name) => name.startsWith(prefix)).sort().reverse().map((name) => path.join(base, name, "bin"));
  return [...under(programs, "MariaDB"), ...under(path.join(programs, "MySQL"), "MySQL Server"), "C:/xampp/mysql/bin", ...under("C:/laragon/bin/mysql", "")]
    .find((bin) => isFile(path.join(bin, "mysqld.exe")) || isFile(path.join(bin, "mariadbd.exe"))) || null;
}

/** Escreve .fxpilot/fxpilot.toml (nunca por cima de um existente) e diz o que falta preencher. Sem servidor, vale o básico. */
function writeConfig(root, args = {}, env = process.env) {
  const existing = findConfig(root, env);
  const server = args.server_dir ? detectServer(args.server_dir) || { dir: path.resolve(args.server_dir), exe: null } : detectServer(root);
  const cfg = args.cfg || (server && cfgOf(server.dir)) || "server.cfg";
  const lines = server ? cfgLines(server.dir, cfg) : [];
  const file = existing || path.join(root, CONFIG_REL);
  if (!existing) {
    const s = (value) => JSON.stringify(slash(value));
    // Mesmo sem o FiveM: o caminho padrão não impede o Emulator, e um placeholder impediria.
    const fivem = args.fivem_exe || path.join(env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "FiveM", "FiveM.exe");
    const db = args.db_bin_dir || detectDb(env);
    const port = lines.map((line) => /^endpoint_add_tcp\s+"?[^":]*:(\d+)/.exec(line)?.[1]).find(Boolean) || "30120";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Caminhos desta máquina e token: a pasta se ignora sozinha no git.
    fs.writeFileSync(path.join(path.dirname(file), ".gitignore"), "*\n");
    const own = server && `dir = ${s(server.dir)}
exe = ${s(args.server_exe || server.exe || "artifacts/FXServer.exe")}
args = ["+set", "onesync", "on", "+exec", ${s(cfg)}]
cfg = ${s(cfg)}
endpoint = "127.0.0.1:${port}"
bridge_dir = "resources/[local]"`;
    fs.writeFileSync(file, `# Written by the fxpilot setup. Every key: https://github.com/proelias7/fxpilot/blob/master/docs/configuration.md
[server]
${own || '# No server found: the Emulator runs the basic server built into fxpilot. To use yours, set its folder:\n# dir = "D:/fivem/my-server"'}

[db]
${db ? `embedded = false\nbin_dir = ${s(db)}` : "embedded = true"}
args = []

[client]
exe = ${s(fivem)}
devtools = "127.0.0.1:13172"

[daemon]
listen = "127.0.0.1:30125"
`);
  }
  const has = (name, value = ".+?") => lines.some((line) => new RegExp(`^sets?\\s+${name}\\s+"?${value}"?(\\s|$)`).test(line));
  const cfgMissing = server ? [["rcon_password"], ["mysql_connection_string"], ["server_mode", "development"]].filter(([name, value]) => !has(name, value)).map(([name, value]) => (value ? `set ${name} "${value}"` : `set ${name} "..."`)) : [];
  const text = readText(file);
  const fill = blocking(text);
  // O que só o modo Game precisa: valores por preencher e, no toml recém-escrito, o que não foi achado.
  const game = placeholders(text).filter((name) => !fill.includes(name)).map((name) => `${name} is not filled in`);
  if (!existing && !server) game.push("no server folder was found");
  if (!existing) {
    const exe = args.server_exe || server?.exe || "artifacts/FXServer.exe";
    if (server && !isFile(path.resolve(server.dir, exe))) game.push("FXServer was not found");
    const fivem = /^\[client\]\s*\nexe = "(.*)"$/m.exec(text)?.[1];
    if (!isFile(fivem ?? "")) game.push("FiveM was not found");
  }
  const basic = !/^\s*dir\s*=\s*["'][^"']/m.test(text);
  return { config: slash(file), written: !existing, basic, fill, game, cfg: server && slash(path.join(server.dir, cfg)), cfgMissing };
}

// ---- MCP ----

const SETUP_TOOL = {
  name: "fxpilot_setup",
  description:
    "Set fxpilot up for this FiveM project: writes .fxpilot/fxpilot.toml from what it finds (an existing one is kept), downloads fxpilot and turns its tools on (env_status, env_control, game_run, nui_*, ...). The tools run the resources in the Emulator, with no FiveM, FXServer or database; Game mode, with the real ones, is optional. Call it when the user wants to run, test or see their resources. With a server folder it runs that server; without one, the basic server built into fxpilot, enough for a resource that needs no framework. `game` and `cfgMissing` list what is missing only for Game mode. Ask the user for what is missing, never guess paths or passwords.",
  inputSchema: {
    type: "object",
    properties: {
      server_dir: { type: "string", description: "Server folder (the one with server.cfg and resources/), when it was not found." },
      server_exe: { type: "string", description: "Only for Game mode: FXServer.exe, relative to the server folder or absolute." },
      cfg: { type: "string", description: "The cfg that ensures the resources (+exec), relative to the server folder." },
      fivem_exe: { type: "string", description: "Only for Game mode: full path of FiveM.exe." },
      db_bin_dir: { type: "string", description: "Folder with mysqld.exe of an installed MariaDB or MySQL. Without it and with none found, Game mode runs fxpilot's own MariaDB." },
    },
  },
};

const childOf = (exe, config, stdio) => spawn(exe, ["--config", config, "mcp"], { cwd: path.dirname(config), stdio, windowsHide: true });

/** Servidor MCP próprio, até o fxpilot poder assumir: aí toda mensagem vai para ele. `tools` vazio = só ocupa o lugar. */
function serve({ root, tools, input = process.stdin, output = process.stdout, env = process.env, home = os.homedir(), ensureExe, start = childOf }) {
  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let hello = {};
  let child = null;

  /** Sobe o `fxpilot mcp`, repete o initialize do cliente e passa a repassar as mensagens. */
  function takeOver(exe, config) {
    return new Promise((resolve, reject) => {
      const next = start(exe, config, ["pipe", "pipe", "inherit"]);
      next.once("error", reject);
      next.once("exit", (code) => {
        reject(new Error(`fxpilot exited (code ${code}). Check it with: "${exe}" --config "${config}" check`));
        if (child === next) process.exit(code ?? 1);
      });
      next.stdin.on("error", () => undefined);
      readline.createInterface({ input: next.stdout }).on("line", (line) => {
        if (child) return void output.write(`${line}\n`);
        next.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
        child = next;
        send({ method: "notifications/tools/list_changed" });
        resolve();
      });
      next.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "fxpilot-plugin", method: "initialize", params: hello })}\n`);
    });
  }

  async function setup(args) {
    const report = writeConfig(root, args, env);
    if (report.fill.length) return { ready: false, ...report, next: `Ask the user for ${report.fill.join(", ")}, write them in ${report.config} and call fxpilot_setup again.` };
    const exe = findExe(report.config, env, home) || (await ensureExe());
    await takeOver(exe, report.config);
    let next = "The fxpilot tools are on: start with game_connect (no env), which runs the resources in the Emulator.";
    if (report.basic)
      next = `The fxpilot tools are on, with the basic server built into fxpilot (no framework). Put the resource in it with env_server, ${hasResource(root) ? `add "${slash(root)}"` : "add and the folder of the resource"}, then call game_connect. If the resource needs the user's own server, ask for its folder and set dir under [server] in ${report.config}.`;
    if (report.game.length || report.cfgMissing.length)
      next += " What is in game and cfgMissing is only for Game mode: deal with it only if the user wants the real FiveM (server_mode only in a dev cfg, never in production).";
    return { ready: true, ...report, exe: slash(exe), next };
  }

  readline
    .createInterface({ input })
    .on("line", async (line) => {
      if (child) return void child.stdin.write(`${line}\n`);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const { id, method, params } = message;
      if (id === undefined) return;
      if (method === "initialize") {
        hello = params ?? {};
        send({ id, result: { protocolVersion: hello.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fxpilot", version: "plugin" } } });
      } else if (method === "ping") send({ id, result: {} });
      else if (method === "tools/list") send({ id, result: { tools } });
      else if (method === "tools/call" && tools.some((tool) => tool.name === params?.name)) {
        const result = await setup(params.arguments ?? {}).then(
          (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] }),
          (error) => ({ isError: true, content: [{ type: "text", text: error.message }] }),
        );
        send({ id, result });
      } else send({ id, error: { code: -32601, message: `not available: ${method}` } });
    })
    .on("close", () => {
      if (child) child.stdin.end();
      else process.exitCode = 0;
    });
}

function main(env = process.env) {
  const root = path.resolve(env.CLAUDE_PROJECT_DIR || process.cwd());
  const empty = (why) => {
    console.error(`fxpilot: ${why}`);
    serve({ root, tools: [] });
  };
  if (process.platform !== "win32" && !env.FXPILOT_EXE) return empty("runs only on Windows; no tools here.");
  const other = servedBy(root, env);
  if (other) return empty(`the ${other} MCP already serves the fxpilot tools in this project; standing down.`);
  const config = findConfig(root, env);
  if (!config && !detectServer(root) && !hasResource(root)) return empty("no FiveM server folder (a .cfg with resources/) and no resource found in this project; no tools here.");
  const exe = findExe(config, env);
  if (config && exe && !blocking(readText(config)).length) {
    // Tudo pronto: o fxpilot fala direto com o cliente.
    const child = childOf(exe, config, "inherit");
    child.on("error", (error) => {
      console.error(`fxpilot: ${error.message}`);
      process.exit(1);
    });
    child.on("exit", (code) => process.exit(code ?? 1));
    return undefined;
  }
  return serve({ root, tools: [SETUP_TOOL], ensureExe: () => install() });
}

if (require.main === module) main();
module.exports = { findConfig, findExe, servedBy, install, detectServer, hasResource, writeConfig, placeholders, serve, SETUP_TOOL };
