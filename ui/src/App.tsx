import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Action, DaemonDown, DrawingEnded, Env, FPS, Fps, Mode, Player, Source, Proc, Status, Target, control, endDrawing, getStatus, inTauri, joinSim, leaveSim, openDbEditor, reviveDaemon, setMode, startDrawing } from "./api";
import GameSlot from "./GameSlot";
import { Icon, IconName, Tool } from "./Icon";
import LogPane from "./LogPane";
import PerfPane, { usePerf } from "./PerfPane";
import ResourcesPane from "./ResourcesPane";
import Settings from "./Settings";
import SimSlot from "./SimSlot";
import Stage, { Divider } from "./Stage";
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

type PlayerLog = "client" | "nui";

/** O log de um jogador, pelo nome que o daemon usa: "client" e "nui" do 1, "client2" e "nui2" do 2. */
const sourceOf = (kind: PlayerLog, player: Player) => (player === 1 ? kind : `${kind}${player}`) as Source;

const CONSOLES = [
  { id: "client", label: "Client" },
  { id: "nui", label: "NUI" },
] as const;

const sorted = (players: Iterable<Player>) => [...new Set(players)].sort((a, b) => a - b);

// O jogador 2 é opcional: "Start all" e "Restart all" cuidam só do ambiente principal.
const MAIN = ["db", "server", "client"] as const;

/** De que lado do preview fica o painel de logs. */
type Dock = "bottom" | "left" | "right";
const DOCKS: { id: Dock; label: string; icon: IconName }[] = [
  { id: "left", label: "Logs on the left", icon: "dockLeft" },
  { id: "bottom", label: "Logs at the bottom", icon: "dockBottom" },
  { id: "right", label: "Logs on the right", icon: "dockRight" },
];

// Divisória entre o preview e os logs: tamanho do preview em % da janela, e o mínimo, em px, de cada lado. Embaixo
// conta a altura, com a barra da janela (48) e a divisória (8) do lado dos logs; na lateral, a largura.
const SPLITS = {
  bottom: { key: "split", initial: 58, preview: 150, logs: 206 },
  side: { key: "splitSide", initial: 62, preview: 340, logs: 290 },
};
type Edge = keyof typeof SPLITS;

// Margem da janela, em px (--gap em app.css): dos dois lados e embaixo.
const GAP = 8;

// Logs divididos: abaixo desta largura, em px, um lado fica sobre o outro; e o mínimo de cada um, na largura e na altura.
const STACK_BELOW = 720;
const HALF_MIN = { width: 260, height: 110 };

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
  // O limite de FPS das telas do emulador. Um valor salvo que não existe mais vira 60.
  const [fps, setFps] = useState<Fps>(() => FPS.find((n) => n === Number(localStorage.getItem("simFps"))) ?? 60);
  useEffect(() => localStorage.setItem("simFps", String(fps)), [fps]);
  // Sem as texturas, os mapas das resources carregam mais rápido no emulador: só a forma.
  const [textures, setTextures] = useState(() => localStorage.getItem("simTextures") !== "off");
  useEffect(() => localStorage.setItem("simTextures", textures ? "on" : "off"), [textures]);
  // Os jogadores do emulador com o som desligado. Fica lembrado, mesmo de quem sai e volta.
  const [settings, setSettings] = useState(false);
  const [muted, setMuted] = useState(() => ([1, 2, 3, 4] as Player[]).filter((n) => (localStorage.getItem("mutedPlayers") ?? "").includes(String(n))));
  useEffect(() => localStorage.setItem("mutedPlayers", muted.join()), [muted]);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  // Os logs à vista: os do servidor ou, de um jogador, os do client ou os da NUI.
  const [onServer, setOnServer] = useState(true);
  const [logPlayer, setLogPlayer] = useState<Player>(1);
  const [playerLog, setPlayerLog] = useState<PlayerLog>("client");
  // A aba de desempenho ou a das resources, no lugar do log. Escolher um jogador no preview não a fecha: ela é do servidor inteiro.
  const [report, setReport] = useState<"perf" | "resources" | null>(null);
  // Logs recolhidos: o palco do game ocupa a altura toda.
  const [logsOpen, setLogsOpen] = useState(() => localStorage.getItem("logsOpen") !== "0");
  const toggleLogs = () => {
    localStorage.setItem("logsOpen", logsOpen ? "0" : "1");
    setLogsOpen(!logsOpen);
  };

  // Logs divididos: o servidor de um lado e, do outro, o jogador da tela em uso.
  const [divided, setDivided] = useState(() => localStorage.getItem("logsDivided") === "1");
  const toggleDivided = () => {
    localStorage.setItem("logsDivided", divided ? "0" : "1");
    setDivided(!divided);
  };
  const [share, setShare] = useState(() => Number(localStorage.getItem("logsShare")) || 0.5);
  useEffect(() => localStorage.setItem("logsShare", String(share)), [share]);

  // O ícone da lateral com os botões à vista: um por vez.
  const [openRow, setOpenRow] = useState<string | null>(null);
  const row = (id: string) => ({ open: openRow === id, onToggle: () => setOpenRow((now) => (now === id ? null : id)) });

  const [dock, setDock] = useState<Dock>(() => DOCKS.find((d) => d.id === localStorage.getItem("logsDock"))?.id ?? "bottom");
  const edge: Edge = dock === "bottom" ? "bottom" : "side";
  const appRef = useRef<HTMLDivElement>(null);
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
    const total = sizeOf(appRef.current!) - (dock === "bottom" ? GAP : 2 * GAP);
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
      setDock(dockAt(appRef.current!.getBoundingClientRect(), from, { x: m.clientX, y: m.clientY }) ?? dock);
    };
    const end = () => {
      over.abort();
      setDragging(false);
    };
    // Na janela, e não na barra: um puxão rápido sai dela antes do primeiro movimento.
    window.addEventListener("pointermove", move, { signal: over.signal });
    for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, end, { signal: over.signal });
  };

  // O jogador da tela em uso, que traz os logs dele. Só vale quando muda: voltar para a mesma tela não tira ninguém da
  // aba Server.
  const selected = useRef<Player | null>(null);
  const onSelect = useCallback((player: Player) => {
    if (selected.current === player) return;
    selected.current = player;
    setLogPlayer(player);
    setOnServer(false);
  }, []);
  const openServer = () => {
    setReport(null);
    setOnServer(true);
    setPlayerLog("client");
  };
  const openLog = (next: PlayerLog, player: Player) => {
    setReport(null);
    selected.current = player;
    setLogPlayer(player);
    setPlayerLog(next);
    setOnServer(false);
  };

  // Lado a lado; num painel estreito, na lateral, um sobre o outro.
  const logsRef = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = logsRef.current!;
    const observer = new ResizeObserver(() => setNarrow(el.offsetWidth < STACK_BELOW));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const stacked = narrow && dock !== "bottom";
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
  useEffect(() => {
    selected.current = null;
    // O Game não tem os jogadores 3 e 4.
    if (env === "game") {
      setOnServer((old) => old || logPlayer > 2);
      setLogPlayer((old) => (old > 2 ? 1 : old));
    }
  }, [env]);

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
  const toggleDraw = () => void (drawing ? endDrawing({ sent: false, copied: false, sentTo: null, problem: null }) : startDrawing()).catch((e) => onNotice(String(e?.message ?? e), true));

  // O ícone Control e o desenho ficam em janelas próprias, por cima do game: o que têm a dizer aparece aqui.
  useEffect(() => {
    if (!inTauri) return;
    const off = [
      listen("draw-started", () => setDrawing(true)),
      listen<DrawingEnded>("draw-ended", ({ payload }) => {
        setDrawing(false);
        if (!payload.sent) return;
        if (payload.sentTo) return onNotice(`Sent to Claude: ${payload.sentTo}`, false);
        onNotice(
          payload.problem
            ? `Drawing saved, but it did not get into a Claude chat: ${payload.problem}. The agent can still read it with user_drawing.`
            : "Drawing saved. The agent can read it with user_drawing.",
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
  const logPlayers = sorted([1, ...(emulated ? inside : player2Up ? [2 as Player] : []), logPlayer]);
  const expand = (player: Player | null) => {
    setExpanded(player);
    if (player) onSelect(player);
  };
  const simUp = known?.sim?.running ?? false;
  // O que o botão do topo mostra e desfaz. Só o banco de pé não conta: em muito PC ele é um serviço que nunca para.
  const running = emulated ? simUp : !!known && PROCS.some(({ id }) => id !== "db" && known[id]?.running);
  const inSim = (player: Player) => !!known && inside.includes(player);
  const allUp = !!known && MAIN.every((id) => known[id].running);
  const anyUp = !!known && PROCS.some(({ id }) => known[id]?.running);
  const everyUp = emulated ? inSim(1) : allUp;
  // Recolhidos, sobra uma barra só.
  const sideBySide = divided && logsOpen;
  // O espaço dos dois lados juntos, sem o vão.
  const halves = () => {
    const el = logsRef.current;
    return Math.max(1, (el ? (stacked ? el.offsetHeight : el.offsetWidth) : 1) - GAP);
  };
  const showPerf = report === "perf" && emulated;
  const showResources = report === "resources";
  const [perf, rereadPerf] = usePerf(emulated && simUp && logsOpen, showPerf);
  const troubles = perf?.problems.filter(({ severity }) => severity !== "low").length ?? 0;
  const pane = { env, daemonRun, serverOwned: status?.server.owned ?? false, open: logsOpen, onBarDown, onNotice };
  const handle = (
    <>
      <span className="grip" title="Drag to move the logs to the left, right or bottom" aria-hidden="true" />
      <Tool label={logsOpen ? "Collapse logs" : "Expand logs"} expanded={logsOpen} onClick={toggleLogs}>
        <Icon name="chevron" />
      </Tool>
    </>
  );

  // A barra do painel, com as abas: a mesma no log e no desempenho.
  const lead = (
    <>
      {!sideBySide && handle}
      <div className="tabs" role="tablist" aria-label="Log">
        {!sideBySide && (
          <button role="tab" aria-selected={onServer && !showPerf && !showResources} className="tab" data-server="" onClick={openServer}>
            Server
          </button>
        )}
        <button role="tab" aria-selected={showResources} className="tab" data-report="" aria-label="Resources" title="Resources: start, stop and restart each one" onClick={() => setReport("resources")}>
          <Icon name="box" />
          Resources
        </button>
        {emulated && (
          <button
            role="tab"
            aria-selected={showPerf}
            className="tab"
            data-report=""
            title={`Resmon: ${troubles ? `${troubles} ${troubles === 1 ? "problem" : "problems"} in the scripts` : "scripts that cost too much, and where"}`}
            onClick={() => setReport("perf")}
          >
            <Icon name="pulse" />
            Resmon
            {troubles > 0 && <span className="tab-count">{troubles}</span>}
          </button>
        )}
        {logPlayers.map((n) => {
          const open = !showPerf && !showResources && (sideBySide || !onServer) && n === logPlayer;
          return (
            <div key={n} className="tab-group" role="presentation" data-player={n} data-open={open || undefined}>
              <button role="tab" aria-selected={open} aria-label={`Player ${n}`} className="tab" onClick={() => openLog(playerLog, n)}>
                <Icon name="player" />
                <span className="tab-word">Player</span> {n}
              </button>
              {open &&
                CONSOLES.map((c) => (
                  <button key={c.id} className="tab-console" aria-pressed={playerLog === c.id} aria-label={`${c.label} of player ${n}`} onClick={() => openLog(c.id, n)}>
                    {c.label}
                  </button>
                ))}
            </div>
          );
        })}
      </div>
    </>
  );
  const trail = (
    <>
      <Tool label="Split logs" hint="the server on one side, the selected player on the other" pressed={divided} onClick={toggleDivided}>
        <Icon name="columns" />
      </Tool>
      <div className="seg docks" role="group" aria-label="Logs position">
        {DOCKS.map((d) => (
          <Tool key={d.id} label={d.label} pressed={dock === d.id} onClick={() => setDock(d.id)}>
            <Icon name={d.icon} />
          </Tool>
        ))}
      </div>
    </>
  );

  // Uma linha do modo Game: o banco e o servidor na barra da janela, os FiveM na lateral.
  const procRow = ({ id, label, icon, player }: (typeof PROCS)[number]) => {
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
  };

  return (
    <div
      className="app"
      ref={appRef}
      data-dock={dock}
      data-collapsed={logsOpen ? undefined : ""}
      style={{ ["--size" as string]: `clamp(${limits.preview}px, ${split}%, calc(100% - ${limits.logs}px))` }}
    >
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
        <Tool label="Settings" hint="what applies to every player, like the FPS limit" pressed={settings} onClick={() => setSettings(!settings)}>
          <Icon name="settings" />
        </Tool>
        <div className="run" role="group" aria-label="Server and everything">
          <ul className="run-procs" aria-label="Server">
            {emulated ? (
              <ProcRow {...row("sim")} label="Server" icon="server" state={!known ? undefined : simUp ? "emulated" : "stopped"} up={simUp} busy={busy !== null} onRun={(a) => runSim("server", a)} />
            ) : (
              PROCS.filter((p) => !p.player).map(procRow)
            )}
          </ul>
          {/* Um botão só: parado, inicia; rodando, para. O segundo clique de um clique duplo não desfaz o primeiro. */}
          <button
            className="play"
            aria-label={running ? "Stop all" : "Start all"}
            aria-busy={busy !== null || undefined}
            title={busy ? "Please wait" : !running ? "Start all" : everyUp ? "Stop all" : "Stop all. To start what is missing, use its own icon"}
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

      {settings && <Settings fps={fps} onFps={setFps} textures={textures} onTextures={setTextures} onClose={() => setSettings(false)} />}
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

      {/* Estados e preview do game de um lado da divisória; os logs do outro, embaixo ou numa das laterais. */}
      <div className="workspace" ref={workspaceRef}>
        <aside className="side" aria-label="Players">
          <ul className="procs">
            {emulated ? (
              <>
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
                    onExpand={onStage.length > 1 && onStage.includes(n) ? () => expand(full === n ? null : n) : undefined}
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
              PROCS.filter((p) => p.player).map(procRow)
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
                      onExpand={expand}
                      fps={fps}
                      textures={textures}
                      muted={muted.includes(n)}
                      onMute={(on) => setMuted((all) => (on ? [...all, n] : all.filter((m) => m !== n)))}
                      onSelect={onSelect}
                      onNotice={onNotice}
                    />
                  ),
                }))
              : [
                  { id: 1, node: <GameSlot player={1} client={status?.client} named={showPlayer2} startDisabled={busy !== null || !known} onStart={() => run("client", "start")} onSelect={onSelect} onNotice={onNotice} /> },
                  ...(showPlayer2 ? [{ id: 2, node: <GameSlot player={2} client={status?.client2} named startDisabled onStart={() => {}} onSelect={onSelect} onNotice={onNotice} /> }] : []),
                ]
          }
        />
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

      <section className="logs" aria-label="Logs" ref={logsRef} data-collapsed={logsOpen ? undefined : ""} data-dragging={dragging || undefined} data-stacked={stacked || undefined}>
        {sideBySide && (
          <LogPane
            key="server"
            {...pane}
            source="server"
            size={share}
            lead={
              <>
                {handle}
                <span className="tab" data-server="" data-title="">
                  Server
                </span>
              </>
            }
          />
        )}
        {sideBySide && (
          <Divider
            key="divider"
            label="Resize the two logs"
            stacked={stacked}
            size={share * halves()}
            share={share}
            onResize={(px) => {
              const least = Math.min(0.5, HALF_MIN[stacked ? "height" : "width"] / halves());
              setShare(Math.min(1 - least, Math.max(least, px / halves())));
            }}
            onReset={() => setShare(0.5)}
          />
        )}
        {showPerf ? (
          <PerfPane key="perf" perf={perf} up={simUp} open={logsOpen} size={sideBySide ? 1 - share : 1} lead={lead} trail={trail} onBarDown={onBarDown} onNotice={onNotice} onReset={rereadPerf} />
        ) : showResources ? (
          <ResourcesPane key="resources" env={env} up={emulated ? simUp : (known?.server.running ?? false)} perf={emulated ? perf : null} open={logsOpen} size={sideBySide ? 1 - share : 1} lead={lead} trail={trail} onBarDown={onBarDown} onNotice={onNotice} />
        ) : (
          <LogPane key="log" {...pane} source={onServer && !sideBySide ? "server" : sourceOf(playerLog, logPlayer)} size={sideBySide ? 1 - share : 1} lead={lead} trail={trail} />
        )}
      </section>
    </div>
  );
}
