import { ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Env, Perf, Resource, ResourceAction, getResources, manageResources, refreshResources } from "./api";
import { Icon, Tool } from "./Icon";

const isUp = ({ state }: Resource) => state === "started" || state === "starting";
const count = (n: number) => `${n} ${n === 1 ? "resource" : "resources"}`;
/** Os primeiros nomes, e quantos mais: um aviso não pode ocupar a janela. */
const some = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", "));
const DONE: Record<ResourceAction, string> = { start: "Started", stop: "Stopped", restart: "Restarted" };

/** A lista do servidor, relida enquanto `on`. No Game ela passa pelos scripts do servidor de verdade: menos vezes. */
function useResources(env: Env, on: boolean) {
  const [list, setList] = useState<Resource[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const last = useRef("");
  // Cresce a cada ação: uma leitura pedida antes dela traz o estado velho.
  const turn = useRef(0);
  const read = useCallback(async () => {
    const asked = ++turn.current;
    try {
      const next = await getResources(env);
      if (asked !== turn.current) return;
      setProblem(null);
      const text = JSON.stringify(next);
      if (text === last.current) return;
      last.current = text;
      setList(next);
    } catch (e) {
      if (asked === turn.current) setProblem(String((e as Error).message ?? e));
    }
  }, [env]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    let timer = 0;
    const tick = async () => {
      await read();
      if (live) timer = window.setTimeout(tick, env === "sim" ? 3000 : 6000);
    };
    void tick();
    return () => {
      live = false;
      turn.current++;
      clearTimeout(timer);
    };
  }, [on, env, read]);
  // Parado, a lista era do servidor de antes.
  useEffect(() => {
    last.current = "";
    setList(null);
    setProblem(null);
  }, [env, on]);
  return { list, problem, read };
}

type Cost = { ms: number; mb: number };
type Run = (action: ResourceAction, names: string[]) => void;

type RowProps = { resource: Resource; cost?: Cost; working: boolean; disabled: boolean; onRun: Run };

const Row = memo(function Row({ resource, cost, working, disabled, onRun }: RowProps) {
  const { name, state, version, author, description, off } = resource;
  const up = isUp(resource);
  const about = [name, description, author && `By ${author}`].filter(Boolean).join("\n");
  const button = (action: ResourceAction, label: string) => (
    <Tool label={`${label} ${name}`} disabled={disabled} onClick={() => onRun(action, [name])}>
      <Icon name={action} />
    </Tool>
  );
  return (
    <li className="res" data-up={up || undefined}>
      <span className="res-dot" title={state} />
      <span className="res-name" title={about}>
        {name}
        <span className="sr-only">, {state}</span>
      </span>
      {version && <span className="res-version">{version}</span>}
      {off && (
        <span className="res-off" title="You stopped it here, so it stays stopped when the Emulator starts again. Start it to bring it back">
          Stays off
        </span>
      )}
      <span className="res-cost">{up && cost && `${cost.ms.toFixed(2)} ms`}</span>
      <span className="res-cost">{up && cost && `${cost.mb.toFixed(1)} MB`}</span>
      <span className="res-actions">
        {working ? (
          <span className="spinner" role="status" aria-label={`Working on ${name}`} />
        ) : up ? (
          <>
            {button("restart", "Restart")}
            {button("stop", "Stop")}
          </>
        ) : (
          button("start", "Start")
        )}
      </span>
    </li>
  );
});

const SHOWN = [
  { id: "all", label: "All" },
  { id: "up", label: "Running" },
  { id: "down", label: "Stopped" },
] as const;
type Shown = (typeof SHOWN)[number]["id"];

type Props = {
  env: Env;
  /** O servidor deste modo está no ar. */
  up: boolean;
  /** As medidas do emulador, para dizer quanto cada uma custa. */
  perf: Perf | null;
  open: boolean;
  size: number;
  lead: ReactNode;
  trail: ReactNode;
  onBarDown: (e: React.PointerEvent) => void;
  onNotice: (text: string, error: boolean) => void;
};

/** As resources do servidor, por pasta, com iniciar, parar e reiniciar em cada uma e em cada pasta. */
export default function ResourcesPane({ env, up, perf, open, size, lead, trail, onBarDown, onNotice }: Props) {
  const { list, problem, read } = useResources(env, up && open);
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState<Shown>("all");
  const [byCost, setByCost] = useState(false);
  const [working, setWorking] = useState<ReadonlySet<string> | null>(null);

  const run = useCallback<Run>(
    async (action, names) => {
      setWorking(new Set(names));
      try {
        const { also, failed, output } = await manageResources(env, action, names);
        await read();
        const done = names.filter((name) => !failed.includes(name));
        const parts = [
          done.length > 0 && `${DONE[action]} ${some(done)}`,
          also.length > 0 && `Also stopped, because they depend on it: ${some(also)}`,
          // O que o console disse é o motivo.
          failed.length > 0 && `Could not ${action} ${some(failed)}${output ? `: ${output.replace(/\^\d/g, "").split("\n").slice(-3).join(" ")}` : ""}`,
        ];
        onNotice(parts.filter(Boolean).join(". "), failed.length > 0);
      } catch (e) {
        onNotice(String((e as Error).message ?? e), true);
      } finally {
        setWorking(null);
      }
    },
    [env, read, onNotice],
  );

  const refresh = async () => {
    const known = new Set(list?.map(({ name }) => name));
    setWorking(new Set());
    try {
      await refreshResources(env);
      const added = (await getResources(env)).filter(({ name }) => !known.has(name)).map(({ name }) => name);
      await read();
      onNotice(added.length ? `Found ${some(added)}` : "No new resources in the folders", false);
    } catch (e) {
      onNotice(String((e as Error).message ?? e), true);
    } finally {
      setWorking(null);
    }
  };

  const costs = useMemo(() => {
    const all = new Map<string, Cost>();
    for (const { resource, ms, memory_mb } of perf?.resources ?? []) {
      const old = all.get(resource) ?? { ms: 0, mb: 0 };
      all.set(resource, { ms: old.ms + ms, mb: old.mb + memory_mb });
    }
    return all;
  }, [perf]);
  // Uma linha só é desenhada de novo se o custo dela mudou.
  const steady = useRef(new Map<string, Cost>());
  const costOf = (name: string) => {
    const [now, old] = [costs.get(name), steady.current.get(name)];
    if (!now || (old && old.ms.toFixed(2) === now.ms.toFixed(2) && old.mb.toFixed(1) === now.mb.toFixed(1))) return now && old;
    steady.current.set(name, now);
    return now;
  };

  const needle = filter.trim().toLowerCase();
  const found = (list ?? []).filter(({ name, folder }) => !needle || `${folder}/${name}`.toLowerCase().includes(needle));
  const running = found.filter(isUp).length;
  const totals: Record<Shown, number> = { all: found.length, up: running, down: found.length - running };
  const rows = found.filter((resource) => shown === "all" || isUp(resource) === (shown === "up"));
  const off = (list ?? []).filter((resource) => resource.off).map(({ name }) => name);
  const costly = byCost && costs.size > 0;

  const groups = new Map<string, Resource[]>();
  const weight = (name: string) => costs.get(name)?.ms ?? 0;
  const order = costly ? (a: Resource, b: Resource) => Number(isUp(b)) - Number(isUp(a)) || weight(b.name) - weight(a.name) : (a: Resource, b: Resource) => a.name.localeCompare(b.name);
  for (const resource of [...rows].sort(order)) {
    const key = costly ? "" : resource.folder;
    groups.set(key, [...(groups.get(key) ?? []), resource]);
  }
  // As sem pasta ficam por último.
  const folders = [...groups].sort(([a], [b]) => Number(!a) - Number(!b) || a.localeCompare(b));

  return (
    <div className="log-pane" role="group" aria-label="Resources" style={{ flexGrow: size }}>
      <div className="logs-bar" onPointerDown={onBarDown}>
        {lead}
        <div className="bar-end">
          <label className="filter">
            <Icon name="search" />
            <input type="search" placeholder="Filter" aria-label="Filter resources" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </label>
          <div className="tools">
            {costs.size > 0 && (
              <Tool label="Heaviest first" hint="sort by the time the scripts take, client and server together" pressed={byCost} onClick={() => setByCost(!byCost)}>
                <Icon name="sort" />
              </Tool>
            )}
            <Tool label="Look for new resources" hint="read the folders again" disabled={!list || working !== null} onClick={() => void refresh()}>
              <Icon name="restart" />
            </Tool>
          </div>
          {trail}
        </div>
      </div>
      {list && (
        <div hidden={!open} className="res-head">
          <div className="res-shown" role="group" aria-label="Show">
            {SHOWN.map(({ id, label }) => (
              <button key={id} aria-pressed={shown === id} onClick={() => setShown(id)}>
                {label} <span>{totals[id]}</span>
              </button>
            ))}
          </div>
          {off.length > 0 && (
            <button className="link" disabled={working !== null} title={off.join(", ")} onClick={() => void run("start", off)}>
              {`Bring back the ${off.length} you stopped`}
            </button>
          )}
        </div>
      )}
      <div key={`${shown} ${costly}`} hidden={!open} className="log res-list">
        {folders.map(([folder, all]) => {
          const active = all.filter(isUp).map(({ name }) => name);
          const mine = all.filter((resource) => resource.off).map(({ name }) => name);
          return (
            <section key={folder} aria-label={folder || "No folder"}>
              {!costly && (
                <h3>
                  {folder || "No folder"}
                  <span>
                    {active.length}/{all.length}
                  </span>
                  {mine.length > 0 && (
                    <Tool label={`Start again in ${folder || "no folder"}`} hint={`${count(mine.length)} you stopped`} disabled={working !== null} onClick={() => void run("start", mine)}>
                      <Icon name="start" />
                    </Tool>
                  )}
                  {active.length > 0 && (
                    <Tool label={`Stop ${count(active.length)}`} hint={folder ? `everything running in ${folder}${needle ? " that matches the filter" : ""}` : "the ones listed below"} disabled={working !== null} onClick={() => void run("stop", active)}>
                      <Icon name="stop" />
                    </Tool>
                  )}
                </h3>
              )}
              <ul>
                {all.map((resource) => (
                  <Row key={resource.name} resource={resource} cost={costOf(resource.name)} working={working?.has(resource.name) ?? false} disabled={working !== null} onRun={run} />
                ))}
              </ul>
            </section>
          );
        })}
        {rows.length === 0 && (
          <p className="log-empty">
            {!up
              ? env === "sim"
                ? "Start the emulator to see its resources."
                : "Start the server to see its resources."
              : list
                ? "No resource matches the filter."
                : problem
                  ? `Could not read the resources: ${problem}`
                  : "Reading the resources."}
          </p>
        )}
      </div>
    </div>
  );
}
