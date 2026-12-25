import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { DrawingView, drawReady, drawingDelivered, drawingFrame, endDrawing, pasteInChat, sendDrawing, showDrawing } from "./api";
import Balloon from "./Balloon";
import { useDestinations } from "./Destination";
import { Point, Shape, Tool, fontSize, paint, target } from "./shapes";

const TOOLS: { id: Tool; label: string; key: string; icon: string }[] = [
  { id: "pen", label: "Pen", key: "1", icon: "M2.5 11.5c2-6 4-8 5-7s-3 6-1.5 7 3.5-3.5 4.5-3 0 3 3 2" },
  { id: "arrow", label: "Arrow", key: "2", icon: "M3 13L13 3M6.5 3H13v6.5" },
  { id: "box", label: "Box", key: "3", icon: "M4 3.5h8a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 11V5A1.5 1.5 0 0 1 4 3.5z" },
  { id: "text", label: "Text", key: "4", icon: "M3.5 5V3.5h9V5M8 3.5v9M6.3 12.5h3.4" },
];

const COLORS = [
  { value: "#ff3b4e", label: "Red" },
  { value: "#ffd23f", label: "Yellow" },
  { value: "#3ddc84", label: "Green" },
  { value: "#4cc2ff", label: "Blue" },
];

/** Largura máxima da imagem enviada: acima disso o modelo a reduziria de qualquer jeito. */
const MAX_SENT_WIDTH = 1600;

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not encode the image"))), type, quality));

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const chatText = (note: string, whose: string) =>
  `${note || "Look at what I marked on the game screen."}\n\n[Sent from fxpilot: the image is my drawing over the game screen (${whose}). The marks are mine, not part of the game.]`;

const NOT_SENT = { sent: false, copied: false, sentTo: null, problem: null };

type Session = { views: DrawingView[]; image: HTMLCanvasElement };

/**
 * Conteúdo da janela "draw", que o backend põe exatamente por cima das telas do palco: mostra a imagem
 * congelada delas e deixa desenhar em qualquer uma. Enviar entrega imagem e recado ao daemon, de onde o agente os lê.
 */
export default function Draw() {
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const off = listen<DrawingView[]>("draw-open", async ({ payload: views }) => {
      try {
        const buffer = await drawingFrame();
        const [width, height] = new Uint32Array(buffer, 0, 2);
        const image = document.createElement("canvas");
        image.width = width;
        image.height = height;
        image.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(buffer, 8), width, height), 0, 0);
        setSession({ views, image });
      } catch {
        void endDrawing(NOT_SENT);
      }
    });
    // O backend também encerra sozinho, quando o game sai do palco.
    const ended = listen("draw-ended", () => setSession(null));
    let live = true;
    void Promise.all([off, ended]).then(() => {
      if (live) void drawReady();
    });
    return () => {
      live = false;
      [off, ended].forEach((p) => void p.then((f) => f()));
    };
  }, []);
  return session && <Sheet {...session} />;
}

function Sheet({ views, image }: Session) {
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0].value);
  const [stroke, setStroke] = useState<Shape | null>(null);
  const [typing, setTyping] = useState<{ at: Point; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [atTop, setAtTop] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const destinations = useDestinations();
  // O aviso some quando a pessoa corrige o que faltava.
  useEffect(() => setError(null), [note, destinations.chosen?.id]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const ctx = canvasRef.current!.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    for (const s of stroke ? [...shapes, stroke] : shapes) paint(ctx, s, image.width);
  }, [image, shapes, stroke]);

  // Só aparece com a imagem já pintada: sem isso o game piscaria.
  useEffect(() => {
    showDrawing().catch(() => endDrawing(NOT_SENT));
  }, [image]);

  const at = (e: React.PointerEvent): Point => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * image.width) / r.width, y: ((e.clientY - r.top) * image.height) / r.height };
  };

  const withTyped = useCallback(
    (list: Shape[]) => (typing?.text.trim() ? [...list, { tool: "text" as const, color, points: [typing.at], text: typing.text.trim() }] : list),
    [typing, color],
  );
  const commitText = () => {
    setShapes(withTyped);
    setTyping(null);
  };

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || sending) return;
    // Sem o foco automático do clique, que tiraria o cursor do campo de texto recém-aberto.
    e.preventDefault();
    if (typing) return commitText();
    (document.activeElement as HTMLElement | null)?.blur();
    if (tool === "text") return setTyping({ at: at(e), text: "" });
    e.currentTarget.setPointerCapture(e.pointerId);
    setStroke({ tool, color, points: [at(e)] });
  };
  const move = (e: React.PointerEvent) => {
    if (!stroke) return;
    const p = at(e);
    setStroke({ ...stroke, points: tool === "pen" ? [...stroke.points, p] : [stroke.points[0], p] });
  };
  const up = () => {
    if (!stroke) return;
    const a = stroke.points[0];
    const moved = stroke.points.some((p) => Math.hypot(p.x - a.x, p.y - a.y) > 4);
    // Um clique parado com a caneta vira um ponto; seta e caixa sem tamanho não são nada.
    if (moved || tool === "pen") setShapes([...shapes, stroke]);
    setStroke(null);
  };

  const cancel = () => void endDrawing(NOT_SENT);

  const send = async () => {
    if (sending) return;
    const drawn = withTyped(shapes);
    // Sem pedido, o Claude que recebe adivinharia o que fazer; um texto escrito no desenho já é o pedido.
    if (!note.trim() && !drawn.some((s) => s.tool === "text")) return setError("Not sent: write what you want Claude to do.");
    const to = destinations.chosen;
    if (!to) return setError("Not sent: choose which conversation gets it, next to your message.");
    setSending(true);
    setError(null);
    // Só a tela em que se desenhou; se foram várias, a imagem inteira, com o nome de cada jogador.
    const { player, area, whole } = target(drawn, views, image);
    const k = Math.min(1, MAX_SENT_WIDTH / area.width);
    const out = document.createElement("canvas");
    out.width = Math.round(area.width * k);
    out.height = Math.round(area.height * k);
    const ctx = out.getContext("2d")!;
    ctx.scale(k, k);
    ctx.translate(-area.x, -area.y);
    ctx.drawImage(image, 0, 0);
    if (whole) for (const v of views) paint(ctx, { tool: "text", color: "#ffffff", points: [{ x: v.x + 12, y: v.y + 12 }], text: `Player ${v.player}` }, image.width);
    for (const s of drawn) paint(ctx, s, image.width);
    commitText();
    // A cópia serve a qualquer chat; se o Windows a negar, o envio ao agente segue igual.
    const copied = await navigator.clipboard.write([new ClipboardItem({ "image/png": toBlob(out, "image/png") })]).then(
      () => true,
      () => false,
    );
    try {
      const { sent_to, path } = await sendDrawing(player, await toBase64(await toBlob(out, "image/jpeg", 0.88)), note.trim(), to.kind === "chat" ? to.id : null);
      let sentTo = sent_to ?? null;
      let problem: string | null = null;
      if (to.kind === "chat" && !sentTo) problem = `"${to.title}" did not answer`;
      // Conversa na nuvem não tem como pedir o desenho ao daemon: vai pela janela do app.
      if (to.kind === "window") {
        const id = path.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
        // Já conta como entregue: enquanto cola, a tool de outro agente o levaria.
        await drawingDelivered(id, true).catch(() => undefined);
        try {
          if (!copied) throw new Error("Windows did not let fxpilot copy the image");
          sentTo = await pasteInChat(to.id, to.title, [chatText(note.trim(), whole ? "all players on screen, each one labeled" : `player ${player}`)], true);
        } catch (e) {
          await drawingDelivered(id, false).catch(() => undefined);
          problem = String((e as Error).message ?? e);
        }
      }
      await endDrawing({ sent: true, copied, sentTo, problem });
    } catch (e) {
      setError(`Not sent: ${(e as Error).message ?? e}.${copied ? " The image is on your clipboard, so you can paste it in the chat." : ""}`);
      setSending(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
      if (e.key === "Escape") return cancel();
      if (inField) return;
      if (e.ctrlKey && e.key.toLowerCase() === "z") setShapes((old) => old.slice(0, -1));
      else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) void send();
      else if (!e.ctrlKey && !e.altKey) {
        const picked = TOOLS.find((t) => t.key === e.key);
        if (picked) setTool(picked.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="sheet" data-tool={tool}>
      <canvas ref={canvasRef} width={image.width} height={image.height} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      {typing && (
        <input
          className="sheet-text"
          autoFocus
          aria-label="Text on the drawing"
          value={typing.text}
          onChange={(e) => setTyping({ ...typing, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // O foco passa ao balão ainda neste evento: sem isto o Enter cairia nele como quebra de linha.
              e.preventDefault();
              commitText();
            }
            // Esc aqui desiste só do texto, não do desenho.
            if (e.key === "Escape") {
              e.nativeEvent.stopImmediatePropagation();
              setTyping(null);
            }
          }}
          style={{
            left: `${(typing.at.x / image.width) * 100}%`,
            top: `${(typing.at.y / image.height) * 100}%`,
            color,
            fontSize: `${(fontSize(image.width) / image.width) * 100}vw`,
          }}
        />
      )}

      {/* Aparece junto do que acabou de ser desenhado, já com o cursor: digitar e Enter envia. */}
      {(shapes.length > 0 || note) && !typing && (
        <Balloon
          shapes={shapes}
          image={image}
          bar={barRef}
          barAtTop={atTop}
          away={stroke !== null}
          sending={sending}
          destinations={destinations}
          note={note}
          onNote={setNote}
          onSend={() => void send()}
          onUndo={() => setShapes((old) => old.slice(0, -1))}
        />
      )}

      {/* Some durante o traço, para dar para desenhar também embaixo dela. */}
      <div className="sheet-bar" ref={barRef} data-top={atTop ? "" : undefined} data-away={stroke ? "" : undefined}>
        {error && (
          <p className="sheet-error" role="alert">
            {error}
          </p>
        )}
        <div className="sheet-tools">
          <div className="sheet-group" role="group" aria-label="Tool">
            {TOOLS.map((t) => (
              <button key={t.id} className="icon-btn" aria-pressed={tool === t.id} onClick={() => setTool(t.id)} title={`${t.label} (${t.key})`} aria-label={t.label}>
                <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d={t.icon} />
                </svg>
              </button>
            ))}
          </div>
          <div className="sheet-group" role="group" aria-label="Color">
            {COLORS.map((c) => (
              <button key={c.value} className="swatch" aria-pressed={color === c.value} onClick={() => setColor(c.value)} title={c.label} aria-label={c.label} style={{ color: c.value }} />
            ))}
          </div>
          <div className="sheet-group">
            <button className="icon-btn" onClick={() => setShapes(shapes.slice(0, -1))} disabled={!shapes.length} title="Undo (Ctrl+Z)" aria-label="Undo">
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5.5 3L2.5 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H6" />
              </svg>
            </button>
            <button className="icon-btn" onClick={() => setAtTop(!atTop)} title={atTop ? "Move this bar down" : "Move this bar up"} aria-label={atTop ? "Move this bar down" : "Move this bar up"}>
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d={atTop ? "M4 6l4 4 4-4M3 13h10" : "M4 10l4-4 4 4M3 3h10"} />
              </svg>
            </button>
          </div>
          <div className="sheet-group sheet-end">
            <button className="btn" onClick={cancel} title="Esc">
              Cancel
            </button>
            <button className="btn primary" onClick={send} disabled={sending} title="Enter">
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
