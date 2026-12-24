import { ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Perf, PerfProblem, PerfResource, getPerf, resetPerf } from "./api";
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

const SIDE = { client: "Client", server: "Server" } as const;

const COLUMNS: { key: keyof PerfResource; label: string; title: string }[] = [
  { key: "ms", label: "ms", title: "Time per frame (client) or tick (server) in the emulator. Not the resmon of FiveM: use it to compare resources" },
  { key: "peak_ms", label: "Peak", title: "The longest a single run took, in ms" },
  { key: "memory_mb", label: "MB", title: "Lua memory" },
  { key: "natives_per_tick", label: "Natives", title: "Native calls per frame (client) or tick (server)" },
  { key: "events_per_s", label: "Events/s", title: "Events it triggers per second" },
  { key: "queries_per_s", label: "Queries/s", title: "Database queries per second" },
];

function Costs({ rows }: { rows: PerfResource[] }) {
  const most = { client: 0, server: 0 };
  for (const { side, ms } of rows) most[side] = Math.max(most[side], ms);
  return (
    <table className="perf-table">
      <thead>
        <tr>
          <th scope="col">Resource</th>
          <th scope="col">Side</th>
          {COLUMNS.map(({ key, label, title }) => (
            <th key={key} scope="col" title={title} data-column={key}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.side} ${row.resource}`}>
            <th scope="row" title={row.resource}>
              {row.resource}
            </th>
            <td>{SIDE[row.side]}</td>
            {COLUMNS.map(({ key }) => (
              <td key={key} data-column={key} style={key === "ms" ? { ["--part" as string]: most[row.side] ? (row.ms / most[row.side]) * 100 : 0 } : undefined}>
                {key === "ms" ? row.ms.toFixed(2) : row[key] || "–"}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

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
  const needle = filter.trim().toLowerCase();
  // Pronto à parte: arrastar uma divisória desenha a janela a cada quadro, e o relatório é o mesmo.
  const body = useMemo(() => {
    if (!perf) return <p className="log-empty">{up ? "Measuring the scripts." : "Start the emulator to measure the scripts."}</p>;
    const found = perf.problems.filter(({ resource }) => !needle || resource.toLowerCase().includes(needle));
    const shown = found.filter(({ severity }) => minor || severity !== "low");
    const hidden = found.length - shown.length;
    const rows = perf.resources.filter(({ resource }) => !needle || resource.toLowerCase().includes(needle));
    // Por resource, na ordem do pior problema de cada uma.
    const groups = new Map<string, PerfProblem[]>();
    for (const problem of shown) {
      const key = `${problem.side} ${problem.resource}`;
      groups.set(key, [...(groups.get(key) ?? []), problem]);
    }
    const early = perf.seconds < 20;
    return (
      <>
        {[...groups].map(([key, problems]) => {
          const { resource, side } = problems[0];
          const players = [...new Set(problems.flatMap(({ players = [] }) => players))].sort();
          const cost = perf.resources.find((row) => row.resource === resource && row.side === side);
          return (
            <section key={key} className="perf-group" aria-label={resource}>
              <h3>
                {resource}
                <span className="perf-side">
                  {SIDE[side]}
                  {players.length > 0 && ` of player ${players.join(", ")}`}
                </span>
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
              : early
                ? "Nothing yet. Use the scripts you want to check for about 30 seconds."
                : `No problems in the last ${perf.seconds} seconds. Only what ran in that time counts, so use the scripts you want to check.`}
          </p>
        )}
        {(hidden > 0 || minor) && (
          <button className="link perf-minor" onClick={() => setMinor(!minor)}>
            {minor ? "Hide the minor ones" : `Show ${hidden} minor ${hidden === 1 ? "one" : "ones"}`}
          </button>
        )}
        {rows.length > 0 && <Costs rows={rows} />}
      </>
    );
  }, [perf, up, needle, minor, onNotice]);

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
      <div hidden={!open} className="log perf" tabIndex={0}>
        {body}
      </div>
    </div>
  );
}
