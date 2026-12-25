import { ReactNode } from "react";

// Traço de 1.3 numa grade de 16, como os ícones por cima do game (GameActions.tsx).
const ICONS = {
  start: <path d="M5 3.5v9l7.5-4.5z" fill="currentColor" />,
  pause: <path d="M4.5 3.5h2.4v9H4.5zM9.1 3.5h2.4v9H9.1z" fill="currentColor" />,
  stop: <path d="M4.5 4.5h7v7h-7z" fill="currentColor" />,
  restart: <path d="M12.5 8a4.5 4.5 0 1 1-1.4-3.25M12.5 3v2.5H10" />,
  emulator: <path d="M4.5 4.5h7v7h-7zM6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14" />,
  game: (
    <>
      <path d="M5 4.5h6a3.5 3.5 0 0 1 3.4 4.3l-.6 2.6a1.6 1.6 0 0 1-2.8.6L9.8 10.5H6.2L5 12a1.6 1.6 0 0 1-2.8-.6l-.6-2.6A3.5 3.5 0 0 1 5 4.5z" />
      <path d="M5 6.6v2M4 7.6h2M10.8 7.2h.01M11.9 8.4h.01" />
    </>
  ),
  server: <path d="M3.5 3h9a1 1 0 0 1 1 1v3h-11V4a1 1 0 0 1 1-1zM2.5 9h11v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM5 5h.01M5 11h.01M8 5h3M8 11h3" />,
  database: (
    <>
      <ellipse cx="8" cy="3.8" rx="5" ry="1.9" />
      <path d="M3 3.8v8.4c0 1 2.2 1.9 5 1.9s5-.9 5-1.9V3.8M3 8c0 1 2.2 1.9 5 1.9S13 9 13 8" />
    </>
  ),
  table: <path d="M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6M2.5 9.5h11" />,
  player: (
    <>
      <circle cx="8" cy="5" r="2.5" />
      <path d="M3 13.5c.4-2.8 2.4-4.2 5-4.2s4.6 1.4 5 4.2z" />
    </>
  ),
  settings: <path d="M2.5 5h5.6M11.9 5h1.6M2.5 11h1.6M7.9 11h5.6M10 3.1a1.9 1.9 0 1 0 0 3.8a1.9 1.9 0 1 0 0-3.8zM6 9.1a1.9 1.9 0 1 0 0 3.8a1.9 1.9 0 1 0 0-3.8z" />,
  keyboard: <path d="M2.5 4.5h11a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM4.2 7h.01M6.7 7h.01M9.3 7h.01M11.8 7h.01M5.5 9.3h5" />,
  layers: <path d="M8 2l5.8 3L8 8 2.2 5zM2.2 8L8 11l5.8-3M2.2 11L8 14l5.8-3" />,
  camera: <path d="M2.5 4.5h6a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM9.5 7.3l4.5-2.3v6L9.5 8.7" />,
  sound: <path d="M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5zM10.3 6a2.8 2.8 0 0 1 0 4M12.2 4.2a5.4 5.4 0 0 1 0 7.6" />,
  muted: <path d="M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5zM10.6 6.2l3.4 3.6M14 6.2l-3.4 3.6" />,
  map: <path d="M2 4l4-1.5L10 4l4-1.5V12l-4 1.5L6 12l-4 1.5zM6 2.5V12M10 4v9.5" />,
  image: <path d="M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM2.8 11.8l3.4-3.6 2.6 2.6 1.6-1.5 2.9 2.7M10.4 6h.01" />,
  globe: <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 1 0 8 2.2zM2.2 8h11.6M8 2.2c3.2 3.4 3.2 8.2 0 11.6M8 2.2c-3.2 3.4-3.2 8.2 0 11.6" />,
  expand: <path d="M9.5 2.5h4v4M13.5 2.5l-4.2 4.2M6.5 13.5h-4v-4M2.5 13.5l4.2-4.2" />,
  shrink: <path d="M13.3 6.7h-4v-4M9.3 6.7l4.2-4.2M2.7 9.3h4v4M6.7 9.3l-4.2 4.2" />,
  draw: <path d="M3 13l.7-3L10.8 2.9a1.4 1.4 0 0 1 2 0l.3.3a1.4 1.4 0 0 1 0 2L6 12.3zM9.6 4.1l2.3 2.3" />,
  chat: <path d="M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5L4.5 13.6V11h-1a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5.3 6h5.4M5.3 8.2h3.4" />,
  send: <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" />,
  add: <path d="M8 3.5v9M3.5 8h9" />,
  remove: <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
  copy: <path d="M6.5 5.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1zM3.5 10.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1" />,
  check: <path d="M3.5 8.5l3 3 6-7" />,
  chevron: <path d="M4 6l4 4 4-4" />,
  search: <path d="M7 2.8a4.2 4.2 0 1 0 0 8.4A4.2 4.2 0 1 0 7 2.8zM10.2 10.2l3 3" />,
  error: <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 1 0 8 2.2zM8 5v3.6M8 11h.01" />,
  follow: <path d="M8 2.5v7.5M4.8 7L8 10.2 11.2 7M3 13.5h10" />,
  clear: <path d="M2.8 4.5h10.4M6 4.5V3a.7.7 0 0 1 .7-.7h2.6a.7.7 0 0 1 .7.7v1.5M4.2 4.5l.6 8.2a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-8.2" />,
  pulse: <path d="M2 8.5h2.6L6.4 4l3 8.2 1.7-3.7H14" />,
  box: <path d="M8 2l5.2 2.8v6.4L8 14l-5.2-2.8V4.8zM2.8 4.8L8 7.6l5.2-2.8M8 7.6V14" />,
  sort: <path d="M2.5 4h11M2.5 8h7.5M2.5 12h4" />,
  columns: <path d="M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM8 3v10" />,
  dockLeft: (
    <>
      <path d="M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M2.5 4a1 1 0 0 1 1-1h3v10h-3a1 1 0 0 1-1-1z" fill="currentColor" />
    </>
  ),
  dockBottom: (
    <>
      <path d="M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M2.5 9h11v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" fill="currentColor" />
    </>
  ),
  dockRight: (
    <>
      <path d="M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M9.5 3h3a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-3z" fill="currentColor" />
    </>
  ),
  detach: <path d="M9.5 2.5h4v4M13.5 2.5L8 8M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      {ICONS[name]}
    </svg>
  );
}

type ToolProps = {
  /** O nome do botão: sem texto à vista, ele abre a dica e é o que o leitor de tela diz. */
  label: string;
  hint?: string;
  pressed?: boolean;
  /** Para o botão que abre e recolhe um painel. */
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
};

/** Botão de barra de ferramentas: só o ícone, com o nome na dica. */
export function Tool({ label, hint, pressed, expanded, disabled, onClick, children }: ToolProps) {
  return (
    <button type="button" className="tool" aria-label={label} aria-pressed={pressed} aria-expanded={expanded} title={hint ? `${label}: ${hint}` : label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}
