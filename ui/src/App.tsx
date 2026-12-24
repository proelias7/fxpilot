import { ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Action, DaemonDown, DrawingEnded, Env, Mode, Player, Source, Proc, Status, Target, control, endDrawing, getLogs, getStatus, inTauri, joinSim, leaveSim, openDbEditor, reviveDaemon, sendCommand, setMode, sourcePlayer, startDrawing } from "./api";
import GameSlot from "./GameSlot";
import { Icon, IconName, Tool } from "./Icon";
import LogNote, { useExcerpt } from "./LogNote";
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

const kindOf = (source: Source): Kind => (source === "server" ? "server" : source.startsWith("nui") ? "nui" : "client");

/** O log de um jogador, pelo nome que o daemon usa: "client" e "nui" do 1, "client2" e "nui2" do 2. */
const sourceOf = (kind: Exclude<Kind, "server">, player: Player) => (player === 1 ? kind : `${kind}${player}`) as Source;

const CONSOLES = [
  { id: "client", label: "Client" },
  { id: "nui", label: "NUI" },
] as const;

function emptyLog(kind: Kind, player: Player, emulated: boolean) {
  if (kind === "server") return emulated ? "No lines yet from the emulated server." : "No lines yet. The full log shows up when fxpilot starts the server.";
  if (kind === "nui") return `No console messages. They show up once player ${player} is inside the server.`;
  return emulated ? `No lines. This log starts when player ${player} joins the emulator.` : "No lines. This log comes from the FiveM log file; open the game to start.";
}

const sorted = (players: Iterable<Player>) => [...new Set(players)].sort((a, b) => a - b);

// O jogador 2 é opcional: "Start all" e "Restart all" cuidam só do ambiente principal.
const MAIN = ["db", "server", "client"] as const;

const MAX_LINES = 3000;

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
  /** Clicar no nome mostra só ele no preview, ou volta a mostrar todos. */
  onExpand?: () => void;
  expanded?: boolean;
  /** Botões a mais, antes dos de iniciar e parar. */
  children?: ReactNode;
};

/** Uma linha da lateral: o estado está no ícone, e por extenso na dica. */
function ProcRow({ label, icon, player, state = "unknown", up, external, busy, startDisabled, removable, onExpand, expanded, onRun, children }: RowProps) {
  const action = (a: Action, disabled = busy) => {
    const removes = a === "stop" && removable;
    return (
      <Tool label={`${removes ? "Remove" : ACTION_LABEL[a]} ${label}`} disabled={disabled} onClick={() => onRun(a)}>
        <Icon name={removes ? "remove" : a} />
      </Tool>
    );
  };
  const id = (
    <>
      <span className="proc-icon">
        <Icon name={icon} />
      </span>
      <span className="proc-name">{label}</span>
      <span className="sr-only">{state}</span>
    </>
  );
  return (
    <li className="proc" data-up={up || undefined} data-external={external || undefined} data-player={player}>
      {onExpand ? (
        <button className="proc-id" aria-pressed={expanded} onClick={onExpand} title={`${label}: ${state}. ${expanded ? "Show all players" : "Click to expand it"}`}>
          {id}
        </button>
      ) : (
        <span className="proc-id" title={`${label}: ${state}`}>
          {id}
        </span>
      )}
      {children}
      {up && action("restart")}
      {up ? action("stop") : action("start", busy || state === "unknown" || !!startDisabled)}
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

  // Lateral recolhida: só os ícones, e o preview fica com o resto da largura.
  const [sideOpen, setSideOpen] = useState(() => localStorage.getItem("sideOpen") !== "0");
  const toggleSide = () => {
    localStorage.setItem("sideOpen", sideOpen ? "0" : "1");
    setSideOpen(!sideOpen);
  };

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

  const logRef = useRef<HTMLDivElement>(null);
  const { excerpt, selecting, clear: clearExcerpt } = useExcerpt(logRef);
  const marking = excerpt !== null;
  const [note, setNote] = useState("");
  // O jogador da tela em uso, que traz os logs dele. Só vale quando muda: voltar para a mesma tela não tira ninguém da
  // aba Server.
  const selected = useRef<Player | null>(null);
  const onSelect = useCallback((player: Player) => {
    if (selected.current === player) return;
    selected.current = player;
    setLastLogPlayer(player);
    setSource((old) => sourceOf(kindOf(old) === "nui" ? "nui" : "client", player));
  }, []);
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
  const mode: Mode = status?.mode ?? "emulator";
  // Um daemon de antes do nome novo diz "headless".
  const emulated = mode !== "game";
  const env: Env = emulated ? "sim" : "game";
  // O que estava digitado era para o outro: não pode sair no servidor de verdade por engano.
  useEffect(() => {
    setCommand("");
    selected.current = null;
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
  const shown = useMemo(
    () =>
      lines
        .map((raw, i) => ({ id: first + i, raw }))
        .filter(({ raw }) => {
          const plain = stripAnsi(raw);
          return (!onlyErrors || isError(plain)) && (!needle || plain.toLowerCase().includes(needle));
        }),
    [lines, first, onlyErrors, needle],
  );
  const errorCount = useMemo(() => lines.filter((l) => isError(stripAnsi(l))).length, [lines]);
  // Prontas à parte: arrastar uma divisória desenha a janela a cada quadro, e as linhas são as mesmas.
  const list = useMemo(() => shown.map(({ id, raw }) => <Line key={id} raw={raw} />), [shown]);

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
      listen<string>("action-failed", ({ payload }) => onNotice(payload, true)),
      listen<DrawingEnded>("draw-ended", ({ payload }) => {
        setDrawing(false);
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
  const openLog = (next: Exclude<Kind, "server">, player: Player) => {
    selected.current = player;
    setLastLogPlayer(player);
    setSource(sourceOf(next, player));
  };
  const expand = (player: Player | null) => {
    setExpanded(player);
    if (player) onSelect(player);
  };
  const simUp = known?.sim?.running ?? false;
  const inSim = (player: Player) => !!known && inside.includes(player);
  const allUp = !!known && MAIN.every((id) => known[id].running);
  const anyUp = !!known && PROCS.some(({ id }) => known[id]?.running);
  const everyUp = emulated ? inSim(1) : allUp;
  const isClientLog = kind === "client";

  const commandName = `${env === "sim" ? "emulated " : ""}${source === "server" ? "server" : "client"} command`.replace(/^./, (c) => c.toUpperCase());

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
    <div
      className="app"
      ref={appRef}
      data-dock={dock}
      data-collapsed={logsOpen ? undefined : ""}
      style={{ ["--size" as string]: `clamp(${limits.preview}px, ${split}%, calc(100% - ${limits.logs}px))` }}
    >
      {/* De quem é a janela toda: o modo à esquerda e, longe dele, o que age em tudo de uma vez. */}
      <header className="topbar">
        <Tool label={sideOpen ? "Collapse sidebar" : "Expand sidebar"} expanded={sideOpen} onClick={toggleSide}>
          <Icon name="sidebar" />
        </Tool>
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
        <div className="tools" role="group" aria-label="Everything">
          {busy ? (
            <Tool label="Please wait" disabled onClick={() => {}}>
              <span className="spinner" />
            </Tool>
          ) : everyUp ? (
            <Tool label="Restart all" disabled={!known} onClick={() => runAll("restart")}>
              <Icon name="restart" />
            </Tool>
          ) : (
            <button className="btn primary small" disabled={!known} onClick={() => runAll("start")} title="Start all" aria-label="Start all">
              <Icon name="start" />
              Start
            </button>
          )}
          <Tool label="Stop all" disabled={busy !== null || !(emulated ? simUp : anyUp)} onClick={() => runAll("stop")}>
            <Icon name="stop" />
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

      {/* Estados e preview do game de um lado da divisória; os logs do outro, embaixo ou numa das laterais. */}
      <div className="workspace" ref={workspaceRef}>
        <aside className="side" aria-label="Processes" data-collapsed={sideOpen ? undefined : ""}>
          <ul className="procs">
            {emulated ? (
              <>
                <ProcRow label="Server" icon="server" state={!known ? undefined : simUp ? "emulated" : "stopped"} up={simUp} busy={busy !== null} onRun={(a) => runSim("server", a)} />
                {roster.map((n) => (
                  <ProcRow
                    key={n}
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
                      {sideOpen && "Add player"}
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
                  <ProcRow key={id} label={label} icon={icon} player={player} state={state} up={p?.running ?? false} external={external} busy={busy !== null} startDisabled={waitsPlayer1} onRun={(a) => run(id, a)}>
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
          <button
            className="side-row draw"
            aria-label="Draw"
            aria-pressed={drawing}
            title="Draw: freeze the preview and draw on any player, to show the agent what you mean"
            disabled={!inTauri || !(emulated ? inside.length : player1Up || player2Up)}
            onClick={toggleDraw}
          >
            <Icon name="draw" />
            {sideOpen && "Draw"}
          </button>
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

      <section className="logs" aria-label="Logs" data-collapsed={logsOpen ? undefined : ""} data-dragging={dragging || undefined} data-player={kind === "server" ? undefined : logPlayer}>
        <div className="logs-bar" onPointerDown={onBarDown}>
          <span className="grip" title="Drag to move the logs to the left, right or bottom" aria-hidden="true" />
          <Tool label={logsOpen ? "Collapse logs" : "Expand logs"} expanded={logsOpen} onClick={toggleLogs}>
            <Icon name="chevron" />
          </Tool>
          <div className="tabs" role="tablist" aria-label="Log">
            <button role="tab" aria-selected={kind === "server"} className="tab" data-server="" onClick={() => setSource("server")}>
              Server
            </button>
            {logPlayers.map((n) => {
              const open = kind !== "server" && n === logPlayer;
              return (
                <div key={n} className="tab-group" role="presentation" data-player={n} data-open={open || undefined}>
                  <button role="tab" aria-selected={open} aria-label={`Player ${n}`} className="tab" onClick={() => openLog(kind === "nui" ? "nui" : "client", n)}>
                    <Icon name="player" />
                    <span className="tab-word">Player</span> {n}
                  </button>
                  {open &&
                    CONSOLES.map((c) => (
                      <button key={c.id} className="tab-console" aria-pressed={kind === c.id} aria-label={`${c.label} of player ${n}`} onClick={() => openLog(c.id, n)}>
                        {c.label}
                      </button>
                    ))}
                </div>
              );
            })}
          </div>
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
            <Tool label="Clear" hint="empty this list" disabled={!lines.length} onClick={clearLines}>
              <Icon name="clear" />
            </Tool>
          </div>
          <div className="seg docks" role="group" aria-label="Logs position">
            {DOCKS.map((d) => (
              <Tool key={d.id} label={d.label} pressed={dock === d.id} onClick={() => setDock(d.id)}>
                <Icon name={d.icon} />
              </Tool>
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
            <p className="log-empty">{lines.length ? "No lines match the filter." : emptyLog(kind, logPlayer, emulated)}</p>
          ) : (
            list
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
  );
}
