import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { Player, actionsReady, controlGame } from "./api";

/**
 * Conteúdo das janelas "actions-1" e "actions-2", que o backend mantém no canto superior esquerdo do game
 * encaixado: Control entrega teclado e mouse ao game. Durante ele os cliques atravessam a janela, e ela só lembra
 * como sair. A tela do emulador desenha o
 * ícone dela, igual a este (sim/src/page/game.html).
 */
export default function GameActions({ player }: { player: Player }) {
  const [controlling, setControlling] = useState(false);

  useEffect(() => {
    const off = listen<Player>("control-ended", ({ payload }) => payload === player && setControlling(false));
    void actionsReady(player);
    return () => void off.then((f) => f());
  }, [player]);

  // Esta janela é pequena demais para um erro: a principal o mostra.
  const failed = (e: unknown) => void emit("action-failed", String((e as Error)?.message ?? e));

  const control = () => {
    setControlling(true);
    controlGame(player).catch((e) => {
      setControlling(false);
      failed(e);
    });
  };

  if (controlling) return <p className="overlay-hint">Ctrl+Alt gives the game back</p>;
  return (
    <div className="overlay-actions" role="group" aria-label={`Game, player ${player}`}>
      <button onClick={control} title="Control the game with your keyboard and mouse" aria-label="Control the game">
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 4.5h6a3.5 3.5 0 0 1 3.4 4.3l-.6 2.6a1.6 1.6 0 0 1-2.8.6L9.8 10.5H6.2L5 12a1.6 1.6 0 0 1-2.8-.6l-.6-2.6A3.5 3.5 0 0 1 5 4.5z" />
          <path d="M5 6.6v2M4 7.6h2" />
          <circle cx="10.8" cy="7.2" r=".5" fill="currentColor" />
          <circle cx="11.9" cy="8.4" r=".5" fill="currentColor" />
        </svg>
      </button>
    </div>
  );
}
