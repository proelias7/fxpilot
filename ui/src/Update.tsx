import { useEffect, useState } from "react";
import { Status, UpdateInfo, checkUpdate, control, downloadUpdate, getUpdate, inTauri, restartApp } from "./api";

// Aviso de atualização no topo da janela. Ao abrir, pede uma consulta nova ao daemon; depois acompanha o estado.
// Daemon antigo, sem /update, responde 404: o aviso simplesmente não aparece.
export default function UpdateBar({ status }: { status: Status | null }) {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [restarting, setRestarting] = useState<string | null>(null);

  const busy = info?.state === "checking" || info?.state === "downloading";
  const loaded = info !== null;

  // Refaz o ciclo quando o estado muda: senão o timer de 60 s agendado antes do Download continua valendo.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const next = busy ? 2000 : 60_000;
    const tick = async (first: boolean) => {
      try {
        const u = await (first ? checkUpdate() : getUpdate());
        if (!live) return;
        setInfo(u);
      } catch {
        // Daemon fora do ar ou antigo: o status já avisa. Tenta a consulta nova de novo depois.
        if (first) return void (timer = setTimeout(() => live && tick(true), 5000));
      }
      if (live) timer = setTimeout(() => tick(false), next);
    };
    if (loaded) timer = setTimeout(() => tick(false), next);
    else tick(true);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [busy, loaded]);

  if (!info || !info.latest) return null;
  const { state, latest, current } = info;
  if (!["available", "downloading", "ready", "error"].includes(state)) return null;
  // "Later" esconde só o aviso daquele estado e daquela versão.
  if (hidden === `${state}:${latest}`) return null;

  const download = async () => {
    try {
      setInfo(await downloadUpdate());
    } catch (e) {
      setInfo({ ...info, state: "error", error: String((e as Error).message ?? e) });
    }
  };
  const retry = async () => {
    try {
      setInfo(await checkUpdate());
    } catch {
      // A próxima leitura mostra o estado.
    }
  };

  const owned = status ? Object.values(status).some((p) => typeof p === "object" && p.running && p.owned) : false;
  const restart = async () => {
    setRestarting("Restarting fxpilot…");
    try {
      if (owned && status) {
        // Um de cada vez: os jogos sempre (o FiveM abre pelo shell e nunca vem como owned); servidor e banco só se foi o fxpilot que iniciou.
        for (const target of ["client2", "client", "server", "db"] as const) {
          const p = status[target];
          if (p?.running && (p.owned || target.startsWith("client"))) await control(target, "stop");
        }
      }
      await restartApp();
    } catch (e) {
      setConfirming(false);
      setRestarting(null);
      setInfo({ ...info, state: "error", error: `Could not restart: ${String((e as Error).message ?? e)}` });
    }
  };

  let text: string;
  let actions: React.ReactNode;
  if (restarting) {
    text = restarting;
    actions = <></>;
  } else if (state === "available") {
    text = `fxpilot v${latest} is available. You have v${current}.`;
    actions = (
      <>
        <button className="btn small primary" onClick={download}>
          Download
        </button>
        <button className="link" onClick={() => setHidden(`${state}:${latest}`)}>
          Later
        </button>
      </>
    );
  } else if (state === "downloading") {
    text = `Downloading fxpilot v${latest}…`;
    actions = <span className="spinner" aria-hidden="true" />;
  } else if (state === "ready" && confirming) {
    text = "Restarting stops the database, server and game that fxpilot started. Restart now?";
    actions = (
      <>
        <button className="btn small primary" onClick={restart}>
          Stop and restart
        </button>
        <button className="link" onClick={() => setConfirming(false)}>
          Cancel
        </button>
      </>
    );
  } else if (state === "ready") {
    text = `fxpilot v${latest} is installed. Restart to use it, or it loads the next time fxpilot opens.`;
    actions = (
      <>
        <button className="btn small primary" onClick={() => (owned ? setConfirming(true) : restart())} disabled={!inTauri} title={inTauri ? undefined : "Only available in the app"}>
          Restart now
        </button>
        <button className="link" onClick={() => setHidden(`${state}:${latest}`)}>
          On next start
        </button>
      </>
    );
  } else {
    text = `Update to v${latest} failed: ${info.error ?? "unknown error"}`;
    actions = (
      <>
        <button className="btn small" onClick={retry}>
          Try again
        </button>
        <button className="link" onClick={() => setHidden(`${state}:${latest}`)}>
          Close
        </button>
      </>
    );
  }

  return (
    <div className="update" data-state={state} data-error={state === "error" ? "" : undefined} role="status">
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 2.5v7.5M4.8 7l3.2 3.2L11.2 7M3 13.5h10" />
      </svg>
      <span className="update-text">{text}</span>
      <span className="update-actions">{actions}</span>
    </div>
  );
}
