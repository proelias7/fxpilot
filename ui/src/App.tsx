import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Action, DaemonDown, DrawingEnded, Env, Mode, Player, Source, Proc, Status, Target, control, getLogs, getStatus, inTauri, joinSim, leaveSim, openDbEditor, reviveDaemon, sendCommand, setMode } from "./api";
import GameSlot from "./GameSlot";
import LogNote, { useExcerpt } from "./LogNote";
import SimSlot from "./SimSlot";
import { parseAnsi, stripAnsi } from "./ansi";
import UpdateBar from "./Update";

const PROCS: { id: Proc; label: string }[] = [
  { id: "db", label: "Database" },
  { id: "server", label: "Server" },
  { id: "client", label: "FiveM" },
  { id: "client2", label: "FiveM, player 2" },
];

const MODES: { id: Mode; label: string; title: string }[] = [
  { id: "headless", label: "Headless", title: "A simulated server runs your scripts, without FiveM" },
  { id: "game", label: "Game", title: "The real database, server and FiveM" },
];

type SourceTab = { id: Source; label: string; empty: string };

const SERVER_SOURCE: SourceTab = { id: "server", label: "Server", empty: "No lines yet. The full log shows up when fxpilot starts the server." };

const SOURCES_1: SourceTab[] = [
  { id: "client", label: "Client", empty: "No lines. This log comes from the FiveM log file; open the game to start." },
  { id: "nui", label: "NUI", empty: "No console messages. They show up once the game is inside the server." },
];

// Abas do jogador 2: só aparecem com ele aberto.
const SOURCES_2: SourceTab[] = [
  { id: "client2", label: "Client", empty: "No lines. This log comes from the log file of the second FiveM." },
  { id: "nui2", label: "NUI", empty: "No console messages. They show up once player 2 is inside the server." },
];

// Com o simulador, as mesmas abas mostram os logs dele.
const EMPTY_SIM: Record<Source, string> = {
  server: "No lines yet from the simulated server.",
  client: "No lines. This log starts when player 1 joins the simulator.",
  nui: "No console messages. They show up once player 1 joins the simulator.",
  client2: "No lines. This log starts when player 2 joins the simulator.",
  nui2: "No console messages. They show up once player 2 joins the simulator.",
};

// O jogador 2 é opcional: "Start all" e "Restart all" cuidam só do ambiente principal.
const MAIN = ["db", "server", "client"] as const;

const MAX_LINES = 3000;

/** De que lado do preview fica o painel de logs. */
type Dock = "bottom" | "left" | "right";
const DOCKS: { id: Dock; label: string; icon: string }[] = [
  { id: "left", label: "Logs on the left", icon: "M2.5 3.5h4v9h-4z" },
  { id: "bottom", label: "Logs at the bottom", icon: "M2.5 9h11v3.5h-11z" },
  { id: "right", label: "Logs on the right", icon: "M9.5 3.5h4v9h-4z" },
];

// Divisória entre o preview e os logs: tamanho do preview em % da janela, e o mínimo, em px, de cada lado. Embaixo
// conta a altura; na lateral, a largura.
const SPLITS = {
  bottom: { key: "split", initial: 58, preview: 150, logs: 150 },
  side: { key: "splitSide", initial: 62, preview: 340, logs: 290 },
};
type Edge = keyof typeof SPLITS;

// Arrastando o painel de logs: quanto o ponteiro anda até valer, e a que fração da janela de uma borda ele encaixa nela.
const DRAG_PX = 6;
const DRAG_TOWARDS_PX = 40;
const DRAG_ZONE = 0.35;

/** A borda da janela para onde o painel está sendo levado; undefined = nenhuma ainda. */
function dockAt(area: DOMRect, from: { x: number; y: number }, to: { x: number; y: number }): Dock | undefined {
  const edges: { dock: Dock; far: number; moved: number }[] = [
    { dock: "left", far: (to.x - area.left) / area.width, moved: from.x - to.x },
    { dock: "right", far: (area.right - to.x) / area.width, moved: to.x - from.x },
    { dock: "bottom", far: (area.bottom - to.y) / area.height, moved: to.y - from.y },
  ];
  return edges.filter((e) => e.far < DRAG_ZONE && e.moved > DRAG_TOWARDS_PX).sort((a, b) => a.far - b.far)[0]?.dock;
}

const isError = (line: string) => /error|exception|traceback|failed/i.test(line);

// "14:12:52 resto": o horário vem do daemon, só no log do servidor iniciado pelo fxpilot.
const TIME = /^(\d\d:\d\d:\d\d) /;

function Line({ raw }: { raw: string }) {
  const time = TIME.exec(raw)?.[1];
  const body = time ? raw.slice(9) : raw;
  const colored = body.includes("\x1b[");
  return (
    <div className="line" data-error={!colored && isError(body) ? "" : undefined}>
      {time && <span className="time">{time} </span>}
      {colored
        ? parseAnsi(body).map((s, i) => (
            <span key={i} style={{ color: s.color, fontWeight: s.bold ? 600 : undefined }}>
              {s.text}
            </span>
          ))
        : body}
    </div>
  );
}

const ICONS: Record<Action, string> = {
  start: "M5 3.5v9l7.5-4.5z",
  stop: "M4.5 4.5h7v7h-7z",
  restart: "M12.5 8a4.5 4.5 0 1 1-1.4-3.25M12.5 3v2.5H10",
};
const ACTION_LABEL: Record<Action, string> = { start: "Start", stop: "Stop", restart: "Restart" };

function ActionButton({ action, name, busy, onRun }: { action: Action; name: string; busy: boolean; onRun: () => void }) {
  return (
    <button className="icon-btn" disabled={busy} onClick={onRun} title={`${ACTION_LABEL[action]} ${name}`} aria-label={`${ACTION_LABEL[action]} ${name}`}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d={ICONS[action]} fill={action === "restart" ? "none" : "currentColor"} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/** Uma linha da lateral. Sem `state`, o daemon ainda não disse nada. */
function ProcRow({ label, state, up, offline, busy, startDisabled, onRun }: { label: string; state?: string; up: boolean; offline: boolean; busy: boolean; startDisabled?: boolean; onRun: (action: Action) => void }) {
  return (
    <li className="proc" data-state={!state ? "unknown" : up ? "up" : "down"}>
      <span className="dot" aria-hidden="true" />
      <span className="proc-text">
        <span className="proc-name">{label}</span>
        <span className="proc-state">{state ?? (offline ? "unknown" : "…")}</span>
      </span>
      <span className="proc-actions">
        {up ? (
          <>
            <ActionButton action="restart" name={label} busy={busy} onRun={() => onRun("restart")} />
            <ActionButton action="stop" name={label} busy={busy} onRun={() => onRun("stop")} />
          </>
        ) : (
          <ActionButton action="start" name={label} busy={busy || !state || !!startDisabled} onRun={() => onRun("start")} />
        )}
      </span>
    </li>
  );
}

// Leituras seguidas (uma a cada 2 s) sem resposta até avisar e até tentar subir o daemon de novo.
const MISSES_OFFLINE = 2;
const MISSES_REVIVE = 5;

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [offline, setOffline] = useState<string | null>(null);
  const [busy, setBusy] = useState<Target | null>(null);
  const [starting2, setStarting2] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const [source, setSource] = useState<Source>("server");
  // `first` é o número da primeira linha guardada: dá a cada linha uma chave fixa, e a seleção não anda quando as antigas saem.
  const [{ first, lines }, setLog] = useState({ first: 0, lines: [] as string[] });
  const append = (more: string[]) =>
    setLog((old) => {
      const all = [...old.lines, ...more];
      const cut = Math.max(0, all.length - MAX_LINES);
      return { first: old.first + cut, lines: all.slice(cut) };
    });
  const clearLines = () => setLog((old) => ({ first: old.first + old.lines.length, lines: [] }));
  const [filter, setFilter] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [follow, setFollow] = useState(true);
  const [command, setCommand] = useState("");
  // Logs recolhidos: o palco do game ocupa a altura toda.
  const [logsOpen, setLogsOpen] = useState(() => localStorage.getItem("logsOpen") !== "0");
  const toggleLogs = () => {
    localStorage.setItem("logsOpen", logsOpen ? "0" : "1");
    setLogsOpen(!logsOpen);
  };

  const [dock, setDock] = useState<Dock>(() => DOCKS.find((d) => d.id === localStorage.getItem("logsDock"))?.id ?? "bottom");
  const edge: Edge = dock === "bottom" ? "bottom" : "side";
  const panesRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  // Distância entre o ponteiro e a borda do preview no início do arraste; null = parado.
  const grab = useRef<number | null>(null);
  const [splits, setSplits] = useState<Record<Edge, number>>(() => ({
    bottom: Number(localStorage.getItem(SPLITS.bottom.key)) || SPLITS.bottom.initial,
    side: Number(localStorage.getItem(SPLITS.side.key)) || SPLITS.side.initial,
  }));
  const split = splits[edge];
  const limits = SPLITS[edge];
  const setSplit = (percent: number) => setSplits((old) => ({ ...old, [edge]: percent }));
  useEffect(() => localStorage.setItem(limits.key, String(split)), [limits.key, split]);
  useEffect(() => {
    localStorage.setItem("logsDock", dock);
    // De um lado para o outro o preview muda de lugar sem mudar de tamanho: avisa quem segue a posição dele.
    window.dispatchEvent(new Event("resize"));
  }, [dock]);

  const sizeOf = (el: HTMLElement) => (dock === "bottom" ? el.offsetHeight : el.offsetWidth);
  // Posição do ponteiro no sentido em que o preview cresce.
  const along = (e: React.PointerEvent) => (dock === "bottom" ? e.clientY : dock === "right" ? e.clientX : -e.clientX);
  const resizeTo = (px: number) => {
    const total = sizeOf(panesRef.current!);
    const max = Math.max(limits.preview, total - limits.logs);
    setSplit((Math.min(max, Math.max(limits.preview, px)) / total) * 100);
  };
  const onSplitKey = (e: React.KeyboardEvent) => {
    const [shrink, grow] = { bottom: ["ArrowUp", "ArrowDown"], right: ["ArrowLeft", "ArrowRight"], left: ["ArrowRight", "ArrowLeft"] }[dock];
    if (e.key !== shrink && e.key !== grow) return;
    e.preventDefault();
    resizeTo(sizeOf(workspaceRef.current!) + (e.key === grow ? 24 : -24));
  };

  // Arrastar a barra dos logs leva o painel para outra borda. Ele muda de lugar já durante o arraste: a janela do
  // game fica por cima de tudo e esconderia uma marca de onde soltar.
  const [dragging, setDragging] = useState(false);
  const onBarDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("input, label")) return;
    const bar = e.currentTarget;
    const from = { x: e.clientX, y: e.clientY };
    let started = false;
    const over = new AbortController();
    const move = (m: PointerEvent) => {
      if (!started) {
        if (Math.hypot(m.clientX - from.x, m.clientY - from.y) < DRAG_PX) return;
        // Só agora: capturado desde o início, o ponteiro não clicaria nas abas.
        bar.setPointerCapture(m.pointerId);
        started = true;
        setDragging(true);
      }
      setDock(dockAt(panesRef.current!.getBoundingClientRect(), from, { x: m.clientX, y: m.clientY }) ?? dock);
    };
    const end = () => {
      over.abort();
      setDragging(false);
    };
    // Na janela, e não na barra: um puxão rápido sai dela antes do primeiro movimento.
    window.addEventListener("pointermove", move, { signal: over.signal });
    for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, end, { signal: over.signal });
  };

  const logRef = useRef<HTMLDivElement>(null);
  const { excerpt, selecting, clear: clearExcerpt } = useExcerpt(logRef);
  const marking = excerpt !== null;
  const [note, setNote] = useState("");
  // Marca a rolagem feita pelo código, para o onScroll não a confundir com a do usuário.
  const autoScroll = useRef(false);

  // Muda quando o daemon volta depois de cair: o log dele recomeça do zero e o cursor antigo não serve.
  const [daemonRun, setDaemonRun] = useState(0);

  // Estado dos processos.
  useEffect(() => {
    let live = true;
    let timer = 0;
    let misses = 0;
    // Uma consulta por vez: empilhadas, tomariam as conexões que o navegador abre com o daemon.
    const tick = async () => {
      await getStatus()
        .then((s) => {
          if (!live) return;
          if (misses >= MISSES_OFFLINE) {
            setDaemonRun((n) => n + 1);
            setNotice({ text: "The fxpilot daemon had stopped and is running again. Start whatever shows as stopped.", error: false });
          }
          misses = 0;
          setStatus(s);
          setOffline(null);
        })
        .catch((e) => {
          if (!live) return;
          if (e instanceof DaemonDown && ++misses < MISSES_OFFLINE) return;
          setOffline(String(e.message ?? e));
          // Só uma vez por queda, e com folga: um fxpilot de outra versão pode estar trocando o daemon agora.
          if (misses === MISSES_REVIVE) reviveDaemon();
        });
      if (live) timer = window.setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  // O modo é do daemon: o agente o troca ao escolher onde testar, e a janela acompanha.
  const mode: Mode = status?.mode ?? "headless";
  const headless = mode === "headless";
  const env: Env = headless ? "sim" : "game";
  // O que estava digitado era para o outro: não pode sair no servidor de verdade por engano.
  useEffect(() => setCommand(""), [env]);

  // Logs da aba ativa, lidos de forma incremental pelo cursor.
  useEffect(() => {
    let live = true;
    let timer = 0;
    let cursor: number | undefined;
    clearLines();
    clearExcerpt();
    setFollow(true);
    const tick = async () => {
      try {
        const page = await getLogs(env, source, cursor);
        if (!live) return;
        // O simulador reiniciou e conta do zero: relê desde o começo.
        const restarted = cursor !== undefined && page.cursor < cursor;
        cursor = restarted ? undefined : page.cursor;
        if (page.lines.length) append(page.lines);
      } catch {
        // O aviso de daemon fora do ar já vem do status.
      }
      if (live) timer = window.setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [env, source, daemonRun, clearExcerpt]);

  const needle = filter.trim().toLowerCase();
  const shown = lines.map((raw, i) => ({ id: first + i, raw })).filter(({ raw }) => {
    const plain = stripAnsi(raw);
    return (!onlyErrors || isError(plain)) && (!needle || plain.toLowerCase().includes(needle));
  });

  useLayoutEffect(() => {
    // Com um trecho selecionado, rolar o tiraria de vista.
    if (!follow || marking) return;
    const el = logRef.current!;
    const toEnd = () => {
      autoScroll.current = true;
      el.scrollTop = el.scrollHeight;
    };
    toEnd();
    // Noutra largura as linhas quebram em outro lugar, e o fim do log muda.
    const observer = new ResizeObserver(toEnd);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown[shown.length - 1]?.id, shown.length, follow, source, marking]);

  const run = async (target: Target, action: Action) => {
    setBusy(target);
    setStarting2(target === "client2" && action !== "stop");
    setNotice(null);
    try {
      const r = await control(target, action);
      setStatus((old) => ({ ...old, ...r.status }) as Status);
      setNotice({ text: r.done.join(" · "), error: false });
    } catch (e) {
      setNotice({ text: String((e as Error).message ?? e), error: true });
    } finally {
      setBusy(null);
      setStarting2(false);
    }
  };

  const switchMode = async (next: Mode) => {
    const back = mode;
    setStatus((old) => old && { ...old, mode: next });
    try {
      await setMode(next);
    } catch (e) {
      setStatus((old) => old && { ...old, mode: back });
      setNotice({ text: String((e as Error).message ?? e), error: true });
    }
  };

  // Headless: o servidor simulado e o jogador dentro dele.
  const runSim = async (what: "server" | "player" | "all", action: Action) => {
    setBusy("sim");
    setNotice(null);
    try {
      if (what !== "player" && action !== "start") await control("sim", "stop");
      if (what === "player" && action !== "start") await leaveSim(1);
      if (what === "server" && action !== "stop") await control("sim", "start");
      if (what !== "server" && action !== "stop") await joinSim(1);
      setStatus(await getStatus());
    } catch (e) {
      setNotice({ text: String((e as Error).message ?? e), error: true });
    } finally {
      setBusy(null);
    }
  };

  const openEditor = async () => {
    setNotice(null);
    try {
      setNotice({ text: (await openDbEditor()).done.join(" · "), error: false });
    } catch (e) {
      setNotice({ text: String((e as Error).message ?? e), error: true });
    }
  };

  const onNotice = useCallback((text: string, error: boolean) => setNotice({ text, error }), []);

  // Os ícones e o desenho ficam em janelas próprias, por cima do game: o que têm a dizer aparece aqui.
  useEffect(() => {
    if (!inTauri) return;
    const off = [
      listen<string>("action-failed", ({ payload }) => onNotice(payload, true)),
      listen<DrawingEnded>("draw-ended", ({ payload }) => {
        if (!payload.sent) return;
        if (payload.sentTo) return onNotice(`Sent to Claude: ${payload.sentTo}`, false);
        onNotice(
          `Drawing saved, but it did not get into a Claude chat${payload.problem ? `: ${payload.problem}` : ""}. The agent can still read it with user_drawing.`,
          false,
        );
      }),
    ];
    return () => off.forEach((p) => void p.then((f) => f()));
  }, [onNotice]);

  // Sem daemon ninguém sabe o que está rodando: a lateral não repete o último estado lido. Só o palco segue
  // com ele, para não desencaixar o game de uma queda curta do daemon.
  const known = offline ? null : status;
  const player1Up = status?.client.running ?? false;
  const player2Up = status?.client2?.running ?? false;
  // O lugar do jogador 2 aparece já ao abrir, antes de o FiveM dele responder.
  const showPlayer2 = player2Up || starting2;
  const logs2 = env === "sim" ? !!status?.sim?.players?.includes(2) : player2Up;
  // O servidor é um só; Client e NUI são de cada jogador, e ficam no bloco dele.
  const playerTabs: { player: Player; tabs: SourceTab[] }[] = [{ player: 1, tabs: SOURCES_1 }];
  if (logs2 || SOURCES_2.some((x) => x.id === source)) playerTabs.push({ player: 2, tabs: SOURCES_2 });
  const current = [SERVER_SOURCE, ...SOURCES_1, ...SOURCES_2].find((x) => x.id === source)!;
  const simUp = known?.sim?.running ?? false;
  const inSim = known?.sim?.players?.includes(1) ?? false;
  const allUp = !!known && MAIN.every((id) => known[id].running);
  const anyUp = !!known && PROCS.some(({ id }) => known[id]?.running);
  const everyUp = headless ? inSim : allUp;
  const isClientLog = source === "client" || source === "client2";

  const commandName = `${env === "sim" ? "simulated " : ""}${source === "server" ? "server" : "client"} command`.replace(/^./, (c) => c.toUpperCase());

  const errorCount = lines.filter((l) => isError(stripAnsi(l))).length;

  const submitCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = command.trim();
    if (!text) return;
    setCommand("");
    try {
      const { output } = await sendCommand(text, env, source);
      // O client não devolve saída: o eco marca onde o comando entrou no log.
      // Com o servidor iniciado por fora não há log ao vivo: mostra a resposta aqui.
      if (isClientLog) append([`> ${text}`]);
      else if (output && (env === "sim" || !status?.server.owned)) append([`> ${text}`, ...output.split("\n")]);
    } catch (err) {
      setNotice({ text: String((err as Error).message ?? err), error: true });
    }
  };

  return (
    <div className="app">
      <UpdateBar status={status} />
      {(offline || notice) && (
        <p className="notice" data-error={offline || notice?.error ? "" : undefined} role="status">
          {offline ? `No response from the fxpilot daemon: ${offline}` : notice!.text}
          {offline ? (
            <button className="link" onClick={reviveDaemon}>
              Start it again
            </button>
          ) : (
            <button className="link" onClick={() => setNotice(null)}>
              Close
            </button>
          )}
        </p>
      )}

      <div className="panes" ref={panesRef} data-dock={dock}>
        {/* Estados e preview do game de um lado da divisória; os logs do outro, embaixo ou numa das laterais. */}
        <div
          className="workspace"
          ref={workspaceRef}
          data-full={logsOpen ? undefined : ""}
          style={logsOpen ? { flexBasis: `clamp(${limits.preview}px, ${split}%, calc(100% - ${limits.logs}px))` } : undefined}
        >
          <aside className="side" aria-label="Processes">
            <div className="modes" role="group" aria-label="Mode">
              {MODES.map((m) => {
                // O que ficou rodando no outro modo não pode sumir de vista.
                const left = m.id !== mode && (m.id === "game" ? anyUp : simUp);
                return (
                  <button key={m.id} aria-pressed={mode === m.id} disabled={!known} onClick={() => switchMode(m.id)} title={left ? `${m.title}. Still running` : m.title}>
                    {m.label}
                    {left && <span className="dot" role="img" aria-label="Still running" />}
                  </button>
                );
              })}
            </div>
            <ul className="procs">
              {headless ? (
                <>
                  <ProcRow label="Server" state={!known ? undefined : simUp ? "simulated" : "stopped"} up={simUp} offline={!!offline} busy={busy !== null} onRun={(a) => runSim("server", a)} />
                  <ProcRow label="Simulator" state={!known ? undefined : inSim ? "player 1 inside" : "stopped"} up={inSim} offline={!!offline} busy={busy !== null} onRun={(a) => runSim("player", a)} />
                </>
              ) : (
                PROCS.map(({ id, label }) => {
                  const p = known?.[id];
                  // O FiveM é sempre aberto pelo shell do Windows: "external" ali não diria nada.
                  const state = p && (!p.running ? "stopped" : p.owned || !["db", "server"].includes(id) ? "running" : "running, external");
                  // O segundo FiveM só ganha a própria porta do DevTools se o primeiro já estiver aberto.
                  const waitsPlayer1 = id === "client2" && !player1Up;
                  return <ProcRow key={id} label={label} state={state} up={p?.running ?? false} offline={!!offline} busy={busy !== null} startDisabled={waitsPlayer1} onRun={(a) => run(id, a)} />;
                })
              )}
            </ul>
            <div className="side-actions">
              <button className="btn" disabled={busy !== null || !known} onClick={() => (headless ? runSim : run)("all", everyUp ? "restart" : "start")}>
                {busy ? "Please wait…" : everyUp ? "Restart all" : "Start all"}
              </button>
              <button className="btn" disabled={busy !== null || !(headless ? simUp : anyUp)} onClick={() => (headless ? runSim : run)("all", "stop")}>
                Stop all
              </button>
              {!headless && (
                <button className="btn wide" disabled={!known?.db.running} onClick={openEditor} title="Opens HeidiSQL already connected to the server database">
                  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3">
                    <ellipse cx="8" cy="3.8" rx="5" ry="1.9" />
                    <path d="M3 3.8v8.4c0 1 2.2 1.9 5 1.9s5-.9 5-1.9V3.8M3 8c0 1 2.2 1.9 5 1.9S13 9 13 8" />
                  </svg>
                  Database
                </button>
              )}
            </div>
          </aside>

          <main className="stage">
            <div className="slots">
              {headless && <SimSlot up={status?.sim?.running ?? false} onNotice={onNotice} />}
              {!headless && <GameSlot player={1} client={status?.client} named={showPlayer2} startDisabled={busy !== null || !known} onStart={() => run("client", "start")} onNotice={onNotice} />}
              {!headless && showPlayer2 && <GameSlot player={2} client={status?.client2} named startDisabled onStart={() => {}} onNotice={onNotice} />}
            </div>
          </main>
        </div>

        {logsOpen && (
          <div
            className="splitter"
            role="separator"
            aria-orientation={dock === "bottom" ? "horizontal" : "vertical"}
            aria-label="Resize preview and console"
            aria-valuenow={Math.round(split)}
            tabIndex={0}
            title="Drag to resize, double-click to reset"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              grab.current = along(e) - sizeOf(workspaceRef.current!);
            }}
            onPointerMove={(e) => grab.current !== null && resizeTo(along(e) - grab.current)}
            onLostPointerCapture={() => (grab.current = null)}
            onDoubleClick={() => setSplit(limits.initial)}
            onKeyDown={onSplitKey}
          />
        )}

        <section className="logs" aria-label="Logs" data-collapsed={logsOpen ? undefined : ""} data-dragging={dragging || undefined}>
          <div className="logs-bar" onPointerDown={onBarDown}>
            <span className="grip" title="Drag to move the logs to the left, right or bottom" aria-hidden="true" />
            <button className="collapse" onClick={toggleLogs} aria-expanded={logsOpen} aria-controls="log-body" title={logsOpen ? "Collapse logs" : "Expand logs"}>
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M4 6l4 4 4-4" />
              </svg>
              <span className="sr-only">{logsOpen ? "Collapse logs" : "Expand logs"}</span>
            </button>
            <div className="tabs" role="tablist">
              <button role="tab" aria-selected={source === "server"} className="tab" data-owner="server" onClick={() => setSource("server")}>
                {SERVER_SOURCE.label}
              </button>
              {playerTabs.map(({ player, tabs }) => (
                <div key={player} className="tab-group" role="presentation" data-owner={`player${player}`}>
                  <span className="tab-owner" aria-hidden="true">
                    Player {player}
                  </span>
                  {tabs.map((s) => (
                    <button key={s.id} role="tab" aria-selected={source === s.id} aria-label={`${s.label}, player ${player}`} className="tab" onClick={() => setSource(s.id)}>
                      {s.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <input className="filter" type="search" placeholder="Filter" aria-label="Filter lines" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <label className="check">
              <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} />
              Errors only{errorCount > 0 && <span className="count">{errorCount}</span>}
            </label>
            <label className="check">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
              Follow
            </label>
            <button className="link" onClick={clearLines} disabled={!lines.length}>
              Clear
            </button>
            <div className="docks" role="group" aria-label="Logs position">
              {DOCKS.map((d) => (
                <button key={d.id} aria-pressed={dock === d.id} aria-label={d.label} title={d.label} onClick={() => setDock(d.id)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" />
                    <path d={d.icon} fill="currentColor" />
                  </svg>
                </button>
              ))}
            </div>
          </div>
          <div
            id="log-body"
            hidden={!logsOpen}
            className="log"
            ref={logRef}
            role="log"
            tabIndex={0}
            onScroll={(e) => {
              if (autoScroll.current) return void (autoScroll.current = false);
              const el = e.currentTarget;
              const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
              if (atEnd !== follow) setFollow(atEnd);
            }}
          >
            {shown.length === 0 ? (
              <p className="log-empty">{lines.length ? "No lines match the filter." : env === "sim" ? EMPTY_SIM[source] : current.empty}</p>
            ) : (
              shown.map(({ id, raw }) => <Line key={id} raw={raw} />)
            )}
          </div>
          {logsOpen && excerpt && !selecting && (
            <LogNote excerpt={excerpt} log={logRef} source={source} env={env} note={note} onNote={setNote} onClose={clearExcerpt} onNotice={onNotice} />
          )}
          {logsOpen && (source === "server" || isClientLog) && (
            <form className="command" onSubmit={submitCommand}>
              <span aria-hidden="true">&gt;</span>
              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder={`${commandName} ${source === "server" ? "(e.g. ensure panel)" : "like F8 (e.g. panel)"}`}
                aria-label={commandName}
                spellCheck={false}
              />
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
