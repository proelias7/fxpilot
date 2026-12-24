import { RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import DestinationPicker, { Destinations } from "./Destination";
import { Shape, fontSize } from "./shapes";

type Side = "right" | "left" | "below" | "above" | "over";
type Box = { left: number; top: number; right: number; bottom: number };
export type Place = { left: number; top: number; side: Side; tip: number };

const GAP = 14;
export const EDGE = 12;

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** Área do desenho em pixels da imagem. O texto cresce a partir do ponto clicado: a largura é estimada. */
function bounds(shape: Shape, imageWidth: number): Box {
  const xs = shape.points.map((p) => p.x);
  const ys = shape.points.map((p) => p.y);
  const font = shape.tool === "text" ? fontSize(imageWidth) : 0;
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs) + font * 0.6 * (shape.text?.length ?? 0),
    bottom: Math.max(...ys) + font,
  };
}

/** Primeiro lado de `target` em que o balão cabe dentro de `area`; sem nenhum, por cima dele. */
export function place(target: Box, size: { width: number; height: number }, area: Box): Place {
  const midX = (target.left + target.right) / 2;
  const midY = (target.top + target.bottom) / 2;
  const left = clamp(midX - size.width / 2, area.left, area.right - size.width);
  const top = clamp(midY - size.height / 2, area.top, area.bottom - size.height);
  const options: Place[] = [
    { side: "right", left: target.right + GAP, top, tip: midY - top },
    { side: "left", left: target.left - GAP - size.width, top, tip: midY - top },
    { side: "below", left, top: target.bottom + GAP, tip: midX - left },
    { side: "above", left, top: target.top - GAP - size.height, tip: midX - left },
  ];
  const fits = options.find((o) => o.left >= area.left && o.top >= area.top && o.left + size.width <= area.right && o.top + size.height <= area.bottom);
  const spot: Place = fits ?? { side: "over", left, top, tip: 0 };
  const length = spot.side === "right" || spot.side === "left" ? size.height : size.width;
  return { ...spot, tip: clamp(spot.tip, 16, length - 16) };
}

type FieldProps = {
  field: RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
  note: string;
  sending: boolean;
  onNote: (text: string) => void;
  onSend: () => void;
  /** Ctrl+Z sem texto para desfazer. */
  onUndo?: () => void;
};

/** O campo do recado e o botão de enviar, dentro de um balão. */
export function NoteField({ field, placeholder, note, sending, onNote, onSend, onUndo }: FieldProps) {
  return (
    <>
      <textarea
        ref={field}
        rows={1}
        placeholder={placeholder}
        aria-label="Message for Claude"
        value={note}
        readOnly={sending}
        onChange={(e) => onNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSend();
          }
          if (onUndo && e.ctrlKey && e.key.toLowerCase() === "z" && !note) {
            e.preventDefault();
            onUndo();
          }
        }}
      />
      <button className="icon-btn" onClick={onSend} disabled={sending} title="Send (Enter)" aria-label="Send to Claude">
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" />
        </svg>
      </button>
    </>
  );
}

type Props = {
  shapes: Shape[];
  image: HTMLCanvasElement;
  bar: RefObject<HTMLDivElement | null>;
  barAtTop: boolean;
  /** Durante um traço: quase invisível e sem receber o mouse. */
  away: boolean;
  sending: boolean;
  destinations: Destinations;
  note: string;
  onNote: (text: string) => void;
  onSend: () => void;
  onUndo: () => void;
};

/** Balão de recado ao lado do último desenho. */
export default function Balloon({ shapes, image, bar, barAtTop, away, sending, destinations, note, onNote, onSend, onUndo }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [spot, setSpot] = useState<Place | null>(null);
  const last = shapes[shapes.length - 1];

  useLayoutEffect(() => {
    const update = () => {
      const el = ref.current!;
      const sheet = el.parentElement!;
      const [width, height] = [sheet.clientWidth, sheet.clientHeight];
      const k = width / image.width;
      const b = last ? bounds(last, image.width) : { left: image.width / 2, right: image.width / 2, top: image.height / 2, bottom: image.height / 2 };
      const taken = (bar.current?.offsetHeight ?? 0) + 2 * EDGE;
      const area = { left: EDGE, right: width - EDGE, top: barAtTop ? taken : EDGE, bottom: height - (barAtTop ? EDGE : taken) };
      // Só a parte visível conta: um traço pode terminar fora da folha.
      const target = {
        left: clamp(b.left * k, 0, width),
        right: clamp(b.right * k, 0, width),
        top: clamp(b.top * k, 0, height),
        bottom: clamp(b.bottom * k, 0, height),
      };
      setSpot(place(target, { width: el.offsetWidth, height: el.offsetHeight }, area));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(ref.current!);
    observer.observe(ref.current!.parentElement!);
    return () => observer.disconnect();
  }, [last, image, bar, barAtTop]);

  // Cada desenho novo devolve o cursor ao balão.
  useEffect(() => field.current?.focus({ preventScroll: true }), [last]);

  return (
    <div
      ref={ref}
      className="balloon"
      data-side={spot?.side}
      data-away={away ? "" : undefined}
      style={{ left: spot?.left ?? 0, top: spot?.top ?? 0, ["--tip" as string]: `${spot?.tip ?? 0}px` }}
    >
      <NoteField field={field} placeholder="Tell Claude what to do here" note={note} sending={sending} onNote={onNote} onSend={onSend} onUndo={onUndo} />
      <DestinationPicker {...destinations} disabled={sending} onPicked={() => field.current?.focus()} />
    </div>
  );
}
