// Acesso à API local do daemon. Dentro do Tauri, endereço e token vêm do backend;
// no navegador (vite dev), de VITE_FXPILOT_URL e VITE_FXPILOT_TOKEN em .env.local.
import { invoke } from "@tauri-apps/api/core";

import type { InputEvent } from "../../sim/src/input.ts";
import type { drawWorld } from "../../sim/src/page/plan.js";

export type World = Parameters<typeof drawWorld>[1];
export type { InputEvent };

export const inTauri = "__TAURI_INTERNALS__" in window;
// A janela "draw" é a folha que fica por cima do game encaixado enquanto o usuário desenha.
export const isDrawWindow = inTauri && (window as any).__TAURI_INTERNALS__.metadata?.currentWindow?.label === "draw";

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
/** `client2` (segunda instância do FiveM) falta em daemon antigo. */
export type Status = { db: ProcState; server: ProcState; client: ClientState; client2?: ClientState; sim?: ProcState & { players?: Player[] }; mode?: Mode };
/** Headless: o simulador. Game: o banco, o servidor e o FiveM de verdade. */
export type Mode = "headless" | "game";
export type Proc = Exclude<keyof Status, "mode">;
export type Player = 1 | 2;
export type Target = Proc | "all";
export type Action = "start" | "stop" | "restart";
export type Source = "server" | "client" | "nui" | "client2" | "nui2";
/** De onde vem o log e para onde vai o comando: o servidor e o FiveM de verdade, ou o simulador. */
export type Env = "game" | "sim";
export type LogPage = { lines: string[]; cursor: number };

export const getStatus = () => call<Status>("/status");
export const control = (target: Target, action: Action) => call<{ done: string[]; status: Partial<Status> }>(`/control/${target}/${action}`, "POST");
export const getLogs = (env: Env, source: Source, since?: number) =>
  call<LogPage>(`/logs/${source}?env=${env}&raw=1&limit=${since === undefined ? 400 : 2000}${since === undefined ? "" : `&since=${since}`}`);

/** O mundo simulado em volta do jogador, no formato de drawWorld; null = ele ainda não entrou. */
export const getSimWorld = (player: Player, scale: number, known?: number[]) =>
  call<World | null>(`/sim/world?player=${player}&scale=${scale.toFixed(2)}${known ? `&known=${known.join(",")}` : ""}`);

/** O quadro das NUIs do jogador simulado depois do `since`; o daemon espera até haver um. null = nada mudou. */
export async function getSimScreen(player: Player, since: number, signal: AbortSignal): Promise<{ id: number; png: Blob } | null> {
  const { url, token } = await daemon();
  const res = await fetch(`${url}/sim/screen?player=${player}&since=${since}`, { headers: { "x-fxpilot-token": token }, signal });
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`the daemon answered ${res.status}`);
  const bytes = await res.arrayBuffer();
  return { id: new DataView(bytes).getUint32(0, true), png: new Blob([new Uint8Array(bytes, 4)], { type: "image/png" }) };
}

/** Mouse e teclado para o jogador simulado. */
export const sendSimInput = (player: Player, events: InputEvent[]) => call<unknown>(`/sim/input?player=${player}`, "POST", events);

/** Um quadro do mapa desenhado de Los Santos; o daemon baixa na primeira vez e guarda. */
export async function getMapTile(zoom: number, x: number, y: number): Promise<ImageBitmap> {
  const { url, token } = await daemon();
  const res = await fetch(`${url}/map/${zoom}/${x}/${y}`, { headers: { "x-fxpilot-token": token } });
  if (!res.ok) throw new Error(`the daemon answered ${res.status}`);
  return createImageBitmap(await res.blob());
}

/** Põe o jogador no servidor simulado, subindo-o se preciso. */
export const joinSim = (player: Player) => call<{ ok: boolean }>(`/sim/connect?player=${player}`, "POST");
export const leaveSim = (player: Player) => call<{ ok: boolean }>(`/sim/disconnect?player=${player}`, "POST");

export const setMode = (mode: Mode) => call<{ mode: Mode }>(`/mode/${mode}`, "POST");

export const openDbEditor = () => call<{ done: string[] }>("/db-editor", "POST");

/** Comando no console do servidor (`env`: de verdade ou simulado) ou, nas abas de client, no F8 do jogador. */
export const sendCommand = (command: string, env: Env, source: Source) =>
  call<{ output?: string }>(source === "server" ? `/command?env=${env}` : `/client-command?env=${env}&player=${source === "client2" ? 2 : 1}`, "POST", { command });

export type Rect = { x: number; y: number; width: number; height: number };
export const dockGame = (player: Player, rect: Rect) => invoke<void>("dock_game", { player, rect });
/** Mostra o game no palco durante o carregamento. `rect` relativo à área interna da janela; false = a janela do game ainda não existe. */
export const previewGame = (player: Player, rect: Rect) => invoke<boolean>("preview_game", { player, rect });
export const undockGame = (player: Player) => invoke<void>("undock_game", { player });
export const controlGame = (player: Player) => invoke<void>("control_game", { player });

/** `sentTo`: conversa do Claude que recebeu o desenho na hora; null = nenhuma aberta. */
export type DrawingEnded = { sent: boolean; copied: boolean; sentTo: string | null };
export const startDrawing = (player: Player) => invoke<void>("start_drawing", { player });
/** Imagem congelada do game: largura e altura (u32 LE) e os pixels em RGBA. */
export const drawingFrame = () => invoke<ArrayBuffer>("drawing_frame");
export const showDrawing = () => invoke<void>("show_drawing");
export const endDrawing = (ended: DrawingEnded) => invoke<void>("end_drawing", ended);
/** Entrega ao agente a imagem desenhada (JPEG em base64) e o recado. */
export const sendDrawing = (player: Player, image: string, note: string) => call<{ ok: boolean; path: string; sent_to?: string | null }>(`/drawing?player=${player}`, "POST", { image, note });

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
