import { useEffect, useRef, useState } from "react";
import { Player, Rect, SimScreen, SimView, dockScreen, getSimScreen, inTauri, joinSim, openActions, setSimView, undockScreen } from "./api";
import { Icon, Tool } from "./Icon";

/** O maior 16:9 que cabe na área, em pixels da tela. */
function rectOf(area: HTMLElement): Rect {
  const r = area.getBoundingClientRect();
  const width = Math.min(r.width, (r.height * 16) / 9);
  const height = (width * 9) / 16;
  const k = window.devicePixelRatio;
  const [left, top] = [r.left + (r.width - width) / 2, r.top + (r.height - height) / 2];
  return { x: Math.round(left * k), y: Math.round(top * k), width: Math.round(width * k), height: Math.round(height * k) };
}

type Props = {
  player: Player;
  up: boolean;
  /** Entrando agora, a pedido da lateral. */
  entering: boolean;
  /** O primeiro do palco: é dele o F8 apertado fora das telas. */
  first: boolean;
  /** Quem mais está no emulador, para trocar de um para o outro com a tela expandida. */
  players: Player[];
  /** Ocupa o preview inteiro, sozinho? */
  expanded: boolean;
  /** Expande a tela de um jogador; null volta a dividir o preview. */
  onExpand: (player: Player | null) => void;
  onNotice: (text: string, error: boolean) => void;
};

/**
 * Lugar de um jogador do emulador no palco. A tela dele é uma janela do próprio emulador, com as NUIs de verdade sobre o
 * mundo dele (sim/src/page/root.js): aqui ela só ganha lugar, e o mouse e o teclado vão do Windows direto para ela.
 */
export default function SimSlot({ player, up, entering, first, players, expanded, onExpand, onNotice }: Props) {
  const areaRef = useRef<HTMLDivElement>(null);
  // undefined = ainda não respondeu; null = o jogador não entrou.
  const [read, setScreen] = useState<SimScreen | null | undefined>(undefined);
  // Parado, a última leitura não vale mais.
  const screen = up ? read : null;
  const hosted = screen?.window ?? null;
  const [clicked, setJoining] = useState(false);
  const joining = clicked || entering;
  // Quem clicou para entrar quer jogar: a tela já recebe o teclado. Quando é o agente que entra, ele fica onde está.
  const keyboard = useRef(false);
  const placeRef = useRef(() => {});

  const join = async () => {
    setJoining(true);
    keyboard.current = true;
    try {
      await joinSim(player);
    } catch (e) {
      keyboard.current = false;
      onNotice(String((e as Error).message ?? e), true);
    } finally {
      setJoining(false);
    }
  };

  useEffect(() => {
    if (!up) return;
    let live = true;
    let timer = 0;
    setScreen(undefined);
    const tick = async () => {
      // Minimizada, ninguém vê: sem pergunta, a tela para de desenhar o mundo. O aviso de daemon fora do ar já vem do status.
      const next = document.hidden ? undefined : await getSimScreen(player).catch(() => undefined);
      if (!live) return;
      if (next !== undefined) setScreen(next);
      placeRef.current();
      timer = window.setTimeout(tick, next ? 150 : 300);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [player, up]);

  useEffect(() => {
    if (!inTauri || hosted === null) return;
    const area = areaRef.current!;
    let last = "";
    const place = (placeRef.current = () => {
      const rect = rectOf(area);
      if (JSON.stringify(rect) === last || rect.width < 1) return;
      last = JSON.stringify(rect);
      dockScreen(player, hosted, rect, keyboard.current).catch(() => (last = ""));
      keyboard.current = false;
    });
    place();
    // O ícone Draw por cima da tela; ao soltá-la, o backend o esconde.
    openActions(player).catch((e) => onNotice(String(e?.message ?? e), true));
    void setSimView(player, { ratio: window.devicePixelRatio }).catch(() => {});
    const observer = new ResizeObserver(place);
    observer.observe(area);
    return () => {
      placeRef.current = () => {};
      observer.disconnect();
      void undockScreen(player, hosted);
    };
  }, [hosted, player, onNotice]);

  // F8 fora da tela (na lateral, nos logs) abre o console do primeiro jogador do palco e leva o teclado para ele.
  useEffect(() => {
    if (!inTauri || !first || hosted === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F8" || e.repeat) return;
      e.preventDefault();
      void setSimView(player, { console: true }).catch(() => {});
      void dockScreen(player, hosted, rectOf(areaRef.current!), true).catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hosted, player, first]);

  const choose = (view: Partial<SimView> & { city?: true }) => void setSimView(player, view).catch((e) => onNotice(String(e.message ?? e), true));
  const place = screen && `${[screen.x, screen.y, screen.z].map((n) => n.toFixed(2)).join(", ")}, ${screen.heading.toFixed(0)}°`;
  const { interfaces = true, follow = true } = screen?.view ?? {};

  return (
    <section className="slot sim-slot" aria-label={`Player ${player}`} data-player={player} data-docked={screen ? "" : undefined} data-playing={screen?.playing || undefined}>
      <header className="bar" onDoubleClick={(e) => players.length > 1 && !(e.target as Element).closest("button, .sim-coords") && onExpand(expanded ? null : player)}>
        <span className="slot-name" title={`Player ${player}`}>
          <Icon name="player" />
          {player}
        </span>
        {screen?.loading && (
          <span className="sim-loading">
            <span className="spinner" />
            Loading…
          </span>
        )}
        {screen && !screen.loading && (
          <>
            {hosted !== null && (
              <span
                className="sim-keys"
                role="img"
                data-on={screen.playing || undefined}
                aria-label={screen.playing ? "Keyboard on" : "Keyboard off"}
                title={screen.playing ? "Keyboard on: what you type goes to this player. F8 opens the console" : "Keyboard off: click the view to play"}
              >
                <Icon name="keyboard" />
              </span>
            )}
            <span className="sim-coords" title={`Player position (x, y, z, heading): ${place}`}>
              {place}
            </span>
            {!screen.map && (
              <span
                className="sim-unknown"
                role="img"
                aria-label="No collision here"
                title="No collision here: no resource brings a readable map for this place, so walls and floors are unknown"
              >
                <Icon name="warning" />
              </span>
            )}
          </>
        )}
        <span className="sim-tools">
          {expanded && players.length > 1 && (
            <span className="tools" role="group" aria-label="Player on screen">
              {players.map((n) => (
                <Tool key={n} label={`Player ${n}`} pressed={n === player} onClick={() => onExpand(n)}>
                  {n}
                </Tool>
              ))}
            </span>
          )}
          <span className="tools" role="group" aria-label="View">
            <Tool label="Camera" hint="the world from behind the player, or through the camera of a script. Drag to look around, scroll to move closer" pressed={follow} disabled={!screen} onClick={() => choose({ follow: true })}>
              <Icon name="camera" />
            </Tool>
            <Tool label="Map" hint="the player from above. Drag to move it, scroll to zoom, click to set the waypoint. In the game, Esc or P opens the map too" pressed={!follow} disabled={!screen} onClick={() => choose({ follow: false })}>
              <Icon name="map" />
            </Tool>
            <Tool label="City" hint="the whole map" disabled={!screen} onClick={() => choose({ city: true })}>
              <Icon name="globe" />
            </Tool>
          </span>
          <span className="tools">
            <Tool label="Interfaces" hint="show the script interfaces over the view" pressed={interfaces} disabled={!screen} onClick={() => choose({ interfaces: !interfaces })}>
              <Icon name="layers" />
            </Tool>
          </span>
          {players.length > 1 && (
            <span className="tools">
              <Tool label={expanded ? "Show all players" : `Expand player ${player}`} onClick={() => onExpand(expanded ? null : player)}>
                <Icon name={expanded ? "shrink" : "expand"} />
              </Tool>
            </span>
          )}
        </span>
      </header>
      <div ref={areaRef} className="slot-area">
        {!screen && entering && (
          <div className="stage-empty">
            <span className="spinner" />
            <p>Player {player} is joining…</p>
          </div>
        )}
        {screen === null && !entering && (
          <div className="stage-empty">
            <h2>{up ? `Player ${player} is not in the emulator` : "Emulator stopped"}</h2>
            <p>Your scripts run here without FiveM, on a copy of your database.</p>
            <button className="btn primary" onClick={join} disabled={joining}>
              {joining ? "Joining…" : `Join as player ${player}`}
            </button>
          </div>
        )}
        {screen && hosted === null && (
          <div className="stage-empty">
            <h2>Player {player} has no window to show</h2>
            <p>The interfaces could not open in a window, so only the agent can use them. The emulator log says why. Stop and start the emulator to try again.</p>
          </div>
        )}
      </div>
    </section>
  );
}
