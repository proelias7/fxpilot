// Acesso à API local do daemon. Dentro do Tauri, endereço e token vêm do backend;
// no navegador (vite dev), de VITE_FXPILOT_URL e VITE_FXPILOT_TOKEN em .env.local.
import { invoke } from "@tauri-apps/api/core";

export const inTauri = "__TAURI_INTERNALS__" in window;
// A janela "control" é só o botão que fica por cima do game encaixado.
export const isControlWindow = inTauri && (window as any).__TAURI_INTERNALS__.metadata?.currentWindow?.label === "control";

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

async function call<T>(path: string, method = "GET", payload?: unknown): Promise<T> {
  const { url, token } = await daemon();
  const res = await fetch(url + path, {
    method,
    headers: { "x-fxpilot-token": token, ...(payload ? { "content-type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `the daemon answered ${res.status}`);
  return body as T;
}

export type ProcState = { running: boolean; owned: boolean };
export type Status = { db: ProcState; server: ProcState; client: ProcState & { loaded?: boolean } };
export type Target = keyof Status | "all";
export type Action = "start" | "stop" | "restart";
export type Source = "server" | "client" | "nui";
export type LogPage = { lines: string[]; cursor: number };

export const getStatus = () => call<Status>("/status");
export const control = (target: Target, action: Action) => call<{ done: string[]; status: Status }>(`/control/${target}/${action}`, "POST");
export const getLogs = (source: Source, since?: number) =>
  call<LogPage>(`/logs/${source}?raw=1&limit=${since === undefined ? 400 : 2000}${since === undefined ? "" : `&since=${since}`}`);

export const openDbEditor = () => call<{ done: string[] }>("/db-editor", "POST");

export const sendCommand = (command: string, client: boolean) => call<{ output?: string }>(client ? "/client-command" : "/command", "POST", { command });

export type Rect = { x: number; y: number; width: number; height: number };
export const dockGame = (rect: Rect) => invoke<void>("dock_game", { rect });
export const undockGame = () => invoke<void>("undock_game");
export const controlGame = () => invoke<void>("control_game");

export type UpdateState = "disabled" | "checking" | "up_to_date" | "available" | "downloading" | "ready" | "error";
export type UpdateInfo = { current: string; latest: string | null; state: UpdateState; error: string | null; reason: string | null };

export const getUpdate = () => call<UpdateInfo>("/update");
export const checkUpdate = () => call<UpdateInfo>("/update/check", "POST");
export const downloadUpdate = () => call<UpdateInfo>("/update/download", "POST");
// Fecha o daemon atual e abre a janela de novo: os dois sobem com os executáveis novos.
export const restartApp = async () => {
  await call("/shutdown", "POST").catch(() => {});
  await invoke<void>("restart_app");
};
