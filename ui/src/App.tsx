import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Action, Source, Status, Target, control, dockGame, getLogs, getStatus, inTauri, openDbEditor, sendCommand, undockGame } from "./api";
import { parseAnsi, stripAnsi } from "./ansi";

const PROCS: { id: keyof Status; label: string }[] = [
  { id: "db", label: "Database" },
  { id: "server", label: "Server" },
  { id: "client", label: "FiveM" },
];

const SOURCES: { id: Source; label: string; empty: string }[] = [
  { id: "server", label: "Server", empty: "No lines yet. The full log shows up when fxpilot starts the server." },
  { id: "client", label: "Client", empty: "No lines. This log comes from the FiveM log file; open the game to start." },
  { id: "nui", label: "NUI", empty: "No console messages. They show up once the game is inside the server." },
];

const MAX_LINES = 3000;

// Divisória entre o preview e o console: altura da parte de cima em % da janela e mínimo, em px, de cada lado.
const SPLIT_DEFAULT = 58;
const SPLIT_MIN_PX = 150;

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

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [offline, setOffline] = useState<string | null>(null);
  const [busy, setBusy] = useState<Target | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const [source, setSource] = useState<Source>("server");
  const [lines, setLines] = useState<string[]>([]);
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

  const appRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  // Distância entre o ponteiro e a borda da área de cima no início do arraste; null = parado.
  const grab = useRef<number | null>(null);
  const [split, setSplit] = useState(() => Number(localStorage.getItem("split")) || SPLIT_DEFAULT);
  useEffect(() => localStorage.setItem("split", String(split)), [split]);
  const resizeTo = (px: number) => {
    const total = appRef.current!.clientHeight;
    const max = Math.max(SPLIT_MIN_PX, total - SPLIT_MIN_PX);
    setSplit((Math.min(max, Math.max(SPLIT_MIN_PX, px)) / total) * 100);
  };
  const onSplitKey = (e: React.KeyboardEvent) => {
    const step = { ArrowUp: -24, ArrowDown: 24 }[e.key];
    if (!step) return;
    e.preventDefault();
    resizeTo(workspaceRef.current!.offsetHeight + step);
  };

  const [docked, setDocked] = useState(false);
  // O game fica encaixado por padrão; "Soltar game" desliga até o usuário encaixar de novo.
  const [wantDock, setWantDock] = useState(() => localStorage.getItem("wantDock") !== "0");
  const stageRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  // Marca a rolagem feita pelo código, para o onScroll não a confundir com a do usuário.
  const autoScroll = useRef(false);

  // Estado dos processos.
  useEffect(() => {
    let live = true;
    const tick = () =>
      getStatus()
        .then((s) => live && (setStatus(s), setOffline(null)))
        .catch((e) => live && setOffline(String(e.message ?? e)));
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  // Logs da aba ativa, lidos de forma incremental pelo cursor.
  useEffect(() => {
    let live = true;
    let cursor: number | undefined;
    setLines([]);
    setFollow(true);
    const tick = async () => {
      try {
        const page = await getLogs(source, cursor);
        if (!live) return;
        cursor = page.cursor;
        if (page.lines.length) setLines((old) => [...old, ...page.lines].slice(-MAX_LINES));
      } catch {
        // O aviso de daemon fora do ar já vem do status.
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [source]);

  const needle = filter.trim().toLowerCase();
  const shown = lines.filter((l) => {
    const plain = stripAnsi(l);
    return (!onlyErrors || isError(plain)) && (!needle || plain.toLowerCase().includes(needle));
  });

  useLayoutEffect(() => {
    if (follow && logRef.current) {
      autoScroll.current = true;
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [shown.length, follow, source, split]);

  const run = async (target: Target, action: Action) => {
    setBusy(target);
    setNotice(null);
    try {
      const r = await control(target, action);
      setStatus(r.status);
      setNotice({ text: r.done.join(" · "), error: false });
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

  // Game encaixado: a janela do FiveM é posicionada sobre a área do palco e acompanha a janela.
  const place = useCallback(async () => {
    const el = stageRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(r.width, (r.height * 16) / 9);
    const height = (width * 9) / 16;
    const left = r.left + (r.width - width) / 2;
    const top = r.top + (r.height - height) / 2;
    const origin = await getCurrentWindow().innerPosition();
    const k = window.devicePixelRatio;
    await dockGame({ x: Math.round(origin.x + left * k), y: Math.round(origin.y + top * k), width: Math.round(width * k), height: Math.round(height * k) });
  }, []);

  useEffect(() => {
    if (!docked) return;
    // Arrastar a janela gera dezenas de eventos por segundo: junta tudo em no máximo um encaixe por quadro.
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), void place()));
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(stageRef.current!);
    const win = getCurrentWindow();
    const off = [win.onMoved(schedule), win.onResized(schedule)];
    // O FiveM mexe na própria janela ao trocar o modo de vídeo; conferir a cada segundo traz o game de volta ao palco.
    // Quando nada mudou, o encaixe só compara a posição e não toca na janela.
    const watch = setInterval(schedule, 1000);
    return () => {
      clearInterval(watch);
      cancelAnimationFrame(frame);
      observer.disconnect();
      off.forEach((p) => p.then((f) => f()));
    };
  }, [docked, place]);

  const clientUp = status?.client.running ?? false;

  // Encaixa sozinho quando o FiveM está aberto. Se a janela do game ainda não existe, tenta de novo a cada leitura de estado.
  useEffect(() => {
    if (!inTauri) return;
    if (!clientUp) return setDocked(false);
    // Só depois de o game carregar: mexer na janela dele durante o carregamento o trava.
    if (wantDock && !docked && status?.client.loaded) place().then(() => setDocked(true), () => {});
  }, [status, clientUp, wantDock, docked, place]);

  const toggleDock = async () => {
    localStorage.setItem("wantDock", docked ? "0" : "1");
    setWantDock(!docked);
    if (docked) {
      await undockGame();
      setDocked(false);
    }
  };

  const errorCount = lines.filter((l) => isError(stripAnsi(l))).length;

  const submitCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = command.trim();
    if (!text) return;
    setCommand("");
    try {
      const { output } = await sendCommand(text, source === "client");
      // O client não devolve saída: o eco marca onde o comando entrou no log.
      // Com o servidor iniciado por fora não há log ao vivo: mostra a resposta aqui.
      if (source === "client") setLines((old) => [...old, `> ${text}`]);
      else if (output && !status?.server.owned) setLines((old) => [...old, `> ${text}`, ...output.split("\n")]);
    } catch (err) {
      setNotice({ text: String((err as Error).message ?? err), error: true });
    }
  };

  return (
    <div className="app" ref={appRef}>
      {(offline || notice) && (
        <p className="notice" data-error={offline || notice?.error ? "" : undefined} role="status">
          {offline ? `No response from the fxpilot daemon: ${offline}` : notice!.text}
          {!offline && (
            <button className="link" onClick={() => setNotice(null)}>
              Close
            </button>
          )}
        </p>
      )}

      {/* Parte de cima: estados na lateral esquerda, preview do game à direita; logs embaixo, na largura toda. */}
      <div
        className="workspace"
        ref={workspaceRef}
        data-full={logsOpen ? undefined : ""}
        style={logsOpen ? { flexBasis: `clamp(${SPLIT_MIN_PX}px, ${split}%, calc(100% - ${SPLIT_MIN_PX}px))` } : undefined}
      >
        <aside className="side" aria-label="Processes">
          <ul className="procs">
            {PROCS.map(({ id, label }) => {
              const p = status?.[id];
              const state = !p ? "…" : !p.running ? "stopped" : p.owned ? "running" : "running, external";
              return (
                <li key={id} className="proc" data-state={!p ? "unknown" : p.running ? "up" : "down"}>
                  <span className="dot" aria-hidden="true" />
                  <span className="proc-text">
                    <span className="proc-name">{label}</span>
                    <span className="proc-state">{state}</span>
                  </span>
                  <span className="proc-actions">
                    {p?.running ? (
                      <>
                        <ActionButton action="restart" name={label} busy={busy !== null} onRun={() => run(id, "restart")} />
                        <ActionButton action="stop" name={label} busy={busy !== null} onRun={() => run(id, "stop")} />
                      </>
                    ) : (
                      <ActionButton action="start" name={label} busy={busy !== null || !p} onRun={() => run(id, "start")} />
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="side-actions">
            <button className="btn" disabled={busy !== null || !status} onClick={() => run("all", status && Object.values(status).every((p) => p.running) ? "restart" : "start")}>
              {busy ? "Please wait…" : status && Object.values(status).every((p) => p.running) ? "Restart all" : "Start all"}
            </button>
            <button className="btn" disabled={busy !== null || !status || !Object.values(status).some((p) => p.running)} onClick={() => run("all", "stop")}>
              Stop all
            </button>
            <button className="btn wide" disabled={!status?.db.running} onClick={openEditor} title="Opens HeidiSQL already connected to the server database">
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3">
                <ellipse cx="8" cy="3.8" rx="5" ry="1.9" />
                <path d="M3 3.8v8.4c0 1 2.2 1.9 5 1.9s5-.9 5-1.9V3.8M3 8c0 1 2.2 1.9 5 1.9S13 9 13 8" />
              </svg>
              Database
            </button>
          </div>
        </aside>

        <main className="stage" ref={stageRef} data-docked={docked ? "" : undefined}>
          {!docked && (
            <div className="stage-empty">
              <h2>{clientUp ? "Game not docked" : "FiveM closed"}</h2>
              <p>
                {clientUp
                  ? !status?.client.loaded ? "The game is loading. It docks here once it joins the server." : wantDock ? "Looking for the game window to dock here." : "Dock the game to see it here. The agent plays without using your keyboard and mouse."
                  : "Start FiveM so the agent can play. It opens and joins the local server."}
              </p>
              {clientUp ? (
                <button className="btn primary" onClick={toggleDock} disabled={!inTauri || !status?.client.loaded} title={inTauri ? undefined : "Only available in the app"}>
                  Dock game
                </button>
              ) : (
                <button className="btn primary" onClick={() => run("client", "start")} disabled={busy !== null || !status}>
                  Start FiveM
                </button>
              )}
            </div>
          )}
        </main>
      </div>

      {logsOpen && (
        <div
          className="splitter"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize preview and console"
          aria-valuenow={Math.round(split)}
          tabIndex={0}
          title="Drag to resize, double-click to reset"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            grab.current = e.clientY - workspaceRef.current!.offsetHeight;
          }}
          onPointerMove={(e) => grab.current !== null && resizeTo(e.clientY - grab.current)}
          onLostPointerCapture={() => (grab.current = null)}
          onDoubleClick={() => setSplit(SPLIT_DEFAULT)}
          onKeyDown={onSplitKey}
        />
      )}

      <section className="logs" aria-label="Logs" data-collapsed={logsOpen ? undefined : ""}>
        <div className="logs-bar">
          <button className="collapse" onClick={toggleLogs} aria-expanded={logsOpen} aria-controls="log-body" title={logsOpen ? "Collapse logs" : "Expand logs"}>
            <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 6l4 4 4-4" />
            </svg>
            <span className="sr-only">{logsOpen ? "Collapse logs" : "Expand logs"}</span>
          </button>
          <div className="tabs" role="tablist">
            {SOURCES.map((s) => (
              <button key={s.id} role="tab" aria-selected={source === s.id} className="tab" onClick={() => setSource(s.id)}>
                {s.label}
              </button>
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
          <button className="link" onClick={() => setLines([])} disabled={!lines.length}>
            Clear
          </button>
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
            <p className="log-empty">{lines.length ? "No lines match the filter." : SOURCES.find((s) => s.id === source)!.empty}</p>
          ) : (
            shown.map((line, i) => <Line key={i} raw={line} />)
          )}
        </div>
        {logsOpen && source !== "nui" && (
          <form className="command" onSubmit={submitCommand}>
            <span aria-hidden="true">&gt;</span>
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={source === "server" ? "Server command (e.g. ensure panel)" : "Client command, like F8 (e.g. panel)"}
              aria-label={source === "server" ? "Server command" : "Client command"}
              spellCheck={false}
            />
          </form>
        )}
      </section>
    </div>
  );
}
