// Extrai os schemas das tools MCP de um fxpilot: sobe `<exe> --config <toml> mcp`, fala JSON-RPC
// delimitado por linha no stdio e grava `result.tools` em <saida.json>.
// Uso: node scripts/dump-tools.mjs <exe> <toml> <saida.json>
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const [exe, toml, out] = process.argv.slice(2);
if (!exe || !toml || !out) {
  console.error("uso: node scripts/dump-tools.mjs <exe> <toml> <saida.json>");
  process.exit(2);
}

const child = spawn(exe, ["--config", toml, "mcp"], { stdio: ["pipe", "pipe", "inherit"] });

let finished = false;
function finish(code, msg) {
  if (finished) return;
  finished = true;
  if (msg) console.error(msg);
  clearTimeout(timer);
  child.kill();
  process.exitCode = code;
  // Sem esperar o filho: o exit garante que nada pendurado segure o processo.
  setTimeout(() => process.exit(code), 50);
}

const timer = setTimeout(() => finish(1, "timeout de 30 s sem resposta de tools/list"), 30_000);

child.on("error", (e) => finish(1, `não iniciou ${exe}: ${e.message}`));
child.on("exit", (code) => finish(1, `o servidor MCP encerrou antes de responder (código ${code})`));

child.stdin.on("error", (e) => finish(1, `falha ao escrever no stdin: ${e.message}`));

const send = (msg) => child.stdin.write(JSON.stringify(msg) + "\n");

let buf = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue; // linha que não é JSON: ignora
    }
    if (msg.error) return finish(1, `erro JSON-RPC: ${JSON.stringify(msg.error)}`);
    if (msg.id === 1) {
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    } else if (msg.id === 2) {
      const tools = msg.result?.tools;
      if (!Array.isArray(tools)) return finish(1, "tools/list sem result.tools");
      try {
        writeFileSync(out, JSON.stringify(tools, null, 1) + "\n");
      } catch (e) {
        return finish(1, `não gravou ${out}: ${e.message}`);
      }
      return finish(0);
    }
  }
});

send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "fxpilot-release", version: "1" },
  },
});
