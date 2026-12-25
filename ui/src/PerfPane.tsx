import { ReactNode, memo, useCallback, useEffect, useState } from "react";
import { Perf, PerfProblem, PerfResource, PerfTotal, getPerf, resetPerf } from "./api";
import { Icon, Tool } from "./Icon";

/** O relatório do emulador, relido enquanto `on`: mais vezes com a aba à vista. A função zera as medidas. */
export function usePerf(on: boolean, visible: boolean): [Perf | null, () => Promise<void>] {
  const [perf, setPerf] = useState<Perf | null>(null);
  useEffect(() => {
    if (!on) return setPerf(null);
    let live = true;
    let timer = 0;
    const tick = async () => {
      const read = await getPerf().catch(() => null);
      if (!live) return;
      // Um daemon ocupado não apaga o que já se leu.
      if (read) setPerf(read);
      timer = window.setTimeout(tick, visible ? 2000 : 8000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [on, visible]);
  const reset = useCallback(async () => {
    await resetPerf();
    setPerf(await getPerf());
  }, []);
  return [perf, reset];
}

const times = (n: number | string, unit = "a second") => `${n} times ${unit}`;

/** O que está errado e o que fazer, numa frase cada. */
function explain({ kind, side, data: d }: PerfProblem): [string, string] {
  const tick = side === "server" ? "tick" : "frame";
  switch (kind) {
    case "loop": {
      const who = Number(d.copies) > 1 ? `${d.copies} copies of this loop run` : Number(d.loops) > 1 ? `${d.loops} loops run` : "Runs";
      const need = side === "server" ? "and the server has nothing to draw" : "without drawing or reading controls";
      return [`${who} every ${tick} ${need}${d.wait ? `. The Wait is on line ${d.wait}` : ""}`, Number(d.copies) > 1 ? "Create the thread once, and raise the Wait" : "Raise the Wait, and lower it only while needed"];
    }
    case "native":
      return [`Calls ${d.native} ${times(d.per_tick, `per ${tick}`)}`, "Call it once and keep the value, or check only what is near"];
    case "nui":
      return [`Sends ${d.rate} NUI messages a second`, "Send only when the value changes"];
    case "statebag":
      return [`Changes state bags ${times(d.rate)}`, "Set it only when the value changes"];
    case "event":
      return [`Triggers ${d.event} ${times(d.rate)}${d.way === "local" ? "" : `, over the network`}`, d.way === "local" ? "Call the function directly" : "Group the data and send it less often"];
    case "query":
      return Number(d.burst) >= 10
        ? [`Repeats a query ${times(d.burst, "in one tick")}: ${d.sql}`, "Fetch everything in one query, outside the loop"]
        : [`Repeats a query ${times(d.rate)}: ${d.sql}`, "Keep the result in memory"];
    case "disk":
      return [`Calls ${d.native} ${times(d.rate)}`, "Read once and keep it, or save less often"];
    case "hitch":
      return [`Froze the ${side === "server" ? "server" : "game"} ${d.times} times, up to ${d.peak} ms`, "Split the work with Wait(0) between the parts"];
    case "heavy":
      return [`${d.share}% of the time of all ${side} scripts, ${d.here}% of it here`, "Start with this spot"];
    case "memory":
      return [`Memory only grows: ${d.from_mb} to ${d.to_mb} MB, ${d.mb_per_min} MB a minute. This spot allocates the most`, "Look for a table that never loses items"];
    case "players":
      return [`Costs ${d.before} ms with ${d.few} ${d.few === 1 ? "player" : "players"} and ${d.after} ms with ${d.many}`, "Look for a loop over every player, or an event sent to all"];
  }
}

const SUSPECT = "Suspected from the timing in the emulator, which is not the one of FiveM. Confirm it with resmon in the Game mode";
const SEVERITY = { high: "High impact", medium: "Medium impact", low: "Low impact" } as const;

/** Arquivo e linha, que o clique copia. Sem lugar, a pasta é cortada e o nome do arquivo fica. */
function Place({ problem, onNotice }: { problem: PerfProblem; onNotice: Props["onNotice"] }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const { file, line, path, resource } = problem;
  if (!file) return null;
  // Um arquivo ofuscado ou minificado não tem linha para apontar.
  const at = line === undefined ? "" : `:${line}`;
  const full = `${path ?? file}${at}`;
  const local = file.startsWith(`${resource}/`) ? file.slice(resource.length + 1) : `@${file}`;
  const cut = local.lastIndexOf("/") + 1;
  const copy = () =>
    navigator.clipboard.writeText(full).then(
      () => setCopied(true),
      (e) => onNotice(`Could not copy the path: ${e.message ?? e}`, true),
    );
  return (
    <button className="perf-place" data-copied={copied || undefined} onClick={copy} title={line === undefined ? `Copy ${full}. The file is obfuscated or minified, so there is no line to point to` : `Copy ${full}`} aria-label={copied ? "Path copied" : `Copy ${local}${at}`}>
      <span className="perf-dir">{local.slice(0, cut)}</span>
      <span className="perf-file">
        {local.slice(cut)}
        {at}
      </span>
      <Icon name={copied ? "check" : "copy"} />
    </button>
  );
}

function Trouble({ problem, onNotice }: { problem: PerfProblem; onNotice: Props["onNotice"] }) {
  const [what, fix] = explain(problem);
  return (
    <li className="perf-problem" data-severity={problem.severity}>
      <span className="perf-mark" title={SEVERITY[problem.severity]}>
        <span className="sr-only">{SEVERITY[problem.severity]}</span>
      </span>
      <p className="perf-what">
        {what}
        {problem.certainty === "suspect" && (
          <span className="perf-suspect" title={SUSPECT}>
            Suspect
          </span>
        )}
        <span className="perf-fix">{fix}</span>
      </p>
      <div className="perf-where">
        <Place problem={problem} onNotice={onNotice} />
        {problem.code && (
          <code className="perf-code" title={problem.code}>
            {problem.code}
          </code>
        )}
      </div>
    </li>
  );
}

type Side = PerfResource["side"];
const SIDES: { id: Side; label: string; title: string }[] = [
  { id: "server", label: "Server", title: "What the scripts cost on the server" },
  { id: "client", label: "Client", title: "What the scripts cost in the game of each player" },
];

type Metric = Exclude<keyof PerfResource, "resource" | "side" | "ms_by_player">;
const COLUMNS: { key: Metric; label: string; title: string }[] = [
  { key: "ms", label: "ms", title: "Time per frame (client) or tick (server) in the emulator. Not the resmon of FiveM: use it to compare resources" },
  { key: "share", label: "Time %", title: "Its part of the time of all scripts on this side" },
  { key: "inclusive_ms", label: "Inclusive", title: "The ms with what it calls in other resources, such as exports" },
  { key: "peak_ms", label: "Peak", title: "The longest a single run took, in ms" },
  { key: "memory_mb", label: "MB", title: "Memory of its scripts, Lua and JavaScript" },
  { key: "threads", label: "Threads", title: "Threads that keep running" },
  { key: "natives_per_tick", label: "Natives", title: "Native calls per frame (client) or tick (server)" },
  { key: "events_per_s", label: "Events/s", title: "Events it triggers per second" },
  { key: "queries_per_s", label: "Queries/s", title: "Database queries per second" },
];

/** Um número da tabela; o que não aconteceu fica vazio. */
const cell = (key: Metric, value: number) => (key === "ms" || key === "inclusive_ms" ? value.toFixed(2) : value || "–");
/** Com mais de um jogador, o ms de cada um. */
const perPlayer = ({ ms_by_player: each }: PerfResource) => {
  const players = Object.entries(each ?? {});
  return players.length > 1 ? players.map(([n, ms]) => `Player ${n}: ${ms.toFixed(2)} ms`).join("\n") : undefined;
};

function Costs({ rows, totals }: { rows: PerfResource[]; totals: PerfTotal[] }) {
  const most = Math.max(0, ...rows.map(({ ms }) => ms));
  return (
    <table className="perf-table">
      <thead>
        <tr>
          <th scope="col">Resource</th>
          {COLUMNS.map(({ key, label, title }) => (
            <th key={key} scope="col" title={title} data-column={key}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {totals.map((total) => (
          <tr key={`total ${total.player ?? ""}`} className="perf-total">
            <th scope="row">{totals.length > 1 ? `All, player ${total.player}` : "All"}</th>
            {COLUMNS.map(({ key }) => (
              <td key={key} data-column={key}>
                {key === "ms" || key === "memory_mb" ? cell(key, total[key]) : ""}
              </td>
            ))}
          </tr>
        ))}
        {rows.map((row) => (
          <tr key={row.resource}>
            <th scope="row" title={row.resource}>
              {row.resource}
            </th>
            {COLUMNS.map(({ key }) => (
              <td key={key} data-column={key} title={key === "ms" ? perPlayer(row) : undefined} style={key === "ms" ? { ["--part" as string]: most ? (row.ms / most) * 100 : 0 } : undefined}>
                {cell(key, row[key])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type ReportProps = { perf: Perf; side: Side; needle: string; minor: boolean; onMinor: () => void; onNotice: Props["onNotice"] };

/** Um lado: os problemas e, abaixo ou ao lado deles, quanto cada resource custa. À parte: arrastar uma divisória desenha a janela a cada quadro, e o relatório é o mesmo. */
const Report = memo(function Report({ perf, side, needle, minor, onMinor, onNotice }: ReportProps) {
  if (!perf.resources.some((row) => row.side === side))
    return <p className="log-empty">{side === "client" ? "Join as a player to measure the client scripts." : "Measuring the server scripts."}</p>;
  const mine = (row: { side: Side; resource: string }) => row.side === side && (!needle || row.resource.toLowerCase().includes(needle));
  const found = perf.problems.filter(mine);
  const shown = found.filter(({ severity }) => minor || severity !== "low");
  const hidden = found.length - shown.length;
  const rows = perf.resources.filter(mine);
  // Por resource, na ordem do pior problema de cada uma.
  const groups = new Map<string, PerfProblem[]>();
  for (const problem of shown) groups.set(problem.resource, [...(groups.get(problem.resource) ?? []), problem]);
  return (
    <div className="perf-body">
      <div className="perf-list">
        {[...groups].map(([resource, problems]) => {
          const players = [...new Set(problems.flatMap(({ players = [] }) => players))].sort();
          const cost = rows.find((row) => row.resource === resource);
          return (
            <section key={resource} className="perf-group" aria-label={resource}>
              <h3>
                {resource}
                {players.length > 0 && <span className="perf-side">Player {players.join(", ")}</span>}
                {cost && (
                  <span className="perf-side" title={COLUMNS[0].title}>
                    {cost.ms.toFixed(2)} ms
                  </span>
                )}
              </h3>
              <ul>
                {problems.map((problem, i) => (
                  <Trouble key={i} problem={problem} onNotice={onNotice} />
                ))}
              </ul>
            </section>
          );
        })}
        {shown.length === 0 && (
          <p className="log-empty">
            {needle
              ? "No resource with a problem matches the filter."
              : perf.seconds < 20
                ? "Nothing yet. Use the scripts you want to check for about 30 seconds."
                : `No problems in the ${side} scripts in the last ${perf.seconds} seconds. Only what ran in that time counts, so use the scripts you want to check.`}
          </p>
        )}
        {(hidden > 0 || (minor && found.some(({ severity }) => severity === "low"))) && (
          <button className="link perf-minor" onClick={onMinor}>
            {minor ? "Hide the minor ones" : `Show ${hidden} minor ${hidden === 1 ? "one" : "ones"}`}
          </button>
        )}
      </div>
      {rows.length > 0 && (
        <div className="perf-costs">
          <Costs rows={rows} totals={needle ? [] : perf.totals.filter((total) => total.side === side)} />
          <p className="perf-note">Streaming memory is not measured here. See it with resmon in the Game mode.</p>
        </div>
      )}
    </div>
  );
});

type Props = {
  perf: Perf | null;
  /** O emulador está no ar. */
  up: boolean;
  open: boolean;
  size: number;
  lead: ReactNode;
  trail: ReactNode;
  onBarDown: (e: React.PointerEvent) => void;
  onNotice: (text: string, error: boolean) => void;
  onReset: () => Promise<void>;
};

/** O desempenho dos scripts no emulador: quem tem problema, onde e por quê; embaixo, quanto cada resource custa. */
export default function PerfPane({ perf, up, open, size, lead, trail, onBarDown, onNotice, onReset }: Props) {
  const [filter, setFilter] = useState("");
  const [minor, setMinor] = useState(false);
  const [side, setSide] = useState<Side>(() => (localStorage.getItem("perfSide") === "client" ? "client" : "server"));
  const pickSide = (next: Side) => {
    localStorage.setItem("perfSide", next);
    setSide(next);
  };
  const name = (of: Side) => {
    const count = perf?.problems.filter((problem) => problem.side === of && problem.severity !== "low").length ?? 0;
    return (
      <>
        {SIDES.find(({ id }) => id === of)!.label}
        <span className="perf-count" data-some={count > 0 || undefined} aria-label={`${count} ${count === 1 ? "problem" : "problems"}`}>
          {count}
        </span>
      </>
    );
  };
  const needle = filter.trim().toLowerCase();
  const toggleMinor = useCallback(() => setMinor((on) => !on), []);
  return (
    <div className="log-pane" role="group" aria-label="Performance" style={{ flexGrow: size }}>
      <div className="logs-bar" onPointerDown={onBarDown}>
        {lead}
        <div className="bar-end">
          <label className="filter">
            <Icon name="search" />
            <input type="search" placeholder="Filter" aria-label="Filter resources" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </label>
          <div className="tools">
            <Tool label="Measure again" hint="start from zero, to compare before and after a change" disabled={!perf} onClick={() => void onReset().catch((e) => onNotice(String(e?.message ?? e), true))}>
              <Icon name="restart" />
            </Tool>
          </div>
          {trail}
        </div>
      </div>
      {perf ? (
        <>
          <div hidden={!open} className="perf-sides" role="group" aria-label="Side">
            {SIDES.map(({ id, title }) => (
              <button key={id} aria-pressed={side === id} title={title} onClick={() => pickSide(id)}>
                {name(id)}
              </button>
            ))}
          </div>
          <div hidden={!open} className="log perf">
            {SIDES.map(({ id, label }) => (
              <section key={id} className="perf-half" aria-label={label} data-picked={side === id || undefined}>
                <h2>{name(id)}</h2>
                <Report perf={perf} side={id} needle={needle} minor={minor} onMinor={toggleMinor} onNotice={onNotice} />
              </section>
            ))}
          </div>
        </>
      ) : (
        <div hidden={!open} className="log">
          <p className="log-empty">{up ? "Measuring the scripts." : "Start the emulator to measure the scripts."}</p>
        </div>
      )}
    </div>
  );
}
