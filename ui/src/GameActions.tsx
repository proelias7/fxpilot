import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { DrawingEnded, Player, controlGame, inTauri, startDrawing } from "./api";

type Props = {
  players: Player[];
  /** Jogadores com o game encaixado: sem ele não há o que controlar nem onde desenhar. */
  docked: Record<Player, boolean>;
  onNotice: (text: string, error: boolean) => void;
};

/**
 * Botões "Control" e "Draw" de cada jogador, na lateral para não cobrir o game.
 * Control entrega teclado e mouse ao game; clicar de novo traz o foco para esta janela, o que já o devolve
 * ao modo preview (assim como Ctrl+Alt). Draw congela a imagem do game para o usuário desenhar por cima.
 */
export default function GameActions({ players, docked, onNotice }: Props) {
  const [controlling, setControlling] = useState<Player | null>(null);
  const [drawing, setDrawing] = useState<Player | null>(null);
  const endedAt = useRef(0);

  useEffect(() => {
    if (!inTauri) return;
    const off = [
      listen("control-ended", () => {
        endedAt.current = performance.now();
        setControlling(null);
      }),
      listen<DrawingEnded>("draw-ended", ({ payload }) => {
        setDrawing(null);
        if (!payload.sent) return;
        if (payload.sentTo) return onNotice(`Sent to Claude: ${payload.sentTo}`, false);
        onNotice(
          `Drawing saved, but no open Claude conversation picked it up. Tell the agent to look at it${payload.copied ? ", or paste it in the chat: it is on your clipboard" : ""}.`,
          false,
        );
      }),
    ];
    return () => off.forEach((p) => void p.then((f) => f()));
  }, [onNotice]);

  const control = async (player: Player) => {
    // O clique que devolve o game já encerrou o controle ao focar esta janela: não o retoma em seguida.
    if (controlling || performance.now() - endedAt.current < 400) return;
    try {
      await controlGame(player);
      setControlling(player);
    } catch (e) {
      onNotice(String((e as Error).message ?? e), true);
    }
  };

  const draw = async (player: Player) => {
    setDrawing(player);
    try {
      await startDrawing(player);
    } catch (e) {
      setDrawing(null);
      onNotice(String((e as Error).message ?? e), true);
    }
  };

  return (
    <div className="side-actions" role="group" aria-label="Game">
      {players.map((player) => {
        const off = !inTauri || !docked[player];
        const active = controlling === player;
        const suffix = players.length > 1 ? `, player ${player}` : "";
        return (
          <div key={player} className="game-actions">
            {players.length > 1 && <span className="side-label">Player {player}</span>}
            <button
              className="btn"
              disabled={off || drawing !== null}
              aria-pressed={active}
              aria-label={`Control the game${suffix}`}
              onClick={() => control(player)}
              title={active ? "Click here or press Ctrl+Alt to give the game back" : off ? "Available once the game is docked" : "Control the game with your keyboard and mouse"}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 4.5h6a3.5 3.5 0 0 1 3.4 4.3l-.6 2.6a1.6 1.6 0 0 1-2.8.6L9.8 10.5H6.2L5 12a1.6 1.6 0 0 1-2.8-.6l-.6-2.6A3.5 3.5 0 0 1 5 4.5z" />
                <path d="M5 6.6v2M4 7.6h2" />
                <circle cx="10.8" cy="7.2" r=".5" fill="currentColor" />
                <circle cx="11.9" cy="8.4" r=".5" fill="currentColor" />
              </svg>
              Control
            </button>
            <button
              className="btn"
              disabled={off || drawing !== null}
              aria-pressed={drawing === player}
              aria-label={`Draw on the game for the agent${suffix}`}
              onClick={() => draw(player)}
              title={off ? "Available once the game is docked" : "Freeze the game image and draw on it to show the agent what you mean"}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 13l.7-3L10.8 2.9a1.4 1.4 0 0 1 2 0l.3.3a1.4 1.4 0 0 1 0 2L6 12.3z" />
                <path d="M9.6 4.1l2.3 2.3" />
              </svg>
              Draw
            </button>
            {active && <p className="side-hint">Ctrl+Alt gives the game back.</p>}
          </div>
        );
      })}
    </div>
  );
}
