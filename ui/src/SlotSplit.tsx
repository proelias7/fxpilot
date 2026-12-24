import { useEffect, useRef, useState } from "react";

const KEY = "splitPlayers";
const DEFAULT = 50;
// O menor lugar de cada jogador, em px: lado a lado, ainda cabem os botões da barra dele.
const MIN = { row: 264, column: 120 };

/**
 * Divisória entre os lugares dos dois jogadores, lado a lado ou empilhados (o CSS decide pela forma do palco). Ela diz
 * ao palco, em --first, a parte do primeiro. A janela do game cobre o HTML embaixo dela, então o ponteiro só a pega no vão.
 */
export default function SlotSplit() {
  const ref = useRef<HTMLDivElement>(null);
  // Distância entre o ponteiro e o fim do primeiro lugar no início do arraste; null = parado.
  const grab = useRef<number | null>(null);
  const [first, setFirst] = useState(() => Number(localStorage.getItem(KEY)) || DEFAULT);

  useEffect(() => {
    localStorage.setItem(KEY, String(first));
    ref.current!.parentElement!.style.setProperty("--first", String(first));
  }, [first]);

  /** O sentido em que os lugares estão, o tamanho do primeiro e o dos dois juntos. */
  const measure = () => {
    const el = ref.current!;
    const row = getComputedStyle(el.parentElement!).flexDirection === "row";
    const size = (e: Element) => (row ? e.getBoundingClientRect().width : e.getBoundingClientRect().height);
    const before = size(el.previousElementSibling!);
    return { row, before, total: before + size(el.nextElementSibling!) };
  };
  const resizeTo = (px: number) => {
    const { row, total } = measure();
    const min = Math.min(row ? MIN.row : MIN.column, total / 2);
    setFirst((Math.min(total - min, Math.max(min, px)) / total) * 100);
  };
  const along = (e: React.PointerEvent) => (measure().row ? e.clientX : e.clientY);

  return (
    <div
      ref={ref}
      className="slot-split"
      role="separator"
      aria-label="Resize the players"
      aria-valuenow={Math.round(first)}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        grab.current = along(e) - measure().before;
      }}
      onPointerMove={(e) => grab.current !== null && resizeTo(along(e) - grab.current)}
      onLostPointerCapture={() => (grab.current = null)}
      onDoubleClick={() => setFirst(DEFAULT)}
      onKeyDown={(e) => {
        const { row, before } = measure();
        const step = { [row ? "ArrowLeft" : "ArrowUp"]: -24, [row ? "ArrowRight" : "ArrowDown"]: 24 }[e.key];
        if (!step) return;
        e.preventDefault();
        resizeTo(before + step);
      }}
    />
  );
}
