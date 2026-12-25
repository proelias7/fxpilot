import { KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";

export type Option = { value: string; label: string; group?: string; /** Por que não dá para escolher. */ blocked?: string };

type Props = {
  label: string;
  placeholder: string;
  options: Option[];
  value: string | null;
  onChange: (value: string) => void;
  /** Texto da lista quando nenhuma opção serve. */
  empty?: string;
  disabled?: boolean;
  /** Fechou pela lista ou pelo botão, com ou sem escolha; não quando se clica em outro lugar. */
  onClose?: () => void;
};

const GAP = 4;
const EDGE = 6;
const MAX_HEIGHT = 260;
const MIN_WIDTH = 240;

/**
 * Lista de escolha no visual do app, no lugar do `<select>` do navegador. A janela do game encaixado cobre todo HTML por
 * cima do preview, e a lista nunca pode ir para lá: num lugar do palco (`.slot`) ela abre entre a barra e o game, que
 * encolhe enquanto isso; no painel de logs, flutua sem sair dele.
 */
export default function Select({ label, placeholder, options, value, onChange, empty, disabled, onClose }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Onde a lista está aberta. */
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const current = options.find((o) => o.value === value);
  const free = options.filter((o) => !o.blocked);
  const open = host !== null && !disabled;
  const floating = host === document.body;

  const show = () => {
    // O balão do log segura o clique, que não traria o foco: as setas e o Esc precisam dele.
    trigger.current!.focus({ preventScroll: true });
    setActive(current && !current.blocked ? current.value : (free[0]?.value ?? null));
    setHost(trigger.current!.closest<HTMLElement>(".slot") ?? document.body);
  };
  const close = () => {
    setHost(null);
    onClose?.();
  };
  const pick = (option?: Option) => {
    if (!option || option.blocked) return;
    onChange(option.value);
    close();
  };

  useLayoutEffect(() => {
    if (!open || !floating) return;
    const place = () => {
      const el = list.current;
      const button = trigger.current;
      if (!el || !button) return;
      const at = button.getBoundingClientRect();
      const area = (button.closest(".logs") ?? document.body).getBoundingClientRect();
      const width = Math.min(Math.max(at.width, MIN_WIDTH), area.width - 2 * EDGE);
      el.style.width = `${width}px`;
      el.style.maxHeight = `${Math.min(MAX_HEIGHT, area.height - 2 * EDGE)}px`;
      const height = el.offsetHeight;
      const [below, above] = [at.bottom + GAP, at.top - GAP - height];
      const [first, last] = [area.top + EDGE, area.bottom - EDGE - height];
      el.style.left = `${Math.max(area.left + EDGE, Math.min(at.left, area.right - EDGE - width))}px`;
      // Sem espaço em nenhum dos lados, fica por cima do próprio botão, mas dentro da área.
      el.style.top = `${below <= last ? below : above >= first ? above : last}px`;
    };
    place();
    let frame = 0;
    // O balão se reposiciona no mesmo evento: a lista vai atrás no quadro seguinte.
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const observer = new ResizeObserver(later);
    observer.observe(list.current!);
    window.addEventListener("resize", later);
    window.addEventListener("scroll", later, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", later);
      window.removeEventListener("scroll", later, true);
    };
  }, [open, floating]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e.target instanceof Node && (list.current?.contains(e.target) || trigger.current?.contains(e.target))) return;
      setHost(null);
    };
    window.addEventListener("pointerdown", away, true);
    // Um clique dentro do game não chega aqui: o que se vê é a janela perder o teclado.
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", away);
    };
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      return show();
    }
    // Aberta, as teclas são dela: o Esc fecha só a lista, não o recado nem o desenho.
    e.stopPropagation();
    if (e.key === "Tab") return setHost(null);
    const at = free.findIndex((o) => o.value === active);
    const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? free.length - 1 : at - 1, Home: 0, End: free.length - 1 }[e.key];
    if (to !== undefined) setActive(free[Math.max(0, Math.min(free.length - 1, to))]?.value ?? null);
    else if (e.key === "Escape") close();
    else if (e.key === "Enter" || e.key === " ") pick(free[at]);
    else return;
    e.preventDefault();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="select"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && active !== null ? `${id}-${active}` : undefined}
        disabled={disabled}
        title={current?.label}
        onClick={() => (open ? close() : show())}
        onKeyDown={onKeyDown}
      >
        <span>{current?.label ?? placeholder}</span>
        <Icon name="chevron" />
      </button>
      {open &&
        createPortal(
          <div
            ref={list}
            id={id}
            className="select-list"
            role="listbox"
            aria-label={label}
            data-floating={floating || undefined}
            onMouseDown={(e) => e.preventDefault()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {empty && !free.length && <p className="select-empty">{empty}</p>}
            {options.map((o, i) => (
              <div key={o.value} role="presentation">
                {o.group && o.group !== options[i - 1]?.group && <p className="select-group">{o.group}</p>}
                <div
                  id={`${id}-${o.value}`}
                  className="select-option"
                  role="option"
                  aria-selected={o.value === value}
                  aria-disabled={!!o.blocked}
                  data-active={o.value === active || undefined}
                  title={o.label}
                  onPointerMove={() => !o.blocked && setActive(o.value)}
                  onClick={() => pick(o)}
                >
                  <span>
                    {o.label}
                    {o.blocked && <small>{o.blocked}</small>}
                  </span>
                  {o.value === value && <Icon name="check" />}
                </div>
              </div>
            ))}
          </div>,
          host!,
        )}
    </>
  );
}
