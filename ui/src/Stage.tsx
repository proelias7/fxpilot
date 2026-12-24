import { ReactNode, useLayoutEffect, useRef, useState } from "react";

// Vão entre as telas, em px. A janela do game cobre o HTML embaixo dela: o ponteiro só pega a divisória no vão.
const GAP = 8;
// O menor lugar de um jogador, em px: na largura ainda cabem os botões da barra dele.
const MIN = { cols: 264, rows: 120 };
// O que a moldura do lugar tira da altura da tela: a barra e a folga embaixo.
const BAR = 44;
const KEY = "stageSizes";

/** Quantas telas há em cada linha: [2, 2] são quatro em quadrado, e [3], três lado a lado. */
type Shape = number[];
/** A parte de cada linha e, dentro dela, a de cada tela; cada lista soma 1. */
type Sizes = { rows: number[]; cols: number[][] };

const equal = (n: number) => Array.from({ length: n }, () => 1 / n);
const equalSizes = (shape: Shape): Sizes => ({ rows: equal(shape.length), cols: shape.map(equal) });

function loadSizes(): Record<string, Sizes> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

/** A divisão do palco em que a menor tela, em 16:9, fica maior. Duas ficam lado a lado, a não ser num palco em pé. */
function shapeFor(count: number, width: number, height: number): Shape {
  if (count === 1) return [1];
  if (count === 2) return width > height ? [2] : [1, 1];
  const shapes = count === 3 ? [[3], [2, 1], [1, 1, 1]] : [[4], [2, 2], [1, 1, 1, 1]];
  const scale = (shape: Shape) => Math.min(width / Math.max(...shape), ((height / shape.length - BAR) * 16) / 9);
  return shapes.reduce((best, shape) => (scale(shape) > scale(best) ? shape : best));
}

/** O começo e o tamanho de uma parte, em CSS, já sem os vãos. */
function span(parts: number[], index: number): [string, string] {
  const room = `(100% - ${GAP * (parts.length - 1)}px)`;
  const before = parts.slice(0, index).reduce((sum, p) => sum + p, 0);
  return [`calc(${room} * ${before} + ${GAP * index}px)`, `calc(${room} * ${parts[index]})`];
}

/**
 * O palco: de um a quatro lugares, com divisórias que mudam o tamanho de cada um. Os lugares são irmãos em posição
 * absoluta, e não linhas de verdade: mudar de divisão não remonta nenhum, o que soltaria a janela encaixada nele.
 */
export default function Stage({ slots }: { slots: { id: number; node: ReactNode }[] }) {
  const ref = useRef<HTMLElement>(null);
  const [area, setArea] = useState({ width: 1, height: 1 });
  const [saved, setSaved] = useState(loadSizes);

  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setArea({ width: el.clientWidth || 1, height: el.clientHeight || 1 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const shape = shapeFor(slots.length, area.width, area.height);
  const key = shape.join("-");
  const sizes = saved[key] ?? equalSizes(shape);
  const save = (next: Sizes) =>
    setSaved((old) => {
      const all = { ...old, [key]: next };
      localStorage.setItem(KEY, JSON.stringify(all));
      return all;
    });

  /** Move a divisória depois da parte `index` até `px` do começo dela; só as duas vizinhas mudam. */
  const move = (parts: number[], index: number, px: number, total: number, min: number) => {
    const room = total - GAP * (parts.length - 1);
    const pair = parts[index] + parts[index + 1];
    const least = Math.min(min / room, pair / 2);
    const size = Math.min(pair - least, Math.max(least, px / room));
    return parts.map((p, i) => (i === index ? size : i === index + 1 ? pair - size : p));
  };

  const places = shape.flatMap((count, row) => Array.from({ length: count }, (_, col) => ({ row, col })));
  const dividers = [
    ...shape.slice(1).map((_, row) => ({ row, col: null })),
    ...shape.flatMap((count, row) => Array.from({ length: count - 1 }, (_, col) => ({ row, col }))),
  ];

  return (
    <main className="stage" ref={ref}>
      {slots.map(({ id, node }, i) => {
        const { row, col } = places[i];
        const [top, height] = span(sizes.rows, row);
        const [left, width] = span(sizes.cols[row], col);
        return (
          <div key={id} className="cell" style={{ top, left, width, height }}>
            {node}
          </div>
        );
      })}
      {dividers.map(({ row, col }) => {
        const [top, height] = span(sizes.rows, row);
        const parts = col === null ? sizes.rows : sizes.cols[row];
        const index = col ?? row;
        const [from, size] = span(parts, index);
        const edge = `calc(${from} + ${size})`;
        const total = col === null ? area.height : area.width;
        const resize = (next: number[]) => save(col === null ? { ...sizes, rows: next } : { ...sizes, cols: sizes.cols.map((c, i) => (i === row ? next : c)) });
        const resizeTo = (px: number) => resize(move(parts, index, px, total, col === null ? MIN.rows : MIN.cols));
        return (
          <Divider
            key={`${row}/${col}`}
            label="Resize the players"
            stacked={col === null}
            style={col === null ? { top: edge, left: 0, width: "100%", height: GAP } : { left: edge, top, height, width: GAP }}
            size={parts[index] * (total - GAP * (parts.length - 1))}
            share={parts[index]}
            onResize={resizeTo}
            onReset={() => resize(equal(parts.length))}
          />
        );
      })}
    </main>
  );
}

type DividerProps = {
  label: string;
  /** Entre uma parte em cima e outra embaixo; senão, entre duas lado a lado. */
  stacked: boolean;
  style?: React.CSSProperties;
  /** Tamanho, em px, da parte antes dela. */
  size: number;
  share: number;
  onResize: (px: number) => void;
  onReset: () => void;
};

/** A divisória de duas partes: arrastar ou as setas mudam o tamanho, e o duplo clique as iguala. */
export function Divider({ label, stacked, style, size, share, onResize, onReset }: DividerProps) {
  // Distância entre o ponteiro e o tamanho da parte no início do arraste; null = parada.
  const grab = useRef<number | null>(null);
  const along = (e: React.PointerEvent) => (stacked ? e.clientY : e.clientX);
  return (
    <div
      className="divider"
      role="separator"
      aria-label={label}
      aria-orientation={stacked ? "horizontal" : "vertical"}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      style={style}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        grab.current = along(e) - size;
      }}
      onPointerMove={(e) => grab.current !== null && onResize(along(e) - grab.current)}
      onLostPointerCapture={() => (grab.current = null)}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = { [stacked ? "ArrowUp" : "ArrowLeft"]: -24, [stacked ? "ArrowDown" : "ArrowRight"]: 24 }[e.key];
        if (!step) return;
        e.preventDefault();
        onResize(size + step);
      }}
    />
  );
}
