"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");
const { after, test } = require("node:test");

const { findConfig, findExe, install, placeholders, servedBy, writeConfig } = require("./mcp.js");

function folder(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fxpilot-plugin-"));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}

const SERVER = { "server.cfg": 'endpoint_add_tcp "0.0.0.0:30150"\nset rcon_password "x"\nexec db.cfg\n', "db.cfg": 'set mysql_connection_string "server=127.0.0.1"\n', "artifacts/FXServer.exe": "", "resources/a/fxmanifest.lua": "" };

test("sai da frente quando outro MCP já serve as tools", () => {
  const packs = { ".fxmind/packs.json": { packs: [{ id: "fivem" }] } };
  const fxmind = { mcpServers: { fxmind: {} } };
  const home = folder();
  assert.equal(servedBy(folder(packs), {}, home), null);
  assert.equal(servedBy(folder({ ...packs, ".mcp.json": fxmind }), {}, home), "fxmind");
  assert.equal(servedBy(folder({ ...packs, ".mcp.json": fxmind }), { FXPILOT_PLUGIN_MCP: "1" }, home), null);
  // fxmind sem o pack fivem não tem estas tools.
  assert.equal(servedBy(folder({ ".fxmind/packs.json": { packs: ["web"] }, ".mcp.json": fxmind }), {}, home), null);
  assert.equal(servedBy(folder({ ".mcp.json": { mcpServers: { fxpilot: {} } } }), {}, home), "fxpilot");
  const withPlugin = folder({ ".claude/settings.json": { enabledPlugins: { "fxmind@fxmind": true } } });
  assert.equal(servedBy(folder(packs), {}, withPlugin), "fxmind");
  assert.equal(servedBy(folder({ ...packs, ".claude/settings.json": { enabledPlugins: { "fxmind@fxmind": false } } }), {}, withPlugin), null);
});

test("acha o toml do projeto e o executável", () => {
  const root = folder({ ".fxmind/fxpilot/fxpilot.toml": "", "resources/a/x.lua": "" });
  assert.equal(findConfig(path.join(root, "resources", "a"), {}), path.join(root, ".fxmind/fxpilot/fxpilot.toml"));
  assert.equal(findConfig(folder(), {}), null);
  const home = folder({ ".fxmind/tools/fxpilot/0.1.9/fxpilot.exe": "", ".fxmind/tools/fxpilot/0.1.10/fxpilot.exe": "" });
  assert.equal(findExe(null, {}, home), path.join(home, ".fxmind/tools/fxpilot/0.1.10/fxpilot.exe"));
  assert.equal(findExe(null, {}, folder()), null);
});

test("escreve o toml com o que achou e avisa o que falta", () => {
  const root = folder(SERVER);
  const report = writeConfig(root, {}, {});
  const text = fs.readFileSync(path.join(root, ".fxpilot/fxpilot.toml"), "utf8");
  assert.match(text, /endpoint = "127\.0\.0\.1:30150"/);
  assert.match(text, /exe = "artifacts\/FXServer\.exe"/);
  assert.deepEqual(report.fill, ["<FIVEM_EXE>"]);
  assert.deepEqual(report.cfgMissing, ['set server_mode "development"']);
  assert.equal(fs.readFileSync(path.join(root, ".fxpilot/.gitignore"), "utf8"), "*\n");
  fs.writeFileSync(path.join(root, ".fxpilot/fxpilot.toml"), "# ex.: <COMENTARIO>\n");
  assert.deepEqual(writeConfig(root, {}, {}).fill, []);
  assert.deepEqual(placeholders('a = "<X_Y>" # c'), ["<X_Y>"]);
});

test("instala o release só com os hashes certos", async () => {
  const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
  const files = { "fxpilot.exe": Buffer.from("core".repeat(50)), "fxpilot-ui.exe": Buffer.from("ui".repeat(50)) };
  const zip = makeZip(files);
  const manifest = { tag: "v9.9.9", archive: "fxpilot-v9.9.9-windows-x64.zip", archiveSHA: sha(zip), files: Object.fromEntries(Object.entries(files).map(([n, d]) => [n, sha(d)])) };
  const fetcher = (m) => async (url) => (url.endsWith(".json") ? Buffer.from(JSON.stringify(m)) : zip);
  const home = folder();
  const exe = await install(home, fetcher(manifest));
  assert.deepEqual(fs.readFileSync(exe), files["fxpilot.exe"]);
  const other = folder();
  await assert.rejects(install(other, fetcher({ ...manifest, archiveSHA: "0" })), /SHA-256/);
  assert.equal(findExe(null, {}, other), null);
});

function makeZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const packed = zlib.deflateRawSync(data);
    const file = Buffer.from(`fxpilot/${name}`);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(file.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt16LE(file.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, file, packed);
    central.push(entry, file);
    offset += 30 + file.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

const children = [];
after(() => children.forEach((child) => child.kill()));

/** Sobe o mcp.js de verdade, com um fxpilot de mentira, e devolve quem pergunta e o que chegou. */
function run(root, env = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, "mcp.js")], { cwd: root, env: { PATH: process.env.PATH, HOME: folder(), CLAUDE_PROJECT_DIR: root, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  children.push(child);
  const seen = [];
  const waiting = [];
  let rest = "";
  child.stdout.on("data", (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    for (const line of lines) seen.push(JSON.parse(line));
    waiting.splice(0).forEach((wake) => wake());
  });
  let id = 0;
  const ask = async (method, params) => {
    id += 1;
    const mine = id;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: mine, method, params })}\n`);
    for (;;) {
      const answer = seen.find((message) => message.id === mine);
      if (answer) return answer;
      await new Promise((wake) => waiting.push(wake));
    }
  };
  return { ask, seen, stop: () => child.stdin.end(), done: new Promise((resolve) => child.on("exit", resolve)) };
}

const FAKE = `#!${process.execPath}
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "tools/list" ? { tools: [{ name: "env_status" }] } : {} }));
});
`;

const posix = { skip: process.platform === "win32" && "o fxpilot de mentira é um script" };

function fakeExe() {
  const exe = path.join(folder({ "fxpilot.exe": FAKE }), "fxpilot.exe");
  fs.chmodSync(exe, 0o755);
  return exe;
}

const names = (answer) => answer.result.tools.map((tool) => tool.name);

test("com o toml pronto, o fxpilot responde direto", posix, async () => {
  const mcp = run(folder({ "fxpilot.toml": "" }), { FXPILOT_EXE: fakeExe() });
  await mcp.ask("initialize", {});
  assert.deepEqual(names(await mcp.ask("tools/list")), ["env_status"]);
  mcp.stop();
  assert.equal(await mcp.done, 0);
});

test("sem toml, fxpilot_setup o escreve e liga as tools", posix, async () => {
  const root = folder(SERVER);
  const mcp = run(root, { FXPILOT_EXE: fakeExe() });
  await mcp.ask("initialize", { protocolVersion: "2025-06-18" });
  assert.deepEqual(names(await mcp.ask("tools/list")), ["fxpilot_setup"]);
  const first = JSON.parse((await mcp.ask("tools/call", { name: "fxpilot_setup" })).result.content[0].text);
  assert.equal(first.ready, false);
  const toml = path.join(root, ".fxpilot/fxpilot.toml");
  fs.writeFileSync(toml, fs.readFileSync(toml, "utf8").replace("<FIVEM_EXE>", "C:/FiveM.exe"));
  const second = JSON.parse((await mcp.ask("tools/call", { name: "fxpilot_setup" })).result.content[0].text);
  assert.equal(second.ready, true);
  assert.ok(mcp.seen.some((message) => message.method === "notifications/tools/list_changed"));
  assert.deepEqual(names(await mcp.ask("tools/list")), ["env_status"]);
  mcp.stop();
  assert.equal(await mcp.done, 0);
});

test("com o fxmind servindo, ou sem servidor FiveM, não mostra tools", posix, async () => {
  const both = { ...SERVER, ".fxmind/packs.json": { packs: ["fivem"] }, ".mcp.json": { mcpServers: { fxmind: {} } } };
  for (const files of [both, { "package.json": "{}" }]) {
    const mcp = run(folder(files), { FXPILOT_EXE: fakeExe() });
    await mcp.ask("initialize", {});
    assert.deepEqual(names(await mcp.ask("tools/list")), []);
    mcp.stop();
    assert.equal(await mcp.done, 0);
  }
});
