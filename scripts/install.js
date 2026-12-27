#!/usr/bin/env node
"use strict";

/**
 * Instala o fxpilot no projeto da pasta atual, para um ou mais agentes:
 *   npx --yes github:proelias7/fxpilot --codex
 *
 * Escreve o fxpilot.toml e baixa o executável (pelo mcp.js do plugin), registra o servidor MCP "fxpilot"
 * no arquivo de projeto de cada agente e roda `fxpilot check`. Nunca troca um registro que já existe nem
 * reescreve um arquivo que não conseguiu ler.
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { findExe, install, writeConfig } = require("../plugins/fxpilot/scripts/mcp.js");

const slash = (p) => String(p).replace(/\\/g, "/");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Arquivo de projeto de cada agente, onde ficam os servidores e o formato da entrada. */
const AGENTS = {
  claude: { file: ".mcp.json", key: "mcpServers", left: "Claude Code: approve the fxpilot server when it asks." },
  cursor: { file: ".cursor/mcp.json", key: "mcpServers", left: "Cursor: turn fxpilot on under MCP in the settings if it is off." },
  codex: { file: ".codex/config.toml", toml: true, left: "Codex: trust this folder when Codex asks, project config is ignored otherwise." },
  gemini: { file: ".gemini/settings.json", key: "mcpServers", left: "Gemini: trust this folder when Gemini asks (trusted folders), project config is ignored otherwise." },
  opencode: { file: "opencode.json", alt: "opencode.jsonc", key: "mcp", schema: "https://opencode.ai/config.json", entry: (command, args) => ({ type: "local", command: [command, ...args] }) },
  copilot: { file: ".mcp.json", key: "mcpServers", entry: (command, args) => ({ type: "stdio", command, args }) },
};

const USAGE = `Usage: npx --yes github:proelias7/fxpilot <agent...> [--server <dir>] [--cfg <file>] [--force]

Run it in your project folder.

Agents (one or more): ${Object.keys(AGENTS).map((name) => `--${name}`).join(" ")}

  --server <dir>  your FiveM server folder, when it is not found
  --cfg <file>    the cfg that ensures your resources, relative to the server folder
  --force         install even if fxmind already serves the fxpilot tools here
  --help          show this help`;

function parse(argv) {
  const options = { agents: [], args: {}, force: false, help: false, bad: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const name = flag.slice(2);
    if (flag === "--help") options.help = true;
    else if (flag === "--force") options.force = true;
    else if (flag === "--server" || flag === "--cfg") {
      const value = argv[(i += 1)];
      if (!value || value.startsWith("--")) options.bad = `${flag} needs a value`;
      else options.args[flag === "--server" ? "server_dir" : "cfg"] = value;
    } else if (flag.startsWith("--") && Object.hasOwn(AGENTS, name)) {
      if (!options.agents.includes(name)) options.agents.push(name);
    } else options.bad = `unknown argument: ${flag}`;
  }
  // Claude e Copilot dividem o .mcp.json: uma entrada só, no formato do Copilot, que o Claude também lê.
  if (options.agents.includes("copilot")) options.agents = options.agents.filter((name) => name !== "claude");
  return options;
}

const hasFxmind = (root) => {
  try {
    const { packs } = JSON.parse(fs.readFileSync(path.join(root, ".fxmind", "packs.json"), "utf8"));
    return Array.isArray(packs) && packs.some((pack) => (pack?.id ?? pack) === "fivem");
  } catch {
    return false;
  }
};

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** Registra no config.toml do Codex, acrescentando a tabela no fim. */
function registerToml(file, command, args) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const name = `(?:fxpilot|"fxpilot"|'fxpilot')`;
  if (new RegExp(`^\\s*(?:\\[\\s*mcp_servers\\s*\\.\\s*${name}\\s*\\]|mcp_servers\\s*\\.\\s*${name}\\s*[.=])`, "m").test(text.replace(/^\uFEFF/, ""))) return "exists";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const table = ["[mcp_servers.fxpilot]", `command = ${JSON.stringify(command)}`, `args = [${args.map((arg) => JSON.stringify(arg)).join(", ")}]`, ""].join(eol);
  const gap = !text ? "" : text.endsWith("\n") ? eol : eol + eol;
  write(file, text + gap + table);
  return "written";
}

/** Registra num arquivo JSON. "manual" quando não dá para ler: o arquivo fica como está. */
function registerJson(file, agent, command, args) {
  const exists = fs.existsSync(file);
  const text = exists ? fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "") : "";
  const entry = (agent.entry ?? ((c, a) => ({ command: c, args: a })))(command, args);
  let data = {};
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  // O OpenCode 2 também aceita mcp.servers: se o arquivo já usa, a entrada vai lá.
  const nested = agent.key === "mcp" && isObject(data?.mcp?.servers);
  const keys = nested ? ["mcp", "servers"] : [agent.key];
  const manual = { status: "manual", snippet: JSON.stringify(keys.reduceRight((inner, key) => ({ [key]: inner }), { fxpilot: entry }), null, 2) };
  if (!isObject(data)) return manual;
  if (data[agent.key]?.fxpilot || (nested && data.mcp.servers.fxpilot)) return { status: "exists" };
  let servers = data;
  if (!exists && agent.schema) data.$schema = agent.schema;
  for (const key of keys) {
    servers[key] ??= {};
    servers = servers[key];
    if (!isObject(servers)) return manual;
  }
  servers.fxpilot = entry;
  const json = `${JSON.stringify(data, null, /^[ \t]+/m.exec(text)?.[0] ?? 2)}\n`;
  write(file, text.includes("\r\n") ? json.replace(/\n/g, "\r\n") : json);
  return { status: "written" };
}

function register(root, name, command, args) {
  const agent = AGENTS[name];
  let file = path.join(root, agent.file);
  if (agent.alt && !fs.existsSync(file) && fs.existsSync(path.join(root, agent.alt))) file = path.join(root, agent.alt);
  const result = agent.toml ? { status: registerToml(file, command, args) } : registerJson(file, agent, command, args);
  return { file: slash(file), ...result };
}

/** `fxpilot check`: o que impede o Emulator (Node velho demais, por exemplo). Um exe antigo não responde JSON. */
function check(exe, config) {
  const run = spawnSync(exe, ["--config", config, "check"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (run.error) return [`could not run ${exe} check: ${run.error.message}`];
  try {
    return JSON.parse(run.stdout).problems ?? [];
  } catch {
    return [];
  }
}

/** Faz a instalação e devolve o código de saída. */
async function main(argv, { root = process.cwd(), env = process.env, platform = process.platform, log = console.log, error = console.error, ensureExe = () => install(), checkExe = check } = {}) {
  const options = parse(argv);
  if (options.help) {
    log(USAGE);
    return 0;
  }
  if (options.bad || !options.agents.length) {
    error(options.bad ? `fxpilot: ${options.bad}\n\n${USAGE}` : USAGE);
    return 1;
  }
  if (platform !== "win32" && !env.FXPILOT_EXE) {
    error("fxpilot: runs only on Windows.");
    return 1;
  }
  root = path.resolve(root);
  if (!options.force && hasFxmind(root)) {
    log("fxmind (pack fivem) already serves the fxpilot tools in this project; nothing to install. Use --force to install anyway.");
    return 0;
  }
  const args = { ...options.args };
  if (args.server_dir) {
    args.server_dir = path.resolve(root, args.server_dir);
    if (!fs.existsSync(args.server_dir) || !fs.statSync(args.server_dir).isDirectory()) {
      error(`fxpilot: server folder not found: ${args.server_dir}`);
      return 1;
    }
  }

  const report = writeConfig(root, args, env);
  if (report.fill.length) {
    error(`fxpilot: fill in ${report.fill.join(", ")} in ${report.config} and run this again.`);
    return 1;
  }
  let exe = findExe(report.config, env);
  if (!exe) {
    log("Downloading fxpilot...");
    exe = await ensureExe();
  }
  exe = slash(path.resolve(exe));

  const results = options.agents.map((name) => ({ name, ...register(root, name, exe, ["--config", report.config, "mcp"]) }));
  const problems = checkExe(exe, report.config);

  log(`\nConfig:     ${report.config}${report.written ? " (new)" : " (existing, kept)"}`);
  log(`Executable: ${exe}`);
  log(`Server:     ${report.basic ? "the basic server built into fxpilot (no server folder)" : "your server folder"}`);
  if (!report.written && (args.server_dir || args.cfg)) log("            --server and --cfg were ignored: edit the existing config instead.");
  for (const result of results) {
    if (result.status === "written") log(`Written:    ${result.file}`);
    else if (result.status === "exists") log(`Kept:       fxpilot is already registered in ${result.file}`);
    else error(`\nfxpilot: ${result.file} could not be read as JSON and was not changed. Add this to it by hand:\n${result.snippet}`);
  }
  if (problems.length) log(`\nfxpilot check found problems to fix:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  log("\nThese files hold paths of this PC, so do not commit them.");
  const left = Object.keys(AGENTS).filter((name) => argv.includes(`--${name}`) && AGENTS[name].left);
  for (const name of left) log(AGENTS[name].left);
  if (results.some((result) => result.status === "manual")) return 1;
  log("Restart your agent and ask it to run your resources with fxpilot.");
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(`fxpilot: ${err.message}`);
      process.exitCode = 1;
    },
  );
}
module.exports = { AGENTS, parse, hasFxmind, register, check, main };
