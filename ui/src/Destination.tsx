import { useCallback, useEffect, useState } from "react";
import { chatWindows, getConversations } from "./api";
import Select from "./Select";

/** `chat`: conversa do Claude Code nesta máquina (plugin). `window`: janela do app do Claude, onde se cola. `save`: só guarda. */
export type Destination = { kind: "chat"; id: string; title: string; old: boolean } | { kind: "window"; id: number; title: string } | { kind: "save"; id: ""; title: string };

const SAVE: Destination = { kind: "save", id: "", title: "Save only, the agent reads it later" };
const REFRESH_MS = 2000;

const keyOf = (d: Destination) => `${d.kind}:${d.id}`;

/** O destino lembrado, se dá para saber qual é: duas conversas com o mesmo nome pedem uma escolha nova. */
export function recall(list: Destination[], saved: string | null): Destination | null {
  const same = list.filter((d) => `${d.kind}:${d.title}` === saved);
  return same.length === 1 ? same[0] : null;
}

export type Destinations = { list: Destination[]; chosen: Destination | null; choose: (d: Destination) => void };

/** Para onde vai o recado. A pessoa escolhe, e a escolha fica lembrada por servidor; nunca é adivinhada. */
export function useDestinations(): Destinations {
  const [list, setList] = useState<Destination[]>([SAVE]);
  const [server, setServer] = useState<string | null>(null);
  const [picked, setPicked] = useState<Destination | null>(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const [agents, windows] = await Promise.all([getConversations().catch(() => null), chatWindows().catch(() => [])]);
      if (!live) return;
      setServer(agents?.server_dir ?? null);
      setList([
        ...(agents?.conversations ?? []).map((c) => ({ kind: "chat" as const, id: c.session, title: c.title, old: agents?.outdated?.includes(c.session) ?? false })),
        ...windows.map((w) => ({ kind: "window" as const, ...w })),
        SAVE,
      ]);
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  const storage = server && `fxpilot.destination:${server}`;
  const choose = useCallback(
    (d: Destination) => {
      setPicked(d);
      if (storage) localStorage.setItem(storage, `${d.kind}:${d.title}`);
    },
    [storage],
  );
  // A escolha só vale enquanto a janela mostra a mesma conversa.
  const chosen = picked
    ? (list.find((d) => keyOf(d) === keyOf(picked) && d.title === picked.title) ?? null)
    : recall(list, storage && localStorage.getItem(storage));
  return { list, chosen, choose };
}

/** Se um pedido de ajuda pode ir para lá: guardado ninguém o leria, e um plugin antigo não o entende. */
export const answers = (d: Destination) => d.kind === "window" || (d.kind === "chat" && !d.old);

type Props = Destinations & {
  disabled: boolean;
  /** A lista fechou: o cursor volta ao recado. */
  onPicked: () => void;
  /** Para um pedido de ajuda: só quem responde pode ser escolhido. */
  asking?: boolean;
};

const GROUPS = { chat: "Claude Code on this PC", window: "Claude app windows", save: "No conversation" };

/** Linha que diz para qual conversa o recado vai. */
export default function DestinationPicker({ list, chosen, choose, disabled, onPicked, asking }: Props) {
  const options = list
    .filter((d) => !asking || d.kind !== "save")
    .map((d) => ({ value: keyOf(d), label: d.title, group: GROUPS[d.kind], blocked: asking && !answers(d) ? "Update the fxpilot plugin to use it" : undefined }));
  return (
    <div className="destination" data-missing={chosen ? undefined : ""}>
      <span aria-hidden="true">To</span>
      <Select
        label="Conversation that gets it"
        placeholder="Choose a conversation"
        empty={options.length ? undefined : "No Claude conversation is open"}
        options={options}
        value={chosen && keyOf(chosen)}
        disabled={disabled}
        onChange={(value) => choose(list.find((d) => keyOf(d) === value)!)}
        onClose={onPicked}
      />
    </div>
  );
}
