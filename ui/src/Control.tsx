import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { controlGame } from "./api";

// Botão "Control" na janela transparente que o backend põe no canto superior direito do game encaixado, uma por jogador.
// Clicar entrega teclado e mouse ao game; enquanto isso ele fica ativo. Clicar de novo traz o foco
// para esta janela, o que já devolve o game ao modo preview (assim como Ctrl+Alt).
export default function Control() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const off = listen<string>("control-ended", (e) => e.payload === getCurrentWindow().label && setActive(false));
    return () => void off.then((f) => f());
  }, []);
  const take = async () => {
    if (active) return;
    try {
      await controlGame();
      setActive(true);
    } catch {
      setActive(false);
    }
  };
  return (
    <button
      className="game-control"
      data-active={active ? "" : undefined}
      onClick={take}
      title={active ? "Controlling the game. Click here or press Ctrl+Alt to give it back." : "Control the game with your keyboard and mouse"}
      aria-label={active ? "Release the game" : "Control the game"}
      aria-pressed={active}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 4.5h6a3.5 3.5 0 0 1 3.4 4.3l-.6 2.6a1.6 1.6 0 0 1-2.8.6L9.8 10.5H6.2L5 12a1.6 1.6 0 0 1-2.8-.6l-.6-2.6A3.5 3.5 0 0 1 5 4.5z" />
        <path d="M5 6.6v2M4 7.6h2" />
        <circle cx="10.8" cy="7.2" r=".5" fill="currentColor" />
        <circle cx="11.9" cy="8.4" r=".5" fill="currentColor" />
      </svg>
    </button>
  );
}
