import { ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Env, Player, Source, getLogs, sendCommand, sourcePlayer } from "./api";
import { Icon, Tool } from "./Icon";
import LogNote, { useExcerpt } from "./LogNote";
import { parseAnsi, stripAnsi } from "./ansi";

type Kind = "server" | "client" | "nui";
const kindOf = (source: Source): Kind => (source === "server" ? "server" : source.startsWith("nui") ? "nui" : "client");

function emptyLog(kind: Kind, player: Player, emulated: boolean) {
  if (kind === "server") return emulated ? "No lines yet from the emulated server." : "No lines yet. The full log shows up when fxpilot starts the server.";
  if (kind === "nui") return `No console messages. They show up once player ${player} is inside the server.`;
  return emulated ? `No lines. This log starts when player ${player} joins the emulator.` : "No lines. This log comes from the FiveM log file; open the game to start.";
}

const MAX_LINES = 3000;
// As linhas vão em blocos, e o navegador pula os que estão fora de vista (.lines em app.css). A altura, em px, é a de uma
// linha sem quebra: vale até o bloco aparecer pela primeira vez.
const BLOCK = 50;
const LINE_HEIGHT = 18.6;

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

type Props = {
  source: Source;
  env: Env;
  /** Muda quando o daemon volta depois de cair: o log recomeça. */
  daemonRun: number;
  /** O servidor de verdade foi iniciado pelo fxpilot: a saída dos comandos já vem no log. */
  serverOwned: boolean;
  /** Falso com os logs recolhidos: fica só a barra. */
  open: boolean;
  /** A parte dele no painel dividido. */
  size: number;
  /** O começo da barra: de quem é o log, ou as abas. */
  lead: ReactNode;
  /** O fim da barra. */
  trail?: ReactNode;
  onBarDown: (e: React.PointerEvent) => void;
  onNotice: (text: string, error: boolean) => void;
};

/** Um log com a barra dele (filtro, só erros, seguir e limpar) e o campo de comando. */
export default function LogPane({ source, env, daemonRun, serverOwned, open, size, lead, trail, onBarDown, onNotice }: Props) {
  const kind = kindOf(source);
  const player = sourcePlayer(source);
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

  const logRef = useRef<HTMLDivElement>(null);
  const { excerpt, selecting, clear: clearExcerpt } = useExcerpt(logRef);
  const marking = excerpt !== null;
  const [note, setNote] = useState("");
  // Quando a pessoa mexeu no log por último (Infinity com o botão do mouse apertado). O log também rola sozinho, ao
  // seguir o fim ou mudar de tamanho, e só a rolagem dela o solta do fim.
  const touched = useRef(0);
  const touch = () => void (touched.current = performance.now());

  // O que estava digitado era para o outro modo: não pode sair no servidor de verdade por engano.
  useEffect(() => setCommand(""), [env]);

  // O log, lido de forma incremental pelo cursor.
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
  // Fechado e seguindo o fim, ninguém vê as linhas nem o lugar delas: até 3000 a menos na página.
  const idle = !open && follow && !marking;
  // Prontas à parte: arrastar uma divisória desenha a janela a cada quadro, e as linhas são as mesmas.
  const list = useMemo(() => {
    if (idle) return null;
    const blocks = new Map<number, typeof shown>();
    for (const row of shown) {
      const key = Math.floor(row.id / BLOCK);
      const rows = blocks.get(key);
      if (rows) rows.push(row);
      else blocks.set(key, [row]);
    }
    return [...blocks].map(([key, rows]) => (
      <div key={key} className="lines" style={{ containIntrinsicSize: `auto ${rows.length * LINE_HEIGHT}px` }}>
        {rows.map(({ id, raw }) => (
          <Line key={id} raw={raw} />
        ))}
      </div>
    ));
  }, [shown, idle]);

  useLayoutEffect(() => {
    // Com um trecho selecionado, rolar o tiraria de vista.
    if (!follow || marking) return;
    const el = logRef.current!;
    const toEnd = () => void (el.scrollTop = el.scrollHeight);
    toEnd();
    // Noutra largura as linhas quebram em outro lugar, e o fim do log muda.
    const observer = new ResizeObserver(toEnd);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown[shown.length - 1]?.id, shown.length, follow, source, marking, idle]);

  const commandName = `${env === "sim" ? "emulated " : ""}${kind} command`.replace(/^./, (c) => c.toUpperCase());

  const submitCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = command.trim();
    if (!text) return;
    setCommand("");
    try {
      const { output } = await sendCommand(text, env, source);
      // O client não devolve saída: o eco marca onde o comando entrou no log.
      // Com o servidor iniciado por fora não há log ao vivo: mostra a resposta aqui.
      if (kind === "client") append([`> ${text}`]);
      else if (output && (env === "sim" || !serverOwned)) append([`> ${text}`, ...output.split("\n")]);
    } catch (err) {
      onNotice(String((err as Error).message ?? err), true);
    }
  };

  return (
    <div className="log-pane" role="group" aria-label={kind === "server" ? "Server log" : `${kind === "nui" ? "NUI" : "Client"} log of player ${player}`} data-player={kind === "server" ? undefined : player} style={{ flexGrow: size }}>
      <div className="logs-bar" onPointerDown={onBarDown}>
        {lead}
        <div className="bar-end">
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
          {trail}
        </div>
      </div>
      <div
        hidden={!open}
        className="log"
        ref={logRef}
        role="log"
        tabIndex={0}
        onWheel={touch}
        onKeyDown={touch}
        onPointerDown={() => (touched.current = Infinity)}
        onPointerUp={touch}
        // Soltar a barra de rolagem não avisa: o próximo movimento sem botão conta como soltar.
        onPointerMove={(e) => touched.current === Infinity && !e.buttons && touch()}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          if (atEnd === follow) return;
          if (atEnd || performance.now() - touched.current < 1000) setFollow(atEnd);
          // Um trecho selecionado segura o log onde está.
          else if (!marking) el.scrollTop = el.scrollHeight;
        }}
      >
        {shown.length === 0 ? <p className="log-empty">{lines.length ? "No lines match the filter." : emptyLog(kind, player, env === "sim")}</p> : list}
      </div>
      {open && excerpt && !selecting && (
        <LogNote excerpt={excerpt} log={logRef} source={source} env={env} note={note} onNote={setNote} onClose={clearExcerpt} onNotice={onNotice} />
      )}
      {open && kind !== "nui" && (
        <form className="command" onSubmit={submitCommand}>
          <span aria-hidden="true">&gt;</span>
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={`${commandName} ${kind === "server" ? "(e.g. ensure panel)" : "like F8 (e.g. panel)"}`}
            aria-label={commandName}
            spellCheck={false}
          />
        </form>
      )}
    </div>
  );
}
