import { useCallback, useEffect, useState } from "react";
import { Asks as Data, askTo, getAsks } from "./api";
import { Icon } from "./Icon";

const REFRESH_MS = 2000;

type Props = { onNotice: (text: string, error: boolean) => void };

/** Rodapé da lateral: a conversa que atende o /ai do jogo. O daemon guarda a escolha; sem ela, nenhum pedido sai do jogo. */
export default function Asks({ onNotice }: Props) {
  const [data, setData] = useState<Data | null>(null);

  const load = useCallback(() => getAsks().then(setData, () => setData(null)), []);
  useEffect(() => {
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  // Um daemon de antes do /ai não diz `asks_to`.
  if (!data || data.asks_to === undefined) return null;
  const { conversations: open, asks_to: chosen } = data;
  const old = (session: string) => data.outdated?.includes(session) ?? false;
  const state = !chosen ? "off" : !chosen.open ? "closed" : old(chosen.session) ? "outdated" : "on";
  const said = {
    off: "Nobody answers /ai yet. Choose a Claude conversation, then type /ai and what you need in the game chat or in F8",
    on: `Type /ai and what you need in the game chat or in F8. ${chosen?.title} answers`,
    closed: `${chosen?.title} is closed: choose who answers /ai`,
    outdated: `${chosen?.title} has an old fxpilot plugin, which cannot get /ai. Update the plugin, or choose another conversation`,
  }[state];

  const choose = async (session: string) => {
    try {
      await askTo(session || null);
    } catch (e) {
      onNotice(String((e as Error).message ?? e), true);
    }
    await load();
  };

  return (
    <label className="asks" data-state={state} title={said}>
      <Icon name="chat" />
      <span className="asks-text" aria-hidden="true">
        <span className="asks-label">{{ closed: "/ai: this one closed", outdated: "/ai: update the plugin", off: "/ai in the game", on: "/ai in the game" }[state]}</span>
        <span className="asks-who">{chosen?.title ?? "Choose a chat"}</span>
      </span>
      {/* A lista é a do Windows: uma feita em HTML ficaria atrás da tela do jogo. */}
      <select aria-label="Conversation that answers /ai in the game" value={chosen?.session ?? ""} onChange={(e) => void choose(e.target.value)}>
        <option value="">{open.length ? "Nobody" : "No Claude Code conversation is open in this project"}</option>
        {chosen && !chosen.open && (
          <option value={chosen.session} disabled>
            {chosen.title} (closed)
          </option>
        )}
        {open.map((c) => (
          <option key={c.session} value={c.session} disabled={old(c.session)}>
            {old(c.session) ? `${c.title} (update the fxpilot plugin)` : c.title}
          </option>
        ))}
      </select>
    </label>
  );
}
