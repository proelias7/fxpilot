import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ClientState, Player, controlGame, dockGame, inTauri, previewGame, undockGame } from "./api";
import AskBar from "./Ask";
import { Icon, Tool } from "./Icon";
import { latest } from "./latest";

type Props = {
  player: Player;
  /** undefined = o estado ainda não chegou do daemon. */
  client: ClientState | undefined;
  /** Mostra o nome do jogador: só quando há dois games no palco. */
  named: boolean;
  startDisabled: boolean;
  onStart: () => void;
  /** Um clique na barra ou no lugar dele. A janela do game encaixada recebe os próprios cliques, sem passar por aqui. */
  onSelect: (player: Player) => void;
  onNotice: (text: string, error: boolean) => void;
};

/** Lugar de um game no palco: encaixa a janela do FiveM do jogador nesta área e a faz acompanhar o fxpilot. */
export default function GameSlot({ player, client, named, startDisabled, onStart, onSelect, onNotice }: Props) {
  const wantKey = player === 1 ? "wantDock" : "wantDock2";
  const [docked, setDocked] = useState(false);
  // O game fica encaixado por padrão; "Show game window" o solta só naquela abertura.
  const [wantDock, setWantDock] = useState(() => localStorage.getItem(wantKey) !== "0");
  const [previewing, setPreviewing] = useState(false);

  // O teclado e o mouse estão com o game, até Ctrl+Alt ou uma troca de janela.
  const [controlling, setControlling] = useState(false);
  useEffect(() => {
    if (!inTauri) return;
    const off = listen<Player>("control-ended", ({ payload }) => payload === player && setControlling(false));
    return () => void off.then((f) => f());
  }, [player]);
  const control = () => {
    setControlling(true);
    controlGame(player).catch((e) => {
      setControlling(false);
      onNotice(String(e?.message ?? e), true);
    });
  };

  const areaRef = useRef<HTMLDivElement>(null);

  // A janela do FiveM é posicionada sobre a área, em 16:9, e acompanha a janela do fxpilot.
  const areaRect = useCallback(() => {
    const el = areaRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const width = Math.min(r.width, (r.height * 16) / 9);
    const height = (width * 9) / 16;
    const left = r.left + (r.width - width) / 2;
    const top = r.top + (r.height - height) / 2;
    const k = window.devicePixelRatio;
    return { x: Math.round(left * k), y: Math.round(top * k), width: Math.round(width * k), height: Math.round(height * k) };
  }, []);

  const place = useCallback(async () => {
    const rect = areaRect();
    if (!rect) return;
    const origin = await getCurrentWindow().innerPosition();
    await dockGame(player, { ...rect, x: origin.x + rect.x, y: origin.y + rect.y });
  }, [areaRect, player]);

  const known = client !== undefined;
  const up = client?.running ?? false;
  const loaded = client?.loaded ?? false;
  // Carregando: a área mostra a imagem ao vivo da janela do game, que só é encaixada depois de entrar no servidor.
  const loading = inTauri && up && wantDock && !docked && !loaded;

  useEffect(() => {
    if (!loading) return setPreviewing(false);
    let live = true;
    const show = latest(async () => {
      const rect = live && areaRect();
      const shown = rect ? await previewGame(player, rect).catch(() => false) : false;
      if (live) setPreviewing(shown);
    });
    show();
    const observer = new ResizeObserver(show);
    observer.observe(areaRef.current!);
    const off = getCurrentWindow().onMoved(show);
    const watch = setInterval(show, 500);
    return () => {
      live = false;
      clearInterval(watch);
      observer.disconnect();
      off.then((f) => f());
    };
  }, [loading, areaRect, player]);

  // FiveM fechado: tira o que sobrou da miniatura e volta a encaixar na próxima abertura.
  useEffect(() => {
    if (!inTauri || !known || up) return;
    void undockGame(player);
    setWantDock(localStorage.getItem(wantKey) !== "0");
  }, [up, known, player, wantKey]);

  // O lugar do jogador 2 sai do palco quando o FiveM dele fecha: não deixa miniatura para trás.
  useEffect(() => () => void (inTauri && undockGame(player)), [player]);

  useEffect(() => {
    if (!docked) return;
    let live = true;
    // Sem folga mínima: ao arrastar a janela do fxpilot, a do game vai junto.
    const schedule = latest(() => (live ? place() : undefined), 0);
    const observer = new ResizeObserver(schedule);
    observer.observe(areaRef.current!);
    window.addEventListener("resize", schedule);
    const win = getCurrentWindow();
    const off = [win.onMoved(schedule), win.onResized(schedule)];
    // O FiveM mexe na própria janela ao trocar o modo de vídeo; conferir a cada segundo traz o game de volta ao palco.
    // Quando nada mudou, o encaixe só compara a posição e não toca na janela.
    const watch = setInterval(schedule, 1000);
    return () => {
      live = false;
      clearInterval(watch);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      off.forEach((p) => p.then((f) => f()));
    };
  }, [docked, place]);

  // Encaixa sozinho quando o FiveM está aberto. Se a janela do game ainda não existe, tenta de novo a cada leitura de estado.
  useEffect(() => {
    if (!inTauri) return;
    if (!up) return setDocked(false);
    // Só depois de o game carregar: mexer na janela dele durante o carregamento o trava.
    if (wantDock && !docked && loaded) place().then(() => setDocked(true), () => {});
  }, [client, up, loaded, wantDock, docked, place]);

  // Solta o game só nesta abertura, para usar o menu do FiveM com o mouse.
  const release = async () => {
    setWantDock(false);
    await undockGame(player);
  };

  const dock = () => {
    localStorage.setItem(wantKey, "1");
    setWantDock(true);
  };

  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");

  return (
    <section className="slot" aria-label={`Player ${player}`} data-player={player} data-docked={docked || previewing ? "" : undefined} onPointerDown={() => onSelect(player)}>
      {(named || up) && (
        <header className="bar">
          {named && (
            <span className="slot-name" title={`Player ${player}`}>
              <Icon name="player" />
              {player}
            </span>
          )}
          {docked && !asking && (
            <span className="vitals" role="group" aria-label={`Control player ${player}`}>
              <Tool label="Control" hint="hands your keyboard and mouse to the game. Left Ctrl+Alt takes them back" pressed={controlling} onClick={control}>
                <Icon name="game" />
              </Tool>
              {controlling && <kbd>Ctrl+Alt</kbd>}
            </span>
          )}
          {asking && loaded && <AskBar player={player} env="game" note={note} onNote={setNote} onClose={() => setAsking(false)} onNotice={onNotice} />}
          {!asking && loaded && (
            <span className="sim-tools">
              <Tool label="Ask Claude" hint="say what you need in the game, like a weapon, money or a car. It goes with this player and where they are" onClick={() => setAsking(true)}>
                <Icon name="chat" />
              </Tool>
            </span>
          )}
          {previewing && (
            <>
              <span className="sim-loading">
                <span className="spinner" />
                Loading…
              </span>
              <span className="sim-tools">
                <Tool label="Show game window" hint="moves FiveM back to its own window so you can use its menu" onClick={release}>
                  <Icon name="detach" />
                </Tool>
              </span>
            </>
          )}
        </header>
      )}
      <div className="slot-area" ref={areaRef}>
        {!docked && !previewing && (
          <div className="stage-empty">
            <h2>{up ? "Game not docked" : "FiveM closed"}</h2>
            <p>
              {!up
                ? player === 1
                  ? "Start FiveM so the agent can play. It opens and joins the local server."
                  : "The second FiveM is starting. Pick another character in it to test multiplayer."
                : loaded
                  ? wantDock
                    ? "Looking for the game window to dock here."
                    : "Dock the game to see it here. The agent plays without using your keyboard and mouse."
                  : wantDock
                    ? "Waiting for the game window."
                    : "The game is loading in its own window. You can dock it once it joins the server."}
            </p>
            {up ? (
              <button className="btn primary" onClick={dock} disabled={!inTauri || !loaded || wantDock} title={inTauri ? undefined : "Only available in the app"}>
                Dock game
              </button>
            ) : (
              player === 1 && (
                <button className="btn primary" onClick={onStart} disabled={startDisabled}>
                  Start FiveM
                </button>
              )
            )}
          </div>
        )}
      </div>
    </section>
  );
}
