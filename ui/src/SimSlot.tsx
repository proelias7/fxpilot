import { useEffect, useRef, useState } from "react";
import { drawWorld, wholeCity } from "../../sim/src/page/plan.js";
import { cityTile, forgetWanted } from "./cityMap";
import { Player, World, getSimWorld, joinSim } from "./api";

/** Pixels por metro ao entrar: o tamanho real do desenho da cidade no nível mais detalhado, onde ele é nítido. */
const START = 0.66;
/** Mais perto que o dobro disso o desenho vira borrão; com a colisão do lugar, há o que ver de perto. */
const CLOSEST = 1.3;
const CLOSEST_WITH_MAP = 40;
/** Até onde o meio da planta pode ir ao arrastar: a ilha e Cayo Perico. */
const EDGE = { left: -4500, right: 6000, bottom: -6500, top: 8000 };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Lugar do simulador no palco: a planta 2D ao vivo do que está em volta do jogador simulado. */
export default function SimSlot({ up, onNotice }: { up: boolean; onNotice: (text: string, error: boolean) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [player, setPlayer] = useState<Player>(1);
  const [follow, setFollow] = useState(true);
  // undefined = ainda não respondeu; null = o jogador não entrou.
  const [read, setWorld] = useState<World | null | undefined>(undefined);
  // Parado, o último lugar lido não vale mais.
  const world = up ? read : null;
  // Pixels por metro e o ponto do mundo no meio da planta (solta do jogador ao arrastar).
  const [wanted, setWanted] = useState(START);
  const [center, setCenter] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  // De longe, até a ilha inteira caber. O limite de perto muda com o lugar, então vale na hora de desenhar.
  const min = size.height ? wholeCity(size.width, size.height).scale : 0.02;
  const scale = clamp(wanted, min, world?.map ? CLOSEST_WITH_MAP : CLOSEST);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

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
    setWorld(undefined);
    const tick = async () => {
      // O aviso de daemon fora do ar já vem do status.
      const next = await getSimWorld(player).catch(() => undefined);
      if (!live) return;
      if (next !== undefined) setWorld(next);
      timer = window.setTimeout(tick, next ? 200 : 1000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [player, up]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const observer = new ResizeObserver(() => setSize({ width: canvas.clientWidth, height: canvas.clientHeight }));
    observer.observe(canvas);
    // O React registra onWheel como passivo, e a página rolaria junto.
    const zoom = (event: WheelEvent) => {
      event.preventDefault();
      // A partir do que está na tela: passar do limite não acumula.
      scaleRef.current *= Math.exp(-event.deltaY / 500);
      setWanted(scaleRef.current);
    };
    canvas.addEventListener("wheel", zoom, { passive: false });
    return () => {
      observer.disconnect();
      canvas.removeEventListener("wheel", zoom);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const k = window.devicePixelRatio;
    canvas.width = size.width * k;
    canvas.height = size.height * k;
    if (!world) return;
    forgetWanted();
    drawWorld(canvas.getContext("2d")!, world, scale * k, (!follow && center) || world, (zoom, x, y) => cityTile(zoom, x, y, () => setTiles((n) => n + 1)), k);
  }, [world, scale, center, follow, size, tiles]);

  const showCity = () => {
    const { x, y, scale } = wholeCity(size.width, size.height);
    setFollow(false);
    setCenter({ x, y });
    setWanted(scale);
  };

  const toggleFollow = () => {
    setFollow(!follow);
    // Voltando da cidade inteira, o jogador seria só um ponto.
    if (!follow && scale < 0.3) setWanted(START);
  };

  const drag = (event: React.PointerEvent) => {
    if (!event.buttons || !world) return;
    const from = (!follow && center) || world;
    setFollow(false);
    setCenter({
      x: clamp(from.x - event.movementX / scale, EDGE.left, EDGE.right),
      y: clamp(from.y + event.movementY / scale, EDGE.bottom, EDGE.top),
    });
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
        <span className="sim-tools">
          <span role="group" aria-label="Player">
            {([1, 2] as const).map((n) => (
              <button key={n} aria-pressed={player === n} aria-label={`Player ${n}`} title={`Player ${n}`} onClick={() => setPlayer(n)}>
                P{n}
              </button>
            ))}
          </span>
          <span role="group" aria-label="View">
            <button aria-pressed={follow} onClick={toggleFollow} disabled={!world} title="Keep the player in the middle of the plan">
              Follow
            </button>
            <button onClick={showCity} disabled={!world} title="Show the whole map">
              City
            </button>
          </span>
        </span>
      </header>
      <div className="slot-area sim-area">
        <canvas
          ref={canvasRef}
          hidden={!world}
          role="img"
          aria-label="2D plan of the simulated world around the player"
          title="Drag to move, scroll to zoom"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={drag}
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
