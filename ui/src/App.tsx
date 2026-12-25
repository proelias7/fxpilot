import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Action, DaemonDown, DrawingEnded, Env, Mode, Player, Source, Proc, Status, Target, control, endDrawing, getLogs, getStatus, inTauri, joinSim, leaveSim, openDbEditor, reviveDaemon, sendCommand, setMode, sourcePlayer, startDrawing } from "./api";
import GameSlot from "./GameSlot";
import { Icon, IconName, Tool } from "./Icon";
import SimSlot from "./SimSlot";
import Stage from "./Stage";
import { parseAnsi, stripAnsi } from "./ansi";
import UpdateBar from "./Update";

const PROCS: { id: Proc; label: string; icon: IconName; player?: Player }[] = [
  { id: "db", label: "Database", icon: "database" },
  { id: "server", label: "Server", icon: "server" },
  { id: "client", label: "FiveM", icon: "game", player: 1 },
  { id: "client2", label: "FiveM 2", icon: "game", player: 2 },
];

const MODES: { id: Mode; label: string; icon: IconName; title: string }[] = [
  { id: "emulator", label: "Emulator", icon: "emulator", title: "An emulated server runs your scripts, without FiveM" },
  { id: "game", label: "Game", icon: "game", title: "The real database, server and FiveM" },
];

type Kind = "server" | "client" | "nui";

const KINDS: { id: Kind; label: string }[] = [
  { id: "server", label: "Server" },
  { id: "client", label: "Client" },
  { id: "nui", label: "NUI" },
];

const kindOf = (source: Source): Kind => (source === "server" ? "server" : source.startsWith("nui") ? "nui" : "client");

function emptyLog(kind: Kind, player: Player, emulated: boolean) {
  if (kind === "server") return emulated ? "No lines yet from the emulated server." : "No lines yet. The full log shows up when fxpilot starts the server.";
  if (kind === "nui") return `No console messages. They show up once player ${player} is inside the server.`;
  return emulated ? `No lines. This log starts when player ${player} joins the emulator.` : "No lines. This log comes from the FiveM log file; open the game to start.";
}

const sorted = (players: Iterable<Player>) => [...new Set(players)].sort((a, b) => a - b);

// O jogador 2 é opcional: "Start all" e "Restart all" cuidam só do ambiente principal.
const MAIN = ["db", "server", "client"] as const;

const MAX_LINES = 3000;

// Divisória entre o preview e o console: altura da parte de cima em % da janela e mínimo, em px, de cada lado.
const SPLIT_DEFAULT = 58;
const SPLIT_MIN_PX = 150;

const isError = (line: string) => /error|exception|traceback|failed/i.test(line);
const isWarning = (line: string) => /\bwarn(ing)?\b/i.test(line);

// "[script:vrp]" no começo da linha: a cor dele é a da resource, não a da mensagem.
const PREFIX = /^\s*\[[^\]]*\]$/;
// Desenho em blocos e molduras (os banners dos scripts): só fecha sem espaço entre as linhas.
const ART = /[\u2500-\u259f]/;

// "14:12:52 resto": o horário vem do daemon, só no log do servidor iniciado pelo fxpilot.
const TIME = /^(\d\d:\d\d:\d\d) /;

function Line({ raw }: { raw: string }) {
  const time = TIME.exec(raw)?.[1];
  const body = time ? raw.slice(9) : raw;
  const parts = parseAnsi(body);
  // A linha que já tem cor própria fica como o script a escreveu.
  const plain = parts.every((s) => !s.color || PREFIX.test(s.text));
  const tone = !plain ? undefined : isError(body) ? "error" : isWarning(body) ? "warning" : undefined;
  return (
    <div className="line" data-tone={tone} data-art={ART.test(body) || undefined}>
      {time && <span className="time">{time} </span>}
      {parts.map((s, i) => (
        <span key={i} style={{ color: s.color, fontWeight: s.bold ? 600 : undefined }}>
          {s.text}
        </span>
      ))}
    </div>
  );
}

const ACTION_LABEL: Record<Action, string> = { start: "Start", stop: "Stop", restart: "Restart" };

type RowProps = {
  label: string;
  icon: IconName;
  player?: Player;
  /** Sem ele, o daemon ainda não disse nada. */
  state?: string;
  up: boolean;
  /** Iniciado por fora do fxpilot: o ponto de estado fica vazado. */
  external?: boolean;
  busy: boolean;
  startDisabled?: boolean;
  onRun: (action: Action) => void;
  /** Jogador criado no emulador: ao sair, sai também da lista. */
  removable?: boolean;
  /** Os botões da linha estão à vista, embaixo do ícone. */
  open: boolean;
  onToggle: () => void;
  /** Mostra só ele no preview, ou volta a mostrar todos. */
  onExpand?: () => void;
  expanded?: boolean;
  /** Botões a mais, antes dos de iniciar e parar. */
  children?: ReactNode;
};

/** Um ícone da lateral: o estado está nele, e por extenso na dica. Os botões abrem embaixo, na própria coluna: por cima
    do preview, a janela encaixada nele os cobriria. */
function ProcRow({ label, icon, player, state = "unknown", up, external, busy, startDisabled, removable, open, onToggle, onExpand, expanded, onRun, children }: RowProps) {
  const rowRef = useRef<HTMLLIElement>(null);
  // Numa lateral baixa, os botões podem abrir fora da vista.
  useEffect(() => {
    if (open) rowRef.current!.scrollIntoView({ block: "nearest" });
  }, [open]);
  const action = (a: Action, disabled = busy) => {
    const removes = a === "stop" && removable;
    return (
      <Tool label={`${removes ? "Remove" : ACTION_LABEL[a]} ${label}`} disabled={disabled} onClick={() => onRun(a)}>
        <Icon name={removes ? "remove" : a} />
      </Tool>
    );
  };
  return (
    <li
      ref={rowRef}
      className="proc"
      data-up={up || undefined}
      data-external={external || undefined}
      data-player={player}
      data-full={expanded || undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        rowRef.current!.querySelector("button")!.focus();
        onToggle();
      }}
    >
      <button className="proc-id" aria-expanded={open} aria-label={`${label}: ${state}`} title={`${label}: ${state}. Click to ${open ? "hide" : "show"} its buttons`} onClick={onToggle}>
        <span className="proc-icon">
          <Icon name={icon} />
        </span>
      </button>
      {open && (
        <div className="proc-tools" role="group" aria-label={label}>
          {children}
          {onExpand && (
            <Tool label={expanded ? "Show all players" : `Expand ${label}`} onClick={onExpand}>
              <Icon name={expanded ? "shrink" : "expand"} />
            </Tool>
          )}
          {up && action("restart")}
          {up ? action("stop") : action("start", busy || state === "unknown" || !!startDisabled)}
        </div>
      )}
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
  // Quem está entrando no emulador agora: já tem lugar na lateral e no palco.
  const [entering, setEntering] = useState<Player[]>([]);
  // O jogador do emulador que ocupa o preview inteiro. Quem fica fora do palco quase não desenha, mas os scripts dele seguem rodando.
  const [expanded, setExpanded] = useState(() => (Number(localStorage.getItem("expandedPlayer")) || null) as Player | null);
  useEffect(() => localStorage.setItem("expandedPlayer", String(expanded ?? "")), [expanded]);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const [source, setSource] = useState<Source>("server");
  // No log do servidor, o jogador escolhido antes segue marcado para a volta.
  const [lastLogPlayer, setLastLogPlayer] = useState<Player>(1);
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

  // O ícone da lateral com os botões à vista: um por vez.
  const [openRow, setOpenRow] = useState<string | null>(null);
  const row = (id: string) => ({ open: openRow === id, onToggle: () => setOpenRow((now) => (now === id ? null : id)) });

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

  const logRef = useRef<HTMLDivElement>(null);
  // Marca a rolagem feita pelo código, para o onScroll não a confundir com a do usuário.
  const autoScroll = useRef(false);

  // Muda quando o daemon volta depois de cair: o log dele recomeça do zero e o cursor antigo não serve.
  const [daemonRun, setDaemonRun] = useState(0);
  // Quantas ações já acabaram: a consulta pedida antes do fim de uma traz o estado de antes dela.
  const settled = useRef(0);

  // Estado dos processos.
  useEffect(() => {
    let live = true;
    let timer = 0;
    let misses = 0;
    // Uma consulta por vez: empilhadas, tomariam as conexões que o navegador abre com o daemon.
    const tick = async () => {
      const asked = settled.current;
      await getStatus()
        .then((s) => {
          if (!live) return;
          if (misses >= MISSES_OFFLINE) {
            setDaemonRun((n) => n + 1);
            setNotice({ text: "The fxpilot daemon had stopped and is running again. Start whatever shows as stopped.", error: false });
          }
          misses = 0;
          if (asked === settled.current) setStatus(s);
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
  const mode: Mode = status?.mode ?? "emulator";
  // Um daemon de antes do nome novo diz "headless".
  const emulated = mode !== "game";
  const env: Env = emulated ? "sim" : "game";
  // O que estava digitado era para o outro: não pode sair no servidor de verdade por engano.
  useEffect(() => {
    setCommand("");
    // O Game não tem os jogadores 3 e 4.
    if (env === "game") {
      setSource((old) => (sourcePlayer(old) > 2 ? "server" : old));
      setLastLogPlayer(1);
    }
  }, [env]);

  // Logs da aba ativa, lidos de forma incremental pelo cursor.
  useEffect(() => {
    let live = true;
    let timer = 0;
    let cursor: number | undefined;
    setLines([]);
    setFollow(true);
    const tick = async () => {
      try {
        const page = await getLogs(env, source, cursor);
        if (!live) return;
        // O simulador reiniciou e conta do zero: relê desde o começo.
        const restarted = cursor !== undefined && page.cursor < cursor;
        cursor = restarted ? undefined : page.cursor;
        if (page.lines.length) setLines((old) => [...old, ...page.lines].slice(-MAX_LINES));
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
  }, [env, source, daemonRun]);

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
    setStarting2(target === "client2" && action !== "stop");
    setNotice(null);
    try {
      const r = await control(target, action);
      setStatus((old) => ({ ...old, ...r.status }) as Status);
      setNotice({ text: r.done.join(" · "), error: false });
    } catch (e) {
      setNotice({ text: String((e as Error).message ?? e), error: true });
    } finally {
      settled.current++;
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

  // Emulator: o servidor emulado e os jogadores dentro dele. "Start all" põe só o jogador 1; "Restart all" traz de volta quem estava.
  const runSim = async (what: "server" | Player | "all", action: Action) => {
    const player = typeof what === "number" ? what : undefined;
    const joins = action === "stop" || what === "server" ? [] : player ? [player] : sorted([1, ...(action === "restart" ? inside : [])]);
    setBusy("sim");
    setNotice(null);
    setEntering(joins);
    try {
      if (!player && action !== "start") await control("sim", "stop");
      if (player && action !== "start") await leaveSim(player);
      if (what === "server" && action !== "stop") await control("sim", "start");
      // Quem entra aparece junto com os outros.
      if (player && action === "start") setExpanded(null);
      for (const n of joins) await joinSim(n);
      setStatus(await getStatus());
    } catch (e) {
      setNotice({ text: String((e as Error).message ?? e), error: true });
    } finally {
      settled.current++;
      setEntering([]);
      setBusy(null);
    }
  };

  const runAll = (action: Action) => (emulated ? runSim : run)("all", action);

  const openEditor = async () => {
    setNotice(null);
    try {
      setNotice({ text: (await openDbEditor()).done.join(" · "), error: false });
    } catch (e) {
      setNotice({ text: String((e as Error).message ?? e), error: true });
    }
  };

  const onNotice = useCallback((text: string, error: boolean) => setNotice({ text, error }), []);

  const [drawing, setDrawing] = useState(false);
  const toggleDraw = () => void (drawing ? endDrawing({ sent: false, copied: false, sentTo: null }) : startDrawing()).catch((e) => onNotice(String(e?.message ?? e), true));

  // O ícone Control e o desenho ficam em janelas próprias, por cima do game: o que têm a dizer aparece aqui.
  useEffect(() => {
    if (!inTauri) return;
    const off = [
      listen("draw-started", () => setDrawing(true)),
      listen<string>("action-failed", ({ payload }) => onNotice(payload, true)),
      listen<DrawingEnded>("draw-ended", ({ payload }) => {
        setDrawing(false);
        if (!payload.sent) return;
        if (payload.sentTo) return onNotice(`Sent to Claude: ${payload.sentTo}`, false);
        onNotice(
          `Drawing saved, but no open Claude conversation picked it up. Tell the agent to look at it${payload.copied ? ", or paste it in the chat: it is on your clipboard" : ""}.`,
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
  const inside = status?.sim?.players ?? [];
  // Na lateral, o jogador 1 e quem mais foi criado; no palco, só quem está dentro ou entrando.
  const roster = sorted([1, ...inside, ...entering]);
  const inStage = sorted([...inside, ...entering]);
  const onStage = inStage.length ? inStage : ([1] as Player[]);
  const full = expanded !== null && onStage.length > 1 && onStage.includes(expanded) ? expanded : null;
  const free = ([2, 3, 4] as const).find((n) => n <= (status?.sim?.max_players ?? 2) && !roster.includes(n));
  // De quem são os logs à vista: quem está dentro, mais o dono da aba aberta.
  const kind = kindOf(source);
  const logPlayer = kind === "server" ? lastLogPlayer : sourcePlayer(source);
  const logPlayers = sorted([1, ...(emulated ? inside : player2Up ? [2 as Player] : []), logPlayer]);
  const openLog = (next: Kind, player: Player) => {
    setLastLogPlayer(player);
    setSource(next === "server" ? "server" : player === 1 ? next : (`${next}${player}` as Source));
  };
  const simUp = known?.sim?.running ?? false;
  // O que o botão do topo mostra e desfaz. Só o banco de pé não conta: em muito PC ele é um serviço que nunca para.
  const running = emulated ? simUp : !!known && PROCS.some(({ id }) => id !== "db" && known[id]?.running);
  const inSim = (player: Player) => !!known && inside.includes(player);
  const allUp = !!known && MAIN.every((id) => known[id].running);
  const anyUp = !!known && PROCS.some(({ id }) => known[id]?.running);
  const everyUp = emulated ? inSim(1) : allUp;
  const isClientLog = kind === "client";

  const commandName = `${env === "sim" ? "emulated " : ""}${source === "server" ? "server" : "client"} command`.replace(/^./, (c) => c.toUpperCase());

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
      if (isClientLog) setLines((old) => [...old, `> ${text}`]);
      else if (output && (env === "sim" || !status?.server.owned)) setLines((old) => [...old, `> ${text}`, ...output.split("\n")]);
    } catch (err) {
      setNotice({ text: String((err as Error).message ?? err), error: true });
    }
  };

  return (
    <div className="app" ref={appRef}>
      {/* De quem é a janela toda: o modo à esquerda e, longe dele, o que age em tudo de uma vez. */}
      <header className="topbar">
        <div className="modes" role="group" aria-label="Mode">
          {MODES.map((m) => {
            // O que ficou rodando no outro modo não pode sumir de vista.
            const left = m.id !== mode && (m.id === "game" ? anyUp : simUp);
            return (
              <button key={m.id} aria-pressed={mode === m.id} aria-label={left ? `${m.label}, still running` : m.label} disabled={!known} onClick={() => switchMode(m.id)} title={`${m.title}${left ? ". Still running" : ""}`}>
                <Icon name={m.icon} />
                {m.label}
                {left && <span className="dot" />}
              </button>
            );
          })}
        </div>
        <button
          className="draw"
          aria-pressed={drawing}
          title="Draw: freeze the preview and draw on any player, to show the agent what you mean"
          disabled={!inTauri || !(emulated ? inside.length : player1Up || player2Up)}
          onClick={toggleDraw}
        >
          <Icon name="draw" />
          Draw
        </button>
        <div className="tools" role="group" aria-label="Everything">
          {/* Um botão só: parado, inicia; rodando, para. O segundo clique de um clique duplo não desfaz o primeiro. */}
          <button
            className="play"
            aria-label={running ? "Stop all" : "Start all"}
            aria-busy={busy !== null || undefined}
            title={busy ? "Please wait" : !running ? "Start all" : everyUp ? "Stop all" : "Stop all. To start what is missing, use the sidebar"}
            disabled={!known}
            onClick={(e) => !busy && e.detail < 2 && runAll(running ? "stop" : "start")}
          >
            {busy ? <span className="spinner" /> : <Icon name={running ? "pause" : "start"} />}
          </button>
          <Tool label="Restart all" disabled={busy !== null || !(emulated ? simUp : anyUp)} onClick={() => runAll("restart")}>
            <Icon name="restart" />
          </Tool>
        </div>
      </header>

      <UpdateBar status={status} />
      {(offline || notice) && (
        <p className="notice" data-error={offline || notice?.error ? "" : undefined} role="status">
          {offline ? `No response from the fxpilot daemon: ${offline}` : notice!.text}
          {offline ? (
            <button className="link" onClick={reviveDaemon}>
              Start it again
            </button>
          ) : (
            <Tool label="Close" onClick={() => setNotice(null)}>
              <Icon name="remove" />
            </Tool>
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
            {emulated ? (
              <>
                <ProcRow {...row("sim")} label="Server" icon="server" state={!known ? undefined : simUp ? "emulated" : "stopped"} up={simUp} busy={busy !== null} onRun={(a) => runSim("server", a)} />
                {roster.map((n) => (
                  <ProcRow
                    key={n}
                    {...row(`player${n}`)}
                    label={`Player ${n}`}
                    icon="player"
                    player={n}
                    state={!known ? undefined : inSim(n) ? "inside" : entering.includes(n) ? "joining" : "stopped"}
                    up={inSim(n)}
                    removable={n > 1}
                    busy={busy !== null}
                    onRun={(a) => runSim(n, a)}
                    onExpand={onStage.length > 1 && onStage.includes(n) ? () => setExpanded(full === n ? null : n) : undefined}
                    expanded={full === n}
                  />
                ))}
                {free && (
                  <li>
                    <button className="side-row" disabled={busy !== null || !known} onClick={() => runSim(free, "start")} title="Add player: a new account joins the emulator" aria-label="Add player">
                      <Icon name="add" />
                    </button>
                  </li>
                )}
              </>
            ) : (
              PROCS.map(({ id, label, icon, player }) => {
                const p = known?.[id];
                // O FiveM é sempre aberto pelo shell do Windows: "external" ali não diria nada.
                const external = !!p?.running && !p.owned && ["db", "server"].includes(id);
                const state = p && (!p.running ? "stopped" : external ? "running, started outside fxpilot" : "running");
                // O segundo FiveM só ganha a própria porta do DevTools se o primeiro já estiver aberto.
                const waitsPlayer1 = id === "client2" && !player1Up;
                return (
                  <ProcRow key={id} {...row(id)} label={label} icon={icon} player={player} state={state} up={p?.running ?? false} external={external} busy={busy !== null} startDisabled={waitsPlayer1} onRun={(a) => run(id, a)}>
                    {id === "db" && p?.running && (
                      <Tool label="Open database" hint="HeidiSQL, already connected to the server database" onClick={openEditor}>
                        <Icon name="table" />
                      </Tool>
                    )}
                  </ProcRow>
                );
              })
            )}
          </ul>
        </aside>

        <Stage
          slots={
            emulated
              ? (full ? [full] : onStage).map((n, i) => ({
                  id: n,
                  node: (
                    <SimSlot
                      player={n}
                      up={status?.sim?.running ?? false}
                      entering={entering.includes(n)}
                      first={i === 0}
                      players={onStage}
                      expanded={full === n}
                      onExpand={setExpanded}
                      onNotice={onNotice}
                    />
                  ),
                }))
              : [
                  { id: 1, node: <GameSlot player={1} client={status?.client} named={showPlayer2} startDisabled={busy !== null || !known} onStart={() => run("client", "start")} onNotice={onNotice} /> },
                  ...(showPlayer2 ? [{ id: 2, node: <GameSlot player={2} client={status?.client2} named startDisabled onStart={() => {}} onNotice={onNotice} /> }] : []),
                ]
          }
        />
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
          <Tool label={logsOpen ? "Collapse logs" : "Expand logs"} expanded={logsOpen} onClick={toggleLogs}>
            <Icon name="chevron" />
          </Tool>
          <div className="tabs" role="tablist" aria-label="Log">
            {KINDS.map((k) => (
              <button key={k.id} role="tab" aria-selected={kind === k.id} className="tab" onClick={() => openLog(k.id, logPlayer)}>
                {k.label}
              </button>
            ))}
          </div>
          {logPlayers.length > 1 && (
            <div className="log-players" role="group" aria-label="Player of the log" data-idle={kind === "server" || undefined}>
              {logPlayers.map((n) => (
                <button key={n} data-player={n} aria-pressed={kind !== "server" && n === logPlayer} aria-label={`Player ${n}`} title={`${kind === "nui" ? "NUI" : "Client"} log of player ${n}`} onClick={() => openLog(kind === "server" ? "client" : kind, n)}>
                  {n}
                </button>
              ))}
            </div>
          )}
          <label className="filter">
            <Icon name="search" />
            <input type="search" placeholder="Filter" aria-label="Filter lines" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </label>
          <div className="tools">
            <Tool label="Errors only" hint={errorCount ? `${errorCount} so far` : "none so far"} pressed={onlyErrors} onClick={() => setOnlyErrors(!onlyErrors)}>
              <span className="errors" data-any={errorCount > 0 || undefined}>
                <Icon name="error" />
                {errorCount > 0 && errorCount}
              </span>
            </Tool>
            <Tool label="Follow" hint="stay on the newest line" pressed={follow} onClick={() => setFollow(!follow)}>
              <Icon name="follow" />
            </Tool>
            <Tool label="Clear" hint="empty this list" disabled={!lines.length} onClick={() => setLines([])}>
              <Icon name="clear" />
            </Tool>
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
            <p className="log-empty">{lines.length ? "No lines match the filter." : emptyLog(kind, logPlayer, emulated)}</p>
          ) : (
            shown.map((line, i) => <Line key={i} raw={line} />)
          )}
        </div>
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
  );
}
