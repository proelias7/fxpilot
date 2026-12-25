import { RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Env, Source, drawingDelivered, pasteInChat, sendLogExcerpt } from "./api";
import DestinationPicker, { useDestinations } from "./Destination";
import { EDGE, NoteField, Place, clamp, place } from "./Balloon";

export type Excerpt = { text: string; range: Range };

/** O trecho do log que está selecionado; null = nenhum. Enquanto o botão do mouse não solta, `selecting`. */
export function useExcerpt(log: RefObject<HTMLDivElement | null>) {
  const [excerpt, setExcerpt] = useState<Excerpt | null>(null);
  const [selecting, setSelecting] = useState(false);

  useEffect(() => {
    const onSelection = () => {
      // Clicar no recado tira a seleção do log, mas o trecho continua valendo.
      if (document.activeElement?.closest(".log-note")) return;
      const selection = getSelection();
      const text = selection?.toString() ?? "";
      const inside = [selection?.anchorNode, selection?.focusNode].every((n) => n && log.current?.contains(n));
      setExcerpt(inside && text.trim() ? { text, range: selection!.getRangeAt(0).cloneRange() } : null);
    };
    const down = (e: PointerEvent) => setSelecting(!!log.current?.contains(e.target as Node));
    const up = () => setSelecting(false);
    document.addEventListener("selectionchange", onSelection);
    window.addEventListener("pointerdown", down);
    for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, up);
    return () => {
      document.removeEventListener("selectionchange", onSelection);
      window.removeEventListener("pointerdown", down);
      for (const type of ["pointerup", "pointercancel", "blur"]) window.removeEventListener(type, up);
    };
  }, [log]);

  const clear = useCallback(() => {
    getSelection()?.removeAllRanges();
    setExcerpt(null);
  }, []);
  return { excerpt, selecting, clear };
}

const HIGHLIGHT = "excerpt";

type Props = {
  excerpt: Excerpt;
  log: RefObject<HTMLDivElement | null>;
  source: Source;
  env: Env;
  note: string;
  onNote: (text: string) => void;
  onClose: () => void;
  onNotice: (text: string, error: boolean) => void;
};

/** Balão de recado ao lado do trecho selecionado do log: Enter manda os dois ao agente. */
export default function LogNote({ excerpt, log, source, env, note, onNote, onClose, onNotice }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [spot, setSpot] = useState<Place | null>(null);
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const destinations = useDestinations();
  const { range, text } = excerpt;

  // Fica dentro do painel: por cima do preview, a janela do game o cobriria.
  useLayoutEffect(() => {
    const el = ref.current!;
    const body = log.current!;
    const update = () => {
      const panel = el.offsetParent!.getBoundingClientRect();
      const view = body.getBoundingClientRect();
      const row = body.firstElementChild!.getBoundingClientRect().width;
      // Só o texto à vista: a linha inteira também vem na lista, na largura toda do painel.
      const rects = [...range.getClientRects()].filter((r) => r.bottom > view.top && r.top < view.bottom && Math.abs(r.width - row) > 0.5);
      const shown = rects.length ? rects : [view];
      const area = { left: view.left - panel.left + EDGE, right: view.right - panel.left - EDGE, top: view.top - panel.top + EDGE / 2, bottom: view.bottom - panel.top - EDGE / 2 };
      const target = {
        left: clamp(Math.min(...shown.map((r) => r.left)) - panel.left, area.left, area.right),
        right: clamp(Math.max(...shown.map((r) => r.right)) - panel.left, area.left, area.right),
        top: clamp(Math.min(...shown.map((r) => r.top)) - panel.top, area.top, area.bottom),
        bottom: clamp(Math.max(...shown.map((r) => r.bottom)) - panel.top, area.top, area.bottom),
      };
      setSpot(place(target, { width: el.offsetWidth, height: el.offsetHeight }, area));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    observer.observe(body);
    body.addEventListener("scroll", update);
    return () => {
      observer.disconnect();
      body.removeEventListener("scroll", update);
    };
  }, [range, log]);

  // Com o cursor no recado o navegador apaga a seleção: o trecho segue marcado por aqui.
  useEffect(() => {
    if (!focused) return;
    CSS.highlights.set(HIGHLIGHT, new Highlight(range));
    return () => void CSS.highlights.delete(HIGHLIGHT);
  }, [focused, range]);

  const send = async () => {
    if (sending) return;
    const message = note.trim();
    // Sem pedido, o Claude que recebe um erro no log tentaria corrigi-lo por conta própria.
    if (!message) {
      field.current?.focus();
      return onNotice("Log lines not sent: write what you want Claude to do with them.", true);
    }
    const to = destinations.chosen;
    if (!to) return onNotice("Log lines not sent: choose which conversation gets them, under your message.", true);
    setSending(true);
    try {
      const { id, block, sent_to } = await sendLogExcerpt({ source, env, text, note: message, to: to.kind === "chat" ? to.id : null });
      let sentTo = sent_to;
      let problem = to.kind === "chat" ? `"${to.title}" did not answer` : "";
      // Conversa na nuvem não tem como pedir o trecho ao daemon: vai pela janela do app. O recado por
      // último: colado grande, o trecho pode virar um anexo do chat, e o que se vê no campo é o recado.
      if (to.kind === "window") {
        // Já conta como entregue: enquanto cola, a tool de outro agente o levaria.
        await drawingDelivered(id, true).catch(() => undefined);
        try {
          sentTo = await pasteInChat(to.id, to.title, [block, `\n\n${message}`], false);
        } catch (e) {
          await drawingDelivered(id, false).catch(() => undefined);
          problem = String((e as Error).message ?? e);
        }
      }
      const saved = to.kind === "save" ? "Log lines saved. The agent can read them with user_drawing." : `Log lines saved, but they did not get into a Claude chat: ${problem}. The agent can still read them with user_drawing.`;
      onNotice(sentTo ? `Sent to Claude: ${sentTo}` : saved, false);
      onNote("");
      onClose();
    } catch (e) {
      onNotice(`Log lines not sent: ${(e as Error).message ?? e}`, true);
      setSending(false);
    }
  };

  // A seleção fica no log, para o Ctrl+C e o Shift+setas. Quem começa a digitar já escreve no recado.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      const target = e.target as Element;
      if (e.defaultPrevented || (target !== document.body && target !== log.current)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void send();
      } else if ((e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.altKey && !e.metaKey) || (e.ctrlKey && e.key.toLowerCase() === "v")) field.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div
      ref={ref}
      className="balloon log-note"
      data-side={spot?.side}
      style={{ left: spot?.left ?? 0, top: spot?.top ?? 0, ["--tip" as string]: `${spot?.tip ?? 0}px` }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseDown={(e) => e.target !== field.current && !(e.target instanceof HTMLSelectElement) && e.preventDefault()}
      onCopy={(e) => {
        // Sem nada marcado no recado, Ctrl+C ainda é o do trecho do log.
        if (field.current!.selectionStart !== field.current!.selectionEnd) return;
        e.clipboardData.setData("text/plain", text);
        e.preventDefault();
      }}
    >
      <NoteField field={field} placeholder="Tell Claude about these lines" note={note} sending={sending} onNote={onNote} onSend={() => void send()} />
      <DestinationPicker {...destinations} disabled={sending} onPicked={() => field.current?.focus()} />
    </div>
  );
}
