import { useEffect, useMemo, useRef, useState } from "react";
import { drawHud, drawWorld, wholeCity } from "../../sim/src/page/plan.js";
import { drawScene } from "../../sim/src/page/scene.js";
import { cityTile, forgetWanted } from "./cityMap";
import { InputEvent, Player, World, getSimWorld, joinSim } from "./api";
import { SCREEN, inputSender, modifiersOf, showScreen } from "./simScreen";

/** Zoom em pixels por metro na tela simulada, de 1920 pixels: ao entrar, a tela mostra uns 100 m de largura. */
const START = 20;
const CLOSEST = 80;
/** Até onde o meio da planta pode ir ao arrastar: a ilha e Cayo Perico. */
const EDGE = { left: -4500, right: 6000, bottom: -6500, top: 8000 };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Lugar do simulador no palco: o que está em volta do jogador visto de cima, com as NUIs dele por cima. */
export default function SimSlot({ up, onNotice }: { up: boolean; onNotice: (text: string, error: boolean) => void }) {
  const areaRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nuiRef = useRef<HTMLCanvasElement>(null);
  const [player, setPlayer] = useState<Player>(1);
  const [follow, setFollow] = useState(true);
  const [showNui, setShowNui] = useState(true);
  // Com o foco na vista, o teclado é do jogador simulado.
  const [playing, setPlaying] = useState(false);
  // undefined = ainda não respondeu; null = o jogador não entrou.
  const [read, setWorld] = useState<World | null | undefined>(undefined);
  // Parado, o último lugar lido não vale mais.
  const world = up ? read : null;
  const inside = !!world;
  const [wanted, setWanted] = useState(START);
  // O ponto do mundo no meio da planta, solta do jogador ao arrastar.
  const [center, setCenter] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  // A tela simulada cabe inteira na área, no meio; a planta segue pelos lados dela.
  const fit = Math.min(size.width / SCREEN.width, size.height / SCREEN.height) || 0.5;
  const screen = {
    x: (size.width - SCREEN.width * fit) / 2,
    y: (size.height - SCREEN.height * fit) / 2,
    width: SCREEN.width * fit,
    height: SCREEN.height * fit,
  };
  // De longe, até a ilha inteira caber.
  const min = size.height ? wholeCity(size.width, size.height).scale / fit : 0.02;
  const zoomed = clamp(wanted, min, CLOSEST);
  const scale = zoomed * fit;
  const zoomRef = useRef(zoomed);
  zoomRef.current = zoomed;

  // Muda quando chega um quadro do mapa: redesenha sem esperar o próximo estado do mundo.
  const [tiles, setTiles] = useState(0);
  const [joining, setJoining] = useState(false);
  const join = async () => {
    setJoining(true);
    try {
      await joinSim(player);
    } catch (e) {
      onNotice(String((e as Error).message ?? e), true);
    } finally {
      setJoining(false);
    }
  };

  useEffect(() => {
    if (!up) return;
    let live = true;
    let timer = 0;
    // As paredes só vêm de novo quando o jogador se afasta delas.
    let plan: World["plan"];
    setWorld(undefined);
    const tick = async () => {
      // O aviso de daemon fora do ar já vem do status.
      const next = await getSimWorld(player, zoomRef.current, plan?.at).catch(() => undefined);
      if (!live) return;
      if (next) setWorld({ ...next, plan: (plan = next.plan ?? plan) });
      else if (next === null) {
        plan = undefined;
        setWorld(null);
      }
      timer = window.setTimeout(tick, next && !document.hidden ? 60 : 1000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [player, up]);

  useEffect(() => {
    if (inside && showNui) return showScreen(nuiRef.current!, player);
  }, [player, inside, showNui]);

  const send = useMemo(() => inputSender(player), [player]);
  // O cursor só é da NUI quando um script o mostra (SetNuiFocus); fora disso, move a planta.
  const pointing = inside && showNui && !!world?.nui.cursor;
  const pointer = (type: "move" | "down" | "up" | "wheel", e: { clientX: number; clientY: number; buttons: number }, more: Partial<Extract<InputEvent, { x: number }>> = {}) => {
    const box = areaRef.current!.getBoundingClientRect();
    send({
      type,
      x: clamp((e.clientX - box.left - screen.x) / fit, 0, SCREEN.width - 1),
      y: clamp((e.clientY - box.top - screen.y) / fit, 0, SCREEN.height - 1),
      buttons: e.buttons,
      ...more,
    });
  };

  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    if (pointing) return pointer("wheel", event, { dx: event.deltaX, dy: event.deltaY });
    // A partir do que está na tela: passar do limite não acumula.
    zoomRef.current *= Math.exp(-event.deltaY / 500);
    setWanted(zoomRef.current);
  };
  const wheelRef = useRef(wheel);
  wheelRef.current = wheel;

  useEffect(() => {
    const area = areaRef.current!;
    const observer = new ResizeObserver(() => setSize({ width: area.clientWidth, height: area.clientHeight }));
    observer.observe(area);
    // O React registra onWheel como passivo, e a página rolaria junto.
    const onWheel = (event: WheelEvent) => wheelRef.current(event);
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      area.removeEventListener("wheel", onWheel);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const k = window.devicePixelRatio;
    canvas.width = size.width * k;
    canvas.height = size.height * k;
    if (!world) return;
    forgetWanted();
    const g = canvas.getContext("2d")!;
    const view = { x: screen.x * k, y: screen.y * k, width: screen.width * k, height: screen.height * k };
    // Um script com câmera própria (personagem, roupas, garagem) mostra quem ela filma, e não o mapa.
    if (world.scene && follow) drawScene(g, world.scene, view);
    else drawWorld(g, world, scale * k, (!follow && center) || world, (zoom, x, y) => cityTile(zoom, x, y, () => setTiles((n) => n + 1)), k);
    if (showNui) drawHud(g, world, view);
  }, [world, scale, center, follow, size, tiles, showNui]);

  const showCity = () => {
    const { x, y, scale } = wholeCity(size.width, size.height);
    setFollow(false);
    setCenter({ x, y });
    setWanted(scale / fit);
  };

  const toggleFollow = () => {
    setFollow(!follow);
    // Voltando da cidade inteira, o jogador seria só um ponto.
    if (!follow && zoomed < 2) setWanted(START);
  };

  const drag = (event: React.MouseEvent) => {
    if (!event.buttons || !world || (world.scene && follow)) return;
    const from = (!follow && center) || world;
    setFollow(false);
    setCenter({
      x: clamp(from.x - event.movementX / scale, EDGE.left, EDGE.right),
      y: clamp(from.y + event.movementY / scale, EDGE.bottom, EDGE.top),
    });
  };

  const key = (type: "keydown" | "keyup") => (e: React.KeyboardEvent) => {
    // Fechar a janela continua sendo do Windows, e colar vem pelo evento dele.
    if (!world || (e.altKey && e.code === "F4")) return;
    if (e.ctrlKey && !e.altKey && e.code === "KeyV") return;
    e.preventDefault();
    e.stopPropagation();
    send({ type, key: e.key, code: e.code, keyCode: e.keyCode, modifiers: modifiersOf(e), repeat: e.repeat });
  };

  const place = world && `${[world.x, world.y, world.z].map((n) => n.toFixed(2)).join(", ")}, ${world.heading.toFixed(0)}°`;

  return (
    <section className="slot" aria-label="Simulator" data-docked={world ? "" : undefined}>
      <header className="slot-bar sim-bar">
        <span className="slot-name">Simulator</span>
        {world && (
          <span className="sim-place">
            <span className="sim-coords" title={`Player position (x, y, z, heading): ${place}`}>
              {place}
            </span>
            {!world.map && (
              <span
                className="sim-unknown"
                role="img"
                aria-label="No collision here"
                title="No collision here: no resource brings a readable map for this place, so walls and floors are unknown"
              />
            )}
          </span>
        )}
        {world && (
          <span className="sim-keys" data-on={playing || undefined}>
            {playing ? "Keyboard on" : "Click the view to play"}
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
            <button aria-pressed={showNui} onClick={() => setShowNui(!showNui)} disabled={!world} title="Show the script interfaces over the view">
              Interfaces
            </button>
            <button aria-pressed={follow} onClick={toggleFollow} disabled={!world} title="Keep the player in the middle of the plan">
              Follow
            </button>
            <button onClick={showCity} disabled={!world} title="Show the whole map">
              City
            </button>
          </span>
        </span>
      </header>
      <div
        ref={areaRef}
        className="slot-area sim-area"
        role="application"
        aria-label="Simulated game: the world around the player seen from above, with the script interfaces over it"
        tabIndex={world ? 0 : -1}
        data-pointing={pointing || undefined}
        onFocus={(e) => e.target === e.currentTarget && setPlaying(true)}
        onBlur={() => {
          setPlaying(false);
          send({ type: "release" });
        }}
        onKeyDown={key("keydown")}
        onKeyUp={key("keyup")}
        onPaste={(e) => {
          e.preventDefault();
          send({ type: "text", text: e.clipboardData.getData("text") });
        }}
        // Soltar fora da área ainda chega aqui.
        onPointerDown={(e) => world && e.currentTarget.setPointerCapture(e.pointerId)}
        onMouseDown={(e) => pointing && pointer("down", e, { button: e.button, clicks: e.detail })}
        onMouseUp={(e) => pointing && pointer("up", e, { button: e.button, clicks: e.detail })}
        onMouseMove={(e) => (pointing ? pointer("move", e) : drag(e))}
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas ref={canvasRef} hidden={!world} />
        <canvas
          ref={nuiRef}
          className="sim-nui"
          width={SCREEN.width}
          height={SCREEN.height}
          hidden={!world || !showNui}
          style={{ left: screen.x, top: screen.y, width: screen.width, height: screen.height }}
        />
        {world === null && (
          <div className="stage-empty">
            <h2>{up ? `Player ${player} is not in the simulator` : "Simulator stopped"}</h2>
            <p>Your scripts run here without FiveM, on a copy of your database. The agent starts it when a test needs it.</p>
            <button className="btn primary" onClick={join} disabled={joining}>
              {joining ? "Joining…" : `Join as player ${player}`}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
