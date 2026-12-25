// Acesso à API local do daemon. Dentro do Tauri, endereço e token vêm do backend;
// no navegador (vite dev), de VITE_FXPILOT_URL e VITE_FXPILOT_TOKEN em .env.local.
import { invoke } from "@tauri-apps/api/core";

export const inTauri = "__TAURI_INTERNALS__" in window;
// A janela "draw" é a folha que fica por cima do game encaixado enquanto o usuário desenha.
const windowLabel: string | undefined = inTauri ? (window as any).__TAURI_INTERNALS__.metadata?.currentWindow?.label : undefined;
export const isDrawWindow = windowLabel === "draw";
/** As janelas "actions-1" a "actions-4" são o ícone por cima do game de cada jogador. */
export const actionsPlayer = windowLabel?.startsWith("actions-") ? (Number(windowLabel.slice(8)) as Player) : null;

type Info = { url: string; token: string };
let info: Promise<Info> | undefined;

function daemon(): Promise<Info> {
  info ??= inTauri
    ? invoke<Info>("daemon_info")
    : Promise.resolve({ url: import.meta.env.VITE_FXPILOT_URL ?? "http://127.0.0.1:30125", token: import.meta.env.VITE_FXPILOT_TOKEN ?? "" });
  // Se falhar (daemon ainda subindo), a próxima chamada tenta de novo.
  info.catch(() => (info = undefined));
  return info;
}

/** Segura uma conexão com o daemon enquanto a janela existir. Quando ela cai, o emulador para, e o daemon sai depois se ninguém mais o usar (src/idle.rs). */
export async function keepAlive(): Promise<never> {
  for (;;) {
    try {
      const { url, token } = await daemon();
      const reader = (await fetch(`${url}/window`, { headers: { "x-fxpilot-token": token } })).body!.getReader();
      while (!(await reader.read()).done);
    } catch {
      // Daemon fora do ar: o aviso vem do status.
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

let restarting = false;
/** Esquece o endereço do daemon: a próxima chamada passa pelo backend, que sobe o daemon se ele caiu. Não vale durante a atualização, que o derruba de propósito. */
export const reviveDaemon = () => {
  if (!restarting) info = undefined;
};

/** O daemon não atende (diferente de atender com erro). */
export class DaemonDown extends Error {}

async function call<T>(path: string, method = "GET", payload?: unknown): Promise<T> {
  const { url, token } = await daemon();
  const res = await fetch(url + path, {
    method,
    headers: { "x-fxpilot-token": token, ...(payload ? { "content-type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  }).catch((e) => {
    throw new DaemonDown(String(e?.message ?? e));
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `the daemon answered ${res.status}`);
  return body as T;
}

export type ProcState = { running: boolean; owned: boolean };
export type ClientState = ProcState & { loaded?: boolean };
/** `players`: quem está dentro do emulador. `max_players` falta em daemon de quando eram só dois. */
export type SimState = ProcState & { players?: Player[]; max_players?: number };
/** `client2` (segunda instância do FiveM) falta em daemon antigo. */
export type Status = { db: ProcState; server: ProcState; client: ClientState; client2?: ClientState; sim?: SimState; mode?: Mode };
/** Emulator: o emulador. Game: o banco, o servidor e o FiveM de verdade. */
export type Mode = "emulator" | "game";
export type Proc = Exclude<keyof Status, "mode">;
/** No Game são dois; no emulador, até quatro. */
export type Player = 1 | 2 | 3 | 4;
export type Target = Proc | "all";
export type Action = "start" | "stop" | "restart";
/** O log do servidor, ou o do client e o das NUIs de um jogador; os do jogador 1 não levam número. */
export type Source = "server" | "client" | "nui" | `${"client" | "nui"}${2 | 3 | 4}`;
export const sourcePlayer = (source: Source) => (Number(source.match(/\d$/)?.[0]) || 1) as Player;
/** De onde vem o log e para onde vai o comando: o servidor e o FiveM de verdade, ou o simulador. */
export type Env = "game" | "sim";
export type LogPage = { lines: string[]; cursor: number };

export const getStatus = () => call<Status>("/status");
export const control = (target: Target, action: Action) => call<{ done: string[]; status: Partial<Status> }>(`/control/${target}/${action}`, "POST");
export const getLogs = (env: Env, source: Source, since?: number) =>
  call<LogPage>(`/logs/${source}?env=${env}&raw=1&limit=${since === undefined ? 400 : 2000}${since === undefined ? "" : `&since=${since}`}`);

/** O que se vê na tela do jogador simulado: as interfaces dos scripts, e a vista presa a ele. */
export type SimView = { interfaces: boolean; follow: boolean };
/**
 * A tela de um jogador simulado: onde ele está, a janela dela (null = roda num navegador sem janela) e se o teclado
 * está com ele. `map` diz se algum mapa traz a colisão dali, e `loading`, se a loading screen do servidor ainda está aberta.
 */
export type SimScreen = { x: number; y: number; z: number; heading: number; map: boolean; window: number | null; playing: boolean; loading?: boolean; view: SimView };

/** null = o jogador ainda não entrou. Enquanto alguém pergunta, a tela desenha o mundo ao vivo. */
export const getSimScreen = (player: Player) => call<SimScreen | null>(`/sim/screen?player=${player}`);
/** Os limites de quadros por segundo da tela em que se joga. */
export const FPS = [30, 60] as const;
export type Fps = (typeof FPS)[number];
/** `city` mostra o mapa inteiro; `ratio` é a escala do monitor, para o tamanho dos textos; `console` abre o do F8; `fps` é o limite da tela; `textures`, se os mapas das resources vêm com elas; `muted` cala a tela. */
export const setSimView = (player: Player, view: Partial<SimView> & { city?: true; ratio?: number; console?: true; fps?: Fps; textures?: boolean; muted?: boolean }) => call<unknown>(`/sim/view?player=${player}`, "POST", view);

/** O que o fxpilot inteiro gasta: ele, o emulador e os navegadores das janelas. `cpu` é da máquina toda, em %. */
export type Usage = { cpu: number | null; memory_mb: number };
export const getUsage = () => invoke<Usage>("usage");
/** Mostra o medidor na tela do jogador, com o FPS que ela mesma mede. Some sozinho se ninguém o renova. */
export const setMeter = (player: Player, usage: Partial<Usage>) => call<unknown>(`/sim/view?player=${player}`, "POST", { meter: usage });

/** Põe o jogador no servidor simulado, subindo-o se preciso. */
export const joinSim = (player: Player) => call<{ ok: boolean }>(`/sim/connect?player=${player}`, "POST");
export const leaveSim = (player: Player) => call<{ ok: boolean }>(`/sim/disconnect?player=${player}`, "POST");

type Side = "client" | "server";
/** Um problema de desempenho no emulador. `measured`: contado, igual no jogo; `suspect`: tirado do tempo do emulador. */
export type PerfProblem = {
  kind: "loop" | "native" | "nui" | "event" | "statebag" | "query" | "disk" | "hitch" | "heavy" | "memory" | "players";
  severity: "high" | "medium" | "low";
  certainty: "measured" | "suspect";
  resource: string;
  side: Side;
  players?: Player[];
  /** `resource/arquivo.lua`, a linha (falta em arquivo ofuscado), o texto dela e o caminho no disco. */
  file?: string;
  line?: number;
  code?: string;
  path?: string;
  data: Record<string, number | string>;
};
export type PerfResource = { resource: string; side: Side; ms: number; share: number; inclusive_ms: number; ms_by_player?: Record<string, number>; peak_ms: number; memory_mb: number; threads: number; natives_per_tick: number; events_per_s: number; queries_per_s: number };
/** Tudo o que roda no servidor, ou no client de um player. */
export type PerfTotal = { side: Side; player?: Player; resources: number; ms: number; memory_mb: number };
export type Perf = { seconds: number; warming: number; totals: PerfTotal[]; problems: PerfProblem[]; resources: PerfResource[] };

export const getPerf = () => call<Perf>("/sim/perf");
/** Zera as medidas, para comparar antes e depois de uma mudança. */
export const resetPerf = () => call<Perf>("/sim/perf/reset", "POST");

/** Uma resource do servidor. `folder`: as pastas entre colchetes, como [core]/[ui]; `off`: parada aqui, segue assim quando o Emulator volta. */
export type Resource = { name: string; state: string; folder: string; version?: string; author?: string; description?: string; off?: boolean };
export type ResourceAction = Action;
type Managed = { also: string[]; failed: string[]; output: string };
// O Lua do servidor de verdade manda uma lista vazia como objeto.
export const getResources = (env: Env) => call<Resource[]>(`/resources?env=${env}`).then((list) => (Array.isArray(list) ? list : []));
/** `also`: as que pararam junto por dependerem de uma delas; `failed`: as que não chegaram ao estado pedido, com o motivo em `output`. */
export const manageResources = (env: Env, action: ResourceAction, names: string[]) => call<Managed>(`/resources/${action}?env=${env}`, "POST", { names });
export const refreshResources = (env: Env) => call<Managed>(`/resources/refresh?env=${env}`, "POST", {});

export const setMode = (mode: Mode) => call<{ mode: Mode }>(`/mode/${mode}`, "POST");

export const openDbEditor = () => call<{ done: string[] }>("/db-editor", "POST");

/** Comando no console do servidor (`env`: de verdade ou simulado) ou, nas abas de client, no F8 do jogador. */
export const sendCommand = (command: string, env: Env, source: Source) =>
  call<{ output?: string }>(source === "server" ? `/command?env=${env}` : `/client-command?env=${env}&player=${sourcePlayer(source)}`, "POST", { command });

export type Rect = { x: number; y: number; width: number; height: number };
export const dockGame = (player: Player, rect: Rect) => invoke<void>("dock_game", { player, rect });
/** Mostra o game no palco durante o carregamento. `rect` relativo à área interna da janela; false = a janela do game ainda não existe. */
export const previewGame = (player: Player, rect: Rect) => invoke<boolean>("preview_game", { player, rect });
export const undockGame = (player: Player) => invoke<void>("undock_game", { player });
/** Encaixa a janela da tela simulada na área do palco; `focus` dá o teclado a ela. */
export const dockScreen = (player: Player, screen: number, rect: Rect, focus: boolean) => invoke<void>("dock_screen", { player, screen, rect, focus });
export const undockScreen = (player: Player, screen: number) => invoke<void>("undock_screen", { player, screen });
/** Põe o ícone Control por cima do game encaixado. */
export const openActions = (player: Player) => invoke<void>("open_actions", { player });
export const actionsReady = (player: Player) => invoke<void>("actions_ready", { player });
export const controlGame = (player: Player) => invoke<void>("control_game", { player });

/** `sentTo`: conversa do Claude que recebeu o desenho na hora; null = nenhuma aberta. */
export type DrawingEnded = { sent: boolean; copied: boolean; sentTo: string | null; problem: string | null };
/** O lugar da tela de um jogador na imagem do desenho, em pixels dela. */
export type DrawingView = { player: Player; x: number; y: number; width: number; height: number };
/** Congela todas as telas do palco numa imagem só, para desenhar por cima. */
/** A janela do desenho nasce no primeiro, já com a imagem congelada. */
export const startDrawing = async () => {
  await invoke<void>("start_drawing");
  await invoke<void>("open_draw");
};
/** A página do desenho já escuta "draw-open". */
export const drawReady = () => invoke<void>("draw_ready");
/** Imagem congelada do palco: largura e altura (u32 LE) e os pixels em RGBA. */
export const drawingFrame = () => invoke<ArrayBuffer>("drawing_frame");
export const showDrawing = () => invoke<void>("show_drawing");
export const endDrawing = (ended: DrawingEnded) => invoke<void>("end_drawing", ended);
/** Janelas abertas do app do Claude. */
export const chatWindows = () => (inTauri ? invoke<{ id: number; title: string }[]>("chat_windows") : Promise.resolve([]));
/** Conversas do Claude Code nesta máquina que podem receber (plugin do fxpilot), e o servidor deste daemon. `outdated`: as que têm um plugin antigo demais para um pedido de ajuda. */
export const getConversations = () => call<{ server_dir: string; conversations: { session: string; title: string }[]; outdated?: string[] }>("/agents");
/** Pede ajuda à conversa `to`, com o jogador e onde ele está; null = só devolve o `prompt`, para colar. `busy`: ela o recebe assim que voltar a escutar. */
export const askClaude = (ask: { env: Env; player: Player; text: string; to: string | null }) =>
  call<{ prompt?: string; sent_to?: string; busy?: boolean }>("/ask", "POST", ask);
/** Cola as partes do texto, antes delas a imagem copiada se `image`, na janela escolhida do app do Claude e envia. Devolve o título dela. */
export const pasteInChat = (id: number, title: string, parts: string[], image: boolean) => invoke<string>("paste_in_chat", { id, title, parts, image });
/** Marca o desenho ou o trecho de log como entregue, para nenhum agente recebê-lo no resultado de uma tool, ou de volta como pendente. */
export const drawingDelivered = (id: string, delivered: boolean) => call<{ ok: boolean }>("/agent/result", "POST", { id, delivered });
/** Guarda a imagem desenhada (JPEG em base64) e o recado, e os entrega à conversa `to`; null = só guarda. */
export const sendDrawing = (player: Player, image: string, note: string, to: string | null) => call<{ ok: boolean; path: string; sent_to?: string | null }>(`/drawing?player=${player}`, "POST", { image, note, to });

/** Guarda um trecho do log e o recado, e os entrega à conversa `to`; null = só guarda. `block`: o trecho com a origem dele, pronto para um chat. */
export const sendLogExcerpt = (excerpt: { source: Source; env: Env; text: string; note: string; to: string | null }) =>
  call<{ id: string; block: string; sent_to?: string | null }>("/log-excerpt", "POST", excerpt);

export type UpdateState = "disabled" | "checking" | "up_to_date" | "available" | "downloading" | "ready" | "error";
export type UpdateInfo = { current: string; latest: string | null; state: UpdateState; error: string | null; reason: string | null };

export const getUpdate = () => call<UpdateInfo>("/update");
export const checkUpdate = () => call<UpdateInfo>("/update/check", "POST");
export const downloadUpdate = () => call<UpdateInfo>("/update/download", "POST");
// Fecha o daemon atual e abre a janela de novo: os dois sobem com os executáveis novos.
export const restartApp = async () => {
  restarting = true;
  try {
    await call("/shutdown", "POST").catch(() => {});
    await invoke<void>("restart_app");
  } catch (e) {
    restarting = false;
    throw e;
  }
};
