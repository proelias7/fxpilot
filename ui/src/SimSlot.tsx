import { useEffect, useRef, useState } from "react";
import { Player, Rect, SimScreen, SimView, dockScreen, getSimScreen, inTauri, joinSim, setSimView, undockScreen } from "./api";

/** O maior 16:9 que cabe na área, em pixels da tela. */
function rectOf(area: HTMLElement): Rect {
  const r = area.getBoundingClientRect();
  const width = Math.min(r.width, (r.height * 16) / 9);
  const height = (width * 9) / 16;
  const k = window.devicePixelRatio;
  const [left, top] = [r.left + (r.width - width) / 2, r.top + (r.height - height) / 2];
  return { x: Math.round(left * k), y: Math.round(top * k), width: Math.round(width * k), height: Math.round(height * k) };
}

/**
 * Lugar do simulador no palco. A tela do jogador é uma janela do próprio simulador, com as NUIs de verdade sobre o
 * mundo dele (sim/src/page/root.js): aqui ela só ganha lugar, e o mouse e o teclado vão do Windows direto para ela.
 */
export default function SimSlot({ up, onNotice }: { up: boolean; onNotice: (text: string, error: boolean) => void }) {
  const areaRef = useRef<HTMLDivElement>(null);
  const [player, setPlayer] = useState<Player>(1);
  // undefined = ainda não respondeu; null = o jogador não entrou.
  const [read, setScreen] = useState<SimScreen | null | undefined>(undefined);
  // Parado, a última leitura não vale mais.
  const screen = up ? read : null;
  const hosted = screen?.window ?? null;
  const [joining, setJoining] = useState(false);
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
      timer = window.setTimeout(tick, next ? 150 : 1000);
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
      dockScreen(hosted, rect, keyboard.current).catch(() => (last = ""));
      keyboard.current = false;
    });
    place();
    void setSimView(player, { ratio: window.devicePixelRatio }).catch(() => {});
    const observer = new ResizeObserver(place);
    observer.observe(area);
    return () => {
      placeRef.current = () => {};
      observer.disconnect();
      void undockScreen(hosted);
    };
  }, [hosted, player]);

  const choose = (view: Partial<SimView> & { city?: true }) => void setSimView(player, view).catch((e) => onNotice(String(e.message ?? e), true));
  const place = screen && `${[screen.x, screen.y, screen.z].map((n) => n.toFixed(2)).join(", ")}, ${screen.heading.toFixed(0)}°`;
  const { interfaces = true, follow = true } = screen?.view ?? {};

  return (
    <section className="slot" aria-label="Emulator" data-docked={screen ? "" : undefined}>
      <header className="slot-bar sim-bar">
        <span className="slot-name">Emulator</span>
        {screen && (
          <span className="sim-place">
            <span className="sim-coords" title={`Player position (x, y, z, heading): ${place}`}>
              {place}
            </span>
            {!screen.map && (
              <span
                className="sim-unknown"
                role="img"
                aria-label="No collision here"
                title="No collision here: no resource brings a readable map for this place, so walls and floors are unknown"
              />
            )}
          </span>
        )}
        {screen && hosted !== null && (
          <span className="sim-keys" data-on={screen.playing || undefined}>
            {screen.playing ? "Keyboard on" : "Click the view to play"}
          </span>
        )}
        <span className="sim-tools">
          <span role="group" aria-label="Player">
            {([1, 2] as const).map((n) => (
              <button key={n} aria-pressed={player === n} aria-label={`Player ${n}`} title={`Player ${n}`} onClick={() => setPlayer(n)}>
                P{n}
              </button>
            ))}
          </span>
          <span role="group" aria-label="View">
            <button aria-pressed={interfaces} onClick={() => choose({ interfaces: !interfaces })} disabled={!screen} title="Show the script interfaces over the view">
              Interfaces
            </button>
            <button aria-pressed={follow} onClick={() => choose({ follow: true })} disabled={!screen} title="See the world from behind the player, or through the camera of a script. Drag to look around, scroll to move closer">
              Camera
            </button>
            <button aria-pressed={!follow} onClick={() => choose({ follow: false })} disabled={!screen} title="See the player from above, on the map. Drag to move it, scroll to zoom, click to set the waypoint. In the game, Esc or P opens the map too">
              Map
            </button>
            <button onClick={() => choose({ city: true })} disabled={!screen} title="Show the whole map">
              City
            </button>
          </span>
        </span>
      </header>
      <div ref={areaRef} className="slot-area">
        {screen === null && (
          <div className="stage-empty">
            <h2>{up ? `Player ${player} is not in the emulator` : "Emulator stopped"}</h2>
            <p>Your scripts run here without FiveM, on a copy of your database. The agent starts it when a test needs it.</p>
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
