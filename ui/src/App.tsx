import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { Action, Source, Status, Target, control, controlGame, dockGame, getLogs, getStatus, inTauri, openDbEditor, sendCommand, undockGame } from "./api";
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
// Recorte (px CSS) no canto superior direito do game encaixado, onde aparece o botão "Control".
const NOTCH = 36;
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

  const [docked, setDocked] = useState(false);
  // O game fica encaixado por padrão; "Soltar game" desliga até o usuário encaixar de novo.
  const [wantDock, setWantDock] = useState(() => localStorage.getItem("wantDock") !== "0");
  const stageRef = useRef<HTMLDivElement>(null);
  // Canto superior direito do game dentro do palco, para posicionar o botão "Control".
  const [gameCorner, setGameCorner] = useState({ top: 0, right: 0 });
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
  }, [shown.length, follow, source]);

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
    setGameCorner({ top: top - r.top, right: r.right - (left + width) });
    const origin = await getCurrentWindow().innerPosition();
    const k = window.devicePixelRatio;
    await dockGame({ x: Math.round(origin.x + left * k), y: Math.round(origin.y + top * k), width: Math.round(width * k), height: Math.round(height * k) }, Math.round(NOTCH * k));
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
    return () => {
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

  // Com o game encaixado ele é só preview; "Controlar" entrega teclado e mouse até Ctrl+Alt ou a troca de janela.
  const [controlling, setControlling] = useState(false);
  useEffect(() => {
    if (!inTauri) return;
    const off = listen("control-ended", () => setControlling(false));
    return () => void off.then((f) => f());
  }, []);
  const takeControl = async () => {
    try {
      await controlGame();
      setControlling(true);
    } catch (err) {
      setNotice({ text: String(err), error: true });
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
    <div className="app">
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
      <div className="workspace">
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
          {/* Fica sob a janela do game, num recorte que o backend faz no canto dela (cut_notch). Ativo enquanto
              o usuário controla; clicar nele traz o foco de volta ao fxpilot e devolve o game ao modo preview. */}
          {docked && (
            <button
              className="game-control"
              style={{ top: gameCorner.top + 4, right: gameCorner.right + 4 }}
              data-active={controlling ? "" : undefined}
              onClick={controlling ? undefined : takeControl}
              title={controlling ? "Controlling the game. Click here or press Ctrl+Alt to give it back." : "Control the game with your keyboard and mouse"}
              aria-label={controlling ? "Release the game" : "Control the game"}
              aria-pressed={controlling}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 4.5h6a3.5 3.5 0 0 1 3.4 4.3l-.6 2.6a1.6 1.6 0 0 1-2.8.6L9.8 10.5H6.2L5 12a1.6 1.6 0 0 1-2.8-.6l-.6-2.6A3.5 3.5 0 0 1 5 4.5z" />
                <path d="M5 6.6v2M4 7.6h2" />
                <circle cx="10.8" cy="7.2" r=".5" fill="currentColor" />
                <circle cx="11.9" cy="8.4" r=".5" fill="currentColor" />
              </svg>
            </button>
          )}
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

      <section className="logs" aria-label="Logs">
        <div className="logs-bar">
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
        {source !== "nui" && (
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
