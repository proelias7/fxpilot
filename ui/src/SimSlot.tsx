import { useEffect, useRef, useState } from "react";
import { FPS, Fps, Player, Rect, SimScreen, SimView, dockScreen, getSimScreen, getUsage, inTauri, joinSim, setMeter, setSimView, undockScreen } from "./api";
import AskBar from "./Ask";
import { Icon, Tool } from "./Icon";
import { latest } from "./latest";

/** O maior 16:9 que cabe na área, em pixels da tela. */
function rectOf(area: HTMLElement): Rect {
  const r = area.getBoundingClientRect();
  const width = Math.min(r.width, (r.height * 16) / 9);
  const height = (width * 9) / 16;
  const k = window.devicePixelRatio;
  const [left, top] = [r.left + (r.width - width) / 2, r.top + (r.height - height) / 2];
  return { x: Math.round(left * k), y: Math.round(top * k), width: Math.round(width * k), height: Math.round(height * k) };
}

/** A posição do jogador: um clique copia "x, y, z, h", pronto para um vec4. */
function Coords({ screen, onNotice }: { screen: SimScreen; onNotice: Props["onNotice"] }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const xyz = [screen.x, screen.y, screen.z].map((n) => n.toFixed(2)).join(", ");
  const copy = () =>
    navigator.clipboard.writeText(`${xyz}, ${screen.heading.toFixed(2)}`).then(
      () => setCopied(true),
      (e) => onNotice(`Could not copy the position: ${e.message ?? e}`, true),
    );
  return (
    <button className="sim-coords" data-copied={copied || undefined} onClick={copy} aria-label={copied ? "Position copied" : "Copy position"} title={`Copy position (x, y, z, heading): ${xyz}, ${screen.heading.toFixed(2)}`}>
      <span className="sim-xyz">
        {xyz}, {screen.heading.toFixed(0)}°
      </span>
      <Icon name={copied ? "check" : "copy"} />
    </button>
  );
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
  /** O limite de FPS, o mesmo para todas as telas. */
  fps: Fps;
  onFps: (fps: Fps) => void;
  /** Se os mapas das resources vêm com as texturas, em todas as telas. */
  textures: boolean;
  onTextures: (on: boolean) => void;
  /** Sem som. Só a tela se cala: para os scripts, o som tocou. */
  muted: boolean;
  onMute: (muted: boolean) => void;
  /** Esta tela passou a ser a em uso: ganhou o teclado ou um clique na barra. */
  onSelect: (player: Player) => void;
  onNotice: (text: string, error: boolean) => void;
};

/**
 * Lugar de um jogador do emulador no palco. A tela dele é uma janela do próprio emulador, com as NUIs de verdade sobre o
 * mundo dele (sim/src/page/root.js): aqui ela só ganha lugar, e o mouse e o teclado vão do Windows direto para ela.
 */
export default function SimSlot({ player, up, entering, first, players, expanded, onExpand, fps, onFps, textures, onTextures, muted, onMute, onSelect, onNotice }: Props) {
  const areaRef = useRef<HTMLDivElement>(null);
  // undefined = ainda não respondeu; null = o jogador não entrou.
  const [read, setScreen] = useState<SimScreen | null | undefined>(undefined);
  // Parado, a última leitura não vale mais.
  const screen = up ? read : null;
  const hosted = screen?.window ?? null;
  const playing = screen?.playing ?? false;
  useEffect(() => {
    if (playing) onSelect(player);
  }, [playing, player, onSelect]);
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

  // Vem antes do encaixe, que espera por ele: a tela só ganha som ao entrar no palco, e a de um mudo já entra calada.
  const hushed = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (hosted !== null) hushed.current = setSimView(player, { muted }).catch(() => {});
  }, [hosted, player, muted]);

  useEffect(() => {
    if (!inTauri || hosted === null) return;
    const area = areaRef.current!;
    const ready = hushed.current;
    let live = true;
    let last = "";
    const place = (placeRef.current = latest(async () => {
      await ready;
      const rect = rectOf(area);
      if (!live || JSON.stringify(rect) === last || rect.width < 1) return;
      last = JSON.stringify(rect);
      const focus = keyboard.current;
      keyboard.current = false;
      return dockScreen(player, hosted, rect, focus).catch(() => void (last = ""));
    }));
    place();
    void setSimView(player, { ratio: window.devicePixelRatio }).catch(() => {});
    const observer = new ResizeObserver(place);
    observer.observe(area);
    return () => {
      live = false;
      placeRef.current = () => {};
      observer.disconnect();
      void undockScreen(player, hosted);
    };
  }, [hosted, player]);

  useEffect(() => {
    if (hosted !== null) void setSimView(player, { fps }).catch(() => {});
  }, [hosted, player, fps]);

  useEffect(() => {
    if (hosted !== null) void setSimView(player, { textures }).catch(() => {});
  }, [hosted, player, textures]);

  // O medidor por cima da tela. A CPU e a RAM são do fxpilot inteiro: só a primeira tela as mostra, e as outras, o FPS delas.
  useEffect(() => {
    if (!inTauri || hosted === null) return;
    let live = true;
    let timer = 0;
    const tick = async () => {
      if (!document.hidden) await setMeter(player, first ? await getUsage().catch(() => ({})) : {}).catch(() => {});
      if (live) timer = window.setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [hosted, player, first]);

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
  const { interfaces = true, follow = true } = screen?.view ?? {};

  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  // Fechado o campo, o teclado volta para a tela: quem pediu continua jogando.
  const endAsk = () => {
    setAsking(false);
    if (inTauri && hosted !== null) void dockScreen(player, hosted, rectOf(areaRef.current!), true).catch(() => {});
  };

  return (
    <section className="slot sim-slot" aria-label={`Player ${player}`} data-player={player} data-docked={screen ? "" : undefined} data-playing={playing || undefined} onPointerDown={() => onSelect(player)}>
      <header className="bar" onDoubleClick={(e) => players.length > 1 && !(e.target as Element).closest("button, input, label") && onExpand(expanded ? null : player)}>
        <span className="slot-name" title={`Player ${player}`}>
          <Icon name="player" />
          {player}
        </span>
        {asking && screen ? (
          <AskBar player={player} env="sim" note={note} onNote={setNote} onClose={endAsk} onNotice={onNotice} />
        ) : (
          <>
            {screen?.loading && (
              <span className="sim-loading">
                <span className="spinner" />
                Loading…
              </span>
            )}
            {screen && !screen.loading && (
              <>
                <Coords screen={screen} onNotice={onNotice} />
                {playing && (
                  <span className="sim-keys" role="img" aria-label="Keyboard on" title="Keyboard on: what you type goes to this player. F8 opens the console">
                    <Icon name="keyboard" />
                  </span>
                )}
              </>
            )}
            <span className="sim-tools">
              {expanded && players.length > 1 && (
                <span className="seg" role="group" aria-label="Player on screen">
                  {players.map((n) => (
                    <Tool key={n} label={`Player ${n}`} pressed={n === player} onClick={() => onExpand(n)}>
                      {n}
                    </Tool>
                  ))}
                </span>
              )}
              {screen && (
                <span className="seg" role="group" aria-label="View">
                  <Tool label="Camera" hint="the world from behind the player, or through the camera of a script. Drag to look around, or press the Control icon on the screen to give your mouse to the player, until Ctrl+Alt. Scroll to move closer, up to first person (V also changes the camera)" pressed={follow} onClick={() => choose({ follow: true })}>
                    <Icon name="camera" />
                  </Tool>
                  <Tool label="Map" hint="the player from above. Drag to move it, scroll to zoom, click to set the waypoint. In the game, Esc or P opens the map too" pressed={!follow} onClick={() => choose({ follow: false })}>
                    <Icon name="map" />
                  </Tool>
                </span>
              )}
              <span className="tools">
                {screen && (
                  <>
                    <Tool label="Ask Claude" hint="say what you need in the game, like a weapon, money or a car. It goes with this player and where they are" onClick={() => setAsking(true)}>
                      <Icon name="chat" />
                    </Tool>
                    <Tool
                      label={`FPS limit: ${fps}`}
                      hint="click to switch between 30 and 60. It applies to every player and to their scripts, as in the game. 30 uses less CPU"
                      onClick={() => onFps(FPS[(FPS.indexOf(fps) + 1) % FPS.length])}
                    >
                      <span className="sim-fps">{fps}</span>
                    </Tool>
                    <Tool label="Map textures" hint="turn them off to load the maps of your resources faster, with the shapes only. It applies to every player" pressed={textures} onClick={() => onTextures(!textures)}>
                      <Icon name="image" />
                    </Tool>
                    <Tool label={`Mute player ${player}`} hint="silences only this screen. The scripts keep playing their sounds as if it were on" pressed={muted} onClick={() => onMute(!muted)}>
                      <Icon name={muted ? "muted" : "sound"} />
                    </Tool>
                    <Tool label="City" hint="the whole map" onClick={() => choose({ city: true })}>
                      <Icon name="globe" />
                    </Tool>
                    <Tool label="Interfaces" hint="show the script interfaces over the view" pressed={interfaces} onClick={() => choose({ interfaces: !interfaces })}>
                      <Icon name="layers" />
                    </Tool>
                  </>
                )}
                {players.length > 1 && (
                  <Tool label={expanded ? "Show all players" : `Expand player ${player}`} onClick={() => onExpand(expanded ? null : player)}>
                    <Icon name={expanded ? "shrink" : "expand"} />
                  </Tool>
                )}
              </span>
            </span>
          </>
        )}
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
