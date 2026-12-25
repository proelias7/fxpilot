import { useEffect, useRef, useState } from "react";
import { Env, Player, askClaude, pasteInChat } from "./api";
import DestinationPicker, { answers, useDestinations } from "./Destination";
import { Icon, Tool } from "./Icon";

type Props = {
  player: Player;
  env: Env;
  note: string;
  onNote: (text: string) => void;
  onClose: () => void;
  onNotice: (text: string, error: boolean) => void;
};

/** Pedido ao Claude na barra do jogador: Enter o manda à conversa escolhida, com quem pediu e onde ele está no jogo. */
export default function AskBar({ player, env, note, onNote, onClose, onNotice }: Props) {
  const field = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const destinations = useDestinations();
  const to = destinations.chosen && answers(destinations.chosen) ? destinations.chosen : null;

  useEffect(() => field.current?.focus({ preventScroll: true }), []);

  const send = async () => {
    const text = note.trim();
    if (sending || !text) return field.current?.focus();
    if (!to) return onNotice("Not sent yet: choose which conversation answers, next to your message.", true);
    setSending(true);
    try {
      const { prompt, sent_to, busy } = await askClaude({ env, player, text, to: to.kind === "chat" ? to.id : null });
      const title = to.kind === "window" ? await pasteInChat(to.id, to.title, [prompt!], false) : sent_to;
      onNotice(busy ? `${title} is busy. It gets this as soon as it is free.` : `Sent to Claude: ${title}`, false);
      onNote("");
      onClose();
    } catch (e) {
      onNotice(`Not sent: ${(e as Error).message ?? e}`, true);
      setSending(false);
    }
  };

  return (
    <form
      className="ask"
      aria-label={`Ask Claude, player ${player}`}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <span className="ask-field">
        <Icon name="chat" />
        <input ref={field} aria-label="Message for Claude" placeholder="Ask Claude: give me a rifle" maxLength={2000} value={note} readOnly={sending} onChange={(e) => onNote(e.target.value)} />
      </span>
      <DestinationPicker {...destinations} chosen={to} disabled={sending} asking onPicked={() => field.current?.focus()} />
      <button className="icon-btn" disabled={sending} title="Send (Enter)" aria-label="Send to Claude">
        {sending ? <span className="spinner" /> : <Icon name="send" />}
      </button>
      <Tool label="Close" hint="Esc" onClick={onClose}>
        <Icon name="remove" />
      </Tool>
    </form>
  );
}
