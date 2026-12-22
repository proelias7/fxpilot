// Teste de ponta a ponta do fxpilot pelo MCP (stdio).
// Requer o ambiente no ar: servidor rodando e o personagem dentro do jogo.
//   node tests/e2e.mjs            roda tudo que não derruba nada
//   node tests/e2e.mjs --reconnect  também derruba o client pelo servidor e testa a volta (game_connect + login)
//                                 exige FXPILOT_E2E_CHARACTER com o nome do personagem a escolher no login
//   node tests/e2e.mjs --player2    também abre o player 2 (FiveM -cl2) e o deixa aberto; escolha nele
//                                 outro personagem se o servidor derrubar o repetido
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn(join(root, 'target/release/fxpilot.exe'), ['--config', join(root, 'fxpilot.toml'), 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = ''; let seq = 0; const waiting = new Map();
child.stdout.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) { const m = JSON.parse(line); waiting.get(m.id)?.(m); waiting.delete(m.id); } }
});
const rpc = (method, params) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

/** Chama uma tool. Devolve { error, value, image, ms }. */
async function call(name, args = {}) {
  const t = performance.now();
  const r = await rpc('tools/call', { name, arguments: args });
  const c = r.result?.content?.[0];
  let value = c?.type === 'text' ? c.text : undefined;
  try { value = JSON.parse(value); } catch {}
  return { error: Boolean(r.error || r.result?.isError), value, image: c?.type === 'image' ? c : undefined, ms: Math.round(performance.now() - t) };
}

let passed = 0; const failures = [];
async function test(name, fn) {
  const t = performance.now();
  try { await fn(); passed++; console.log(`ok     ${name} (${Math.round(performance.now() - t)} ms)`); }
  catch (e) { failures.push(name); console.log(`FALHOU ${name}\n       ${String(e.message).slice(0, 400)}`); }
}
function check(cond, message) { if (!cond) throw new Error(message); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isJpeg = (img) => img?.mimeType === 'image/jpeg' && Buffer.from(img.data, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8]));

await test('lista as 21 tools', async () => {
  const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
  check(names.length === 21, `esperava 21, vieram ${names.length}: ${names}`);
});

await test('env_status: banco, servidor e client rodando', async () => {
  const r = await call('env_status');
  check(!r.error && ['db', 'server', 'client'].every((k) => r.value[k].running), JSON.stringify(r.value));
});

await test('server_command devolve a saída sem códigos de cor', async () => {
  const r = await call('server_command', { command: 'ensure resource_que_nao_existe_e2e' });
  check(r.value.output === "Couldn't find resource resource_que_nao_existe_e2e.", JSON.stringify(r.value));
});

await test('game_state traz coordenadas, vida e foco de NUI', async () => {
  const r = await call('game_state');
  const s = r.value;
  check(!r.error && typeof s.coords.x === 'number' && typeof s.health === 'number' && typeof s.nuiFocused === 'boolean', JSON.stringify(s));
});

await test('game_state responde em menos de 100 ms', async () => {
  const r = await call('game_state');
  check(r.ms < 100, `${r.ms} ms`);
});

await test('game_lua no client: expressão, vetor, vários retornos e Wait', async () => {
  check((await call('game_lua', { code: '1 + 1' })).value.result === 2, 'expressão');
  const v = (await call('game_lua', { code: 'GetEntityCoords(PlayerPedId())' })).value.result;
  check(typeof v.x === 'number' && typeof v.z === 'number', `vetor: ${JSON.stringify(v)}`);
  const multi = (await call('game_lua', { code: 'return 1, "dois", vector3(1.0, 2.0, 3.0)' })).value.result;
  check(multi.length === 3 && multi[1] === 'dois' && multi[2].z === 3, `vários: ${JSON.stringify(multi)}`);
  const waited = (await call('game_lua', { code: 'local t = GetGameTimer() Wait(150) return GetGameTimer() - t' })).value.result;
  check(waited >= 140, `Wait: ${waited}`);
});

await test('game_lua devolve o erro do Lua em vez de travar', async () => {
  const r = await call('game_lua', { code: 'funcaoQueNaoExiste()' });
  check(r.value.ok === false && /nil value/.test(r.value.error), JSON.stringify(r.value));
  const syntax = await call('game_lua', { code: 'isso nao compila(' });
  check(syntax.value.ok === false, JSON.stringify(syntax.value));
});

await test('game_lua no servidor', async () => {
  const r = await call('game_lua', { side: 'server', code: '{ players = #GetPlayers(), bridge = GetResourceState("agent_bridge") }' });
  check(r.value.result.players >= 1 && r.value.result.bridge === 'started', JSON.stringify(r.value));
});

await test('game_run para no primeiro passo que falha e devolve estado e erros', async () => {
  const r = await call('game_run', { steps: [{ do: 'lua', code: 'true' }, { do: 'wait_until', code: 'false', timeout_ms: 200 }, { do: 'lua', code: 'error("nao devia rodar")' }] });
  const v = r.value;
  check(v.ok === false && v.stoppedAt === 1 && v.steps.length === 2 && v.state.coords && typeof v.newErrors === 'object', JSON.stringify(v).slice(0, 300));
});

await test('controles movem o ped e go_to o traz de volta ao ponto de partida', async () => {
  const start = (await call('game_state')).value.coords;
  // O ped pode estar encostado numa parede: tenta os quatro sentidos até um deles afastar.
  let away = 0;
  for (const [id, value] of [[31, -1], [30, 1], [30, -1], [31, 1]]) {
    const r = await call('game_run', { steps: [{ do: 'controls', controls: [{ id, value }], ms: 2500 }] });
    const c = r.value.state.coords;
    away = Math.hypot(c.x - start.x, c.y - start.y);
    if (away > 1.5) break;
  }
  check(away > 1.5, `nenhum sentido afastou o ped (${away.toFixed(2)} m)`);
  // Volta para onde o ped já esteve: alvo garantidamente alcançável.
  const back = await call('game_run', { steps: [{ do: 'go_to', x: start.x, y: start.y, z: start.z, timeout_ms: 20000 }] });
  check(back.value.ok && back.value.steps[0].result.distance <= 2, JSON.stringify(back.value.steps[0]));
});

await test('nui_list e nui_snapshot leem a interface visível', async () => {
  const list = (await call('nui_list')).value;
  check(list.loaded > 10 && list.visible.some((v) => v.resource === 'hud'), JSON.stringify(list).slice(0, 200));
  const snap = (await call('nui_snapshot', { resource: 'hud' })).value;
  check(typeof snap.text === 'string' && Array.isArray(snap.elements) && snap.size.w > 0, JSON.stringify(snap).slice(0, 200));
});

await test('nui_eval avalia JS e reporta exceção', async () => {
  check((await call('nui_eval', { resource: 'hud', code: 'document.title.length >= 0' })).value === true, 'expressão');
  const bad = await call('nui_eval', { resource: 'hud', code: 'naoExiste.campo' });
  check(bad.error && /naoExiste/.test(String(bad.value)), JSON.stringify(bad.value));
  check((await call('nui_eval', { resource: 'resource_sem_nui', code: '1' })).error, 'resource sem NUI devia falhar');
});

await test('nui_click falha com mensagem clara quando o elemento não existe', async () => {
  const r = await call('nui_click', { resource: 'hud', text: 'texto que nao existe e2e', timeout_ms: 300 });
  check(r.error && /não encontrado/.test(String(r.value)), JSON.stringify(r.value));
});

await test('fluxo de NUI num lote: abrir painel, clicar, ler e fechar com Escape', async () => {
  const r = await call('game_run', { steps: [
    { do: 'command', command: 'painel' },
    { do: 'nui_wait', resource: 'painel', text: 'Selecione um painel' },
    { do: 'nui_click', resource: 'painel', text: 'BlindadoLavagem02' },
    // O painel reabre na última aba usada; "Lider" (o cargo) aparece em todas.
    { do: 'nui_wait', resource: 'painel', text: 'Lider' },
    { do: 'nui_key', key: 'Escape' },
    { do: 'wait_until', code: 'not IsNuiFocused()', timeout_ms: 3000 },
  ] });
  check(r.value.ok, JSON.stringify(r.value.steps.at(-1)));
  await sleep(600);
  check(!(await call('nui_list')).value.visible.some((v) => v.resource === 'painel'), 'o painel continuou visível');
});
// Se o fluxo falhou no meio, não deixa a interface aberta para os próximos testes.
if ((await call('game_state')).value.nuiFocused) await call('nui_key', { key: 'Escape' });

await test('nui_type escreve no campo clicado e dispara o evento de input', async () => {
  const field = `(() => { let i = document.getElementById('e2e-input'); if (!i) { i = document.createElement('input'); i.id = 'e2e-input'; i.style.cssText = 'position:fixed;left:8px;top:8px;width:160px;height:24px;z-index:99999'; document.body.append(i); i.addEventListener('input', () => (window.__e2eInputs = (window.__e2eInputs ?? 0) + 1)); } i.value = ''; window.__e2eInputs = 0; return true; })()`;
  await call('nui_eval', { resource: 'hud', code: field });
  try {
    const r = await call('game_run', { steps: [
      { do: 'nui_click', resource: 'hud', selector: '#e2e-input' },
      { do: 'nui_type', text: 'fxpilot ' },
      { do: 'nui_type', text: '123', resource: 'hud', selector: '#e2e-input' },
      { do: 'nui_eval', resource: 'hud', code: `document.getElementById('e2e-input').value + '|' + window.__e2eInputs` },
    ] });
    check(r.value.ok && r.value.steps.at(-1).result.value === 'fxpilot 123|2', JSON.stringify(r.value.steps.map((s) => [s.do, s.ok, s.result])).slice(0, 400));
  } finally {
    await call('nui_eval', { resource: 'hud', code: `document.getElementById('e2e-input')?.remove(), document.activeElement?.blur(), true` });
  }
});

await test('game_screenshot e nui_screenshot devolvem JPEG', async () => {
  check(isJpeg((await call('game_screenshot')).image), 'game_screenshot');
  check(isJpeg((await call('nui_screenshot')).image), 'nui_screenshot');
});

await test('logs do servidor: limpos, com cursor incremental e filtro', async () => {
  const first = (await call('logs', { source: 'server', limit: 5 })).value;
  check(first.lines.length > 0 && first.cursor > 0 && first.lines.every((l) => !l.includes('\u001b')), JSON.stringify(first).slice(0, 200));
  await call('server_command', { command: 'ensure marcador_e2e_logs' });
  await sleep(500);
  const next = (await call('logs', { source: 'server', since: first.cursor, contains: 'MARCADOR_E2E' })).value;
  check(next.lines.length >= 1 && next.lines.every((l) => /marcador_e2e/i.test(l)), JSON.stringify(next).slice(0, 300));
});

await test('logs do client e da NUI', async () => {
  const client = (await call('logs', { source: 'client', limit: 3 })).value;
  check(client.lines.length === 3 && client.cursor > 0, JSON.stringify(client).slice(0, 200));
  const before = (await call('logs', { source: 'nui', limit: 1 })).value.cursor;
  await call('nui_eval', { resource: 'hud', code: 'console.error("marcador-e2e-nui"), true' });
  await sleep(300);
  const nui = (await call('logs', { source: 'nui', since: before, contains: 'marcador-e2e-nui' })).value;
  check(nui.lines.length === 1 && nui.lines[0].startsWith('[hud] error'), JSON.stringify(nui));
});

await test('game_run devolve em newErrors o erro que o passo provocou', async () => {
  const r = await call('game_run', { steps: [{ do: 'nui_eval', resource: 'hud', code: 'console.error("erro-provocado-e2e"), true' }, { do: 'sleep', ms: 300 }] });
  check(JSON.stringify(r.value.newErrors.nui ?? []).includes('erro-provocado-e2e'), JSON.stringify(r.value.newErrors).slice(0, 300));
});

await test('db_query: leitura com números, escrita e erro de SQL', async () => {
  const sel = (await call('db_query', { sql: 'SELECT 7 AS n, "texto" AS t, NULL AS nulo' })).value;
  check(sel.rows[0].n === 7 && sel.rows[0].t === 'texto' && sel.rows[0].nulo === null, JSON.stringify(sel));
  await call('db_query', { sql: 'CREATE TABLE IF NOT EXISTS fxpilot_e2e (id INT PRIMARY KEY, nome VARCHAR(32))' });
  try {
    const ins = (await call('db_query', { sql: 'INSERT INTO fxpilot_e2e VALUES (1, "a"), (2, "b")' })).value;
    check(ins.affected === 2, JSON.stringify(ins));
    const rows = (await call('db_query', { sql: 'SELECT * FROM fxpilot_e2e ORDER BY id' })).value;
    check(rows.total === 2 && rows.rows[1].nome === 'b', JSON.stringify(rows));
  } finally {
    await call('db_query', { sql: 'DROP TABLE IF EXISTS fxpilot_e2e' });
  }
  const bad = await call('db_query', { sql: 'SELECT * FROM tabela_inexistente_e2e' });
  check(bad.error && /doesn't exist/.test(String(bad.value)), JSON.stringify(bad.value));
});

await test('db_snapshot grava o arquivo e db_snapshots o lista; nome inválido é recusado', async () => {
  const snap = (await call('db_snapshot', { name: 'e2e' })).value;
  check(snap.ok && snap.bytes > 100000, JSON.stringify(snap));
  check((await call('db_snapshots')).value.snapshots.includes('e2e'), 'não listou');
  check((await call('db_snapshot', { name: '../fora' })).error, 'nome com ../ devia falhar');
  check((await call('db_restore', { name: 'snapshot_que_nao_existe' })).error, 'restore de snapshot inexistente devia falhar');
});

await test('env_control recusa alvo e ação desconhecidos', async () => {
  check((await call('env_control', { target: 'nada', action: 'start' })).error, 'alvo');
  check((await call('env_control', { target: 'server', action: 'explodir' })).error, 'ação');
});

await test('env_control start com tudo no ar não reinicia nada', async () => {
  const r = await call('env_control', { target: 'all', action: 'start' });
  check(!r.error && r.value.done.every((d) => /já estava/.test(d)), JSON.stringify(r.value.done));
});

if (process.argv.includes('--reconnect')) {
  await test('client derrubado pelo servidor volta com game_connect e login', async () => {
    await call('game_lua', { side: 'server', code: 'DropPlayer(GetPlayers()[1], "teste e2e do fxpilot")' });
    await sleep(6000);
    const down = await call('game_state');
    check(down.error && /game_connect/.test(String(down.value)), `devia orientar game_connect: ${JSON.stringify(down.value)}`);
    const conn = await call('game_connect');
    check(!conn.error && conn.value.ok, JSON.stringify(conn.value));
    const login = await call('game_run', { steps: [
      { do: 'nui_wait', resource: 'nation_creator', text: 'selecionar personagem', timeout_ms: 90000 },
      { do: 'nui_click', resource: 'nation_creator', text: process.env.FXPILOT_E2E_CHARACTER },
      { do: 'nui_click', resource: 'nation_creator', text: 'jogar', timeout_ms: 5000 },
      { do: 'sleep', ms: 7000 },
    ] });
    check(login.value.ok, JSON.stringify(login.value.steps.at(-1)));
    // O seletor de spawn só aparece em alguns estados do personagem.
    await call('nui_click', { resource: 'spawn', text: 'última localização', timeout_ms: 4000 });
    await sleep(2500);
    const state = (await call('game_state')).value;
    check(state.nuiFocused === false && Math.abs(state.coords.x) > 1, JSON.stringify(state));
  });
}

if (process.argv.includes('--player2')) {
  await test('player 2 entra no servidor com outro serverId', async () => {
    const conn = await call('game_connect', { player: 2 });
    check(!conn.error && conn.value.ok, JSON.stringify(conn.value));
    const [one, two] = [(await call('game_state')).value, (await call('game_state', { player: 2 })).value];
    check(typeof two.serverId === 'number' && one.serverId !== two.serverId, JSON.stringify([one, two]));
    check((await call('env_status')).value.client2.running, 'client2 devia estar rodando');
  });

  await test('game_run intercala os dois players no mesmo lote', async () => {
    const id = 'GetPlayerServerId(PlayerId())';
    const r = await call('game_run', { steps: [{ do: 'lua', code: id }, { do: 'lua', code: id, player: 2 }] });
    const [one, two] = r.value.steps;
    check(r.value.ok && two.player === 2 && one.result.result !== two.result.result && r.value.state2.serverId === two.result.result, JSON.stringify(r.value).slice(0, 400));
  });
}

console.log(`\n${passed} passaram, ${failures.length} falharam${failures.length ? ': ' + failures.join('; ') : ''}`);
child.kill();
process.exit(failures.length ? 1 : 0);
