import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ClientState, Player, dockGame, inTauri, openActions, previewGame, undockGame } from "./api";

type Props = {
  player: Player;
  /** undefined = o estado ainda não chegou do daemon. */
  client: ClientState | undefined;
  /** Mostra o nome do jogador: só quando há dois games no palco. */
  named: boolean;
  /** Modo segundo plano: carregado, o game sai do palco e fica minimizado. */
  background: boolean;
  onShow: () => void;
  startDisabled: boolean;
  onStart: () => void;
  onNotice: (text: string, error: boolean) => void;
};

/** Lugar de um game no palco: encaixa a janela do FiveM do jogador nesta área e a faz acompanhar o fxpilot. */
export default function GameSlot({ player, client, named, background, onShow, startDisabled, onStart, onNotice }: Props) {
  const wantKey = player === 1 ? "wantDock" : "wantDock2";
  const [docked, setDocked] = useState(false);
  // O game fica encaixado por padrão; "Show game window" o solta só naquela abertura.
  const [wantDock, setWantDock] = useState(() => localStorage.getItem(wantKey) !== "0");
  const [previewing, setPreviewing] = useState(false);

  // Encaixado, o game ganha os ícones Control e Draw por cima; ao soltá-lo, o backend os esconde.
  useEffect(() => {
    if (docked) openActions(player).catch((e) => onNotice(String(e?.message ?? e), true));
  }, [player, docked, onNotice]);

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
  const hidden = background && up && loaded;
  // Carregando: a área mostra a imagem ao vivo da janela do game, que só é encaixada depois de entrar no servidor.
  const loading = inTauri && up && wantDock && !docked && !loaded;

  useEffect(() => {
    if (!loading) return setPreviewing(false);
    let live = true;
    const show = async () => {
      const rect = areaRect();
      const shown = rect ? await previewGame(player, rect).catch(() => false) : false;
      if (live) setPreviewing(shown);
    };
    void show();
    const observer = new ResizeObserver(() => void show());
    observer.observe(areaRef.current!);
    const off = getCurrentWindow().onMoved(() => void show());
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
    // Arrastar a janela gera dezenas de eventos por segundo: junta tudo em no máximo um encaixe por quadro.
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), void place().catch(() => {})));
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(areaRef.current!);
    const win = getCurrentWindow();
    const off = [win.onMoved(schedule), win.onResized(schedule)];
    // O FiveM mexe na própria janela ao trocar o modo de vídeo; conferir a cada segundo traz o game de volta ao palco.
    // Quando nada mudou, o encaixe só compara a posição e não toca na janela.
    const watch = setInterval(schedule, 1000);
    return () => {
      clearInterval(watch);
      cancelAnimationFrame(frame);
      observer.disconnect();
      off.forEach((p) => p.then((f) => f()));
    };
  }, [docked, place]);

  // Encaixa sozinho quando o FiveM está aberto. Se a janela do game ainda não existe, tenta de novo a cada leitura de estado.
  useEffect(() => {
    if (!inTauri) return;
    if (!up) return setDocked(false);
    // Só depois de o game carregar: mexer na janela dele durante o carregamento o trava.
    if (wantDock && !docked && loaded && !hidden) place().then(() => setDocked(true), () => {});
  }, [client, up, loaded, hidden, wantDock, docked, place]);

  useEffect(() => {
    if (!inTauri || !hidden) return;
    setDocked(false);
    void undockGame(player, true);
  }, [hidden, player]);

  // Solta o game só nesta abertura, para usar o menu do FiveM com o mouse.
  const release = async () => {
    setWantDock(false);
    await undockGame(player);
  };

  const dock = () => {
    localStorage.setItem(wantKey, "1");
    setWantDock(true);
  };

  return (
    <section className="slot" aria-label={`Player ${player}`} data-docked={docked || previewing ? "" : undefined}>
      {(named || previewing) && (
        <header className="slot-bar">
          <span className="slot-name">{named ? `Player ${player}` : "Loading"}</span>
          {client?.problem && <span className="slot-problem">{client.problem}</span>}
          {previewing && (
            <button className="link" onClick={release} title="Moves FiveM back to its own window so you can use its menu">
              Show game window
            </button>
          )}
        </header>
      )}
      <div className="slot-area" ref={areaRef}>
        {!docked && !previewing && (
          <div className="stage-empty">
            <h2>{!up ? "FiveM closed" : client?.problem ? "FiveM is stuck" : hidden ? "Running in the background" : "Game not docked"}</h2>
            <p>
              {!up
                ? player === 1
                  ? "Start FiveM so the agent can play. It opens and joins the local server."
                  : "The second FiveM is starting. Pick another character in it to test multiplayer."
                : client?.problem
                  ? client.problem
                  : hidden
                    ? "The game is minimized and the agent keeps playing in it."
                    : loaded
                  ? wantDock
                    ? "Looking for the game window to dock here."
                    : "Dock the game to see it here. The agent plays without using your keyboard and mouse."
                  : wantDock
                    ? "Waiting for the game window."
                    : "The game is loading in its own window. You can dock it once it joins the server."}
            </p>
            {hidden ? (
              <button className="btn primary" onClick={onShow}>
                Show game
              </button>
            ) : client?.problem ? null : up ? (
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
