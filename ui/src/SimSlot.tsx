import { useEffect, useRef, useState } from "react";
import { Fps, Player, Rect, SimScreen, SimView, Usage, dockScreen, getSimScreen, getUsage, inTauri, joinSim, measureSim, setSimView, undockScreen } from "./api";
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
  /** Se os mapas das resources vêm com as texturas, em todas as telas. */
  textures: boolean;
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
export default function SimSlot({ player, up, entering, first, players, expanded, onExpand, fps, textures, muted, onMute, onSelect, onNotice }: Props) {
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

  // O medidor da barra. A CPU e a RAM são do fxpilot inteiro: só a primeira tela as mostra, e as outras, o FPS delas.
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    if (hosted === null) return;
    let live = true;
    let timer = 0;
    const tick = async () => {
      if (!document.hidden) {
        void measureSim(player).catch(() => {});
        const now = first && inTauri ? await getUsage().catch(() => null) : null;
        if (live) setUsage(now);
      }
      if (live) timer = window.setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [hosted, player, first]);

  const mouse = screen?.mouse ?? "free";
  // O clique tirou o teclado da tela, e sem ele o Windows não prende o mouse nela.
  const control = async () => {
    const on = mouse === "free";
    try {
      if (on && inTauri && hosted !== null) await dockScreen(player, hosted, rectOf(areaRef.current!), true);
      // Na câmera livre o mouse é dela: pedir a do player a desfaria.
      await setSimView(player, on ? { ...(!free && { follow: true }), control: true } : { control: false });
    } catch (e) {
      onNotice(String((e as Error).message ?? e), true);
    }
  };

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
  const { interfaces = true, follow = true, free = false } = screen?.view ?? {};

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
                {playing && (
                  <span className="sim-keys" role="img" aria-label="Keyboard on" title="Keyboard on: what you type goes to this player. F8 opens the console">
                    <Icon name="keyboard" />
                  </span>
                )}
                <Coords screen={screen} onNotice={onNotice} />
              </>
            )}
            {screen && hosted !== null && (
              <span className="vitals" role="group" aria-label={`Control and usage of player ${player}`}>
                {!screen.loading && (
                  <Tool
                    label="Control"
                    hint={
                      mouse === "waiting"
                        ? `your mouse goes back to ${free ? "the free camera when the screen can take it" : "the player when the interface closes"}. Click to keep it free`
                        : `gives your mouse to ${free ? "the free camera: moving it looks around" : "the player: moving it turns the camera"}. Left Ctrl+Alt takes it back`
                    }
                    pressed={mouse !== "free"}
                    onClick={control}
                  >
                    <Icon name="game" />
                  </Tool>
                )}
                {mouse === "held" && <kbd title="Left Ctrl+Alt gives the mouse back">Ctrl+Alt</kbd>}
                {screen.fps !== undefined && (
                  <span className="vital" title="Frames per second of this player's screen">
                    <b>FPS</b> {screen.fps}
                  </span>
                )}
                {usage?.cpu != null && (
                  <span className="vital" data-whole="" title="CPU that the whole fxpilot uses">
                    <b>CPU</b> {Math.round(usage.cpu)}%
                  </span>
                )}
                {usage && (
                  <span className="vital" data-whole="" title="Memory that the whole fxpilot uses">
                    <b>RAM</b> {(usage.memory_mb / 1024).toFixed(1)} GB
                  </span>
                )}
              </span>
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
                  <Tool label="Camera" hint="the world from behind the player, or through the camera of a script. Drag to look around, or press Control to give your mouse to the player, until Ctrl+Alt. Scroll to move closer, up to first person (V also changes the camera)" pressed={follow && !free} onClick={() => choose({ follow: true })}>
                    <Icon name="camera" />
                  </Tool>
                  <Tool
                    label="Free camera"
                    hint="the camera leaves the player, who stays still. Drag to look around, W A S D to fly, E and Q for up and down, Shift to go faster, scroll to change the speed. Esc goes back to the player"
                    pressed={free}
                    onClick={() => {
                      choose({ free: true });
                      // Quem a escolheu vai voar: a tela já recebe o teclado.
                      if (inTauri && hosted !== null) void dockScreen(player, hosted, rectOf(areaRef.current!), true).catch(() => {});
                    }}
                  >
                    <Icon name="freecam" />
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
