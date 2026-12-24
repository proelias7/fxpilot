// Converte as cores do console do FXServer (sequências ANSI e os códigos ^0 a ^9 do FiveM) em trechos com cor.

export type Segment = { text: string; color?: string; bold?: boolean };

// As 16 cores básicas, ajustadas para fundo escuro.
const BASE = [
  "#5c6370", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#c8ccd4",
  "#7f848e", "#f0808a", "#a9d68c", "#f0d28f", "#7cc0f5", "#d892ea", "#6fcbd6", "#ffffff",
];

function color256(n: number): string {
  if (n < 16) return BASE[n];
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const c = n - 16;
  const level = (i: number) => (i === 0 ? 0 : 55 + i * 40);
  return `rgb(${level(Math.floor(c / 36))},${level(Math.floor(c / 6) % 6)},${level(c % 6)})`;
}

// ^0 a ^9; o 7 volta à cor do texto.
const FIVEM = [undefined, BASE[1], BASE[2], BASE[3], BASE[4], BASE[6], BASE[5], undefined, "#e08e5a", "#8fa3bf"];

const SGR = /\x1b\[([0-9;]*)m|\^(\d)/g;

export const stripAnsi = (line: string) => line.replace(/\x1b\[[0-9;]*[A-Za-z]|\^\d/g, "");

export function parseAnsi(line: string): Segment[] {
  const out: Segment[] = [];
  let color: string | undefined;
  let bold = false;
  let last = 0;
  for (const m of line.matchAll(SGR)) {
    if (m.index > last) out.push({ text: line.slice(last, m.index), color, bold });
    last = m.index + m[0].length;
    if (m[2]) {
      color = FIVEM[+m[2]];
      continue;
    }
    const codes = m[1] === "" ? [0] : m[1].split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) (color = undefined), (bold = false);
      else if (c === 1) bold = true;
      else if (c === 22) bold = false;
      else if (c === 39) color = undefined;
      else if (c >= 30 && c <= 37) color = BASE[c - 30];
      else if (c >= 90 && c <= 97) color = BASE[c - 90 + 8];
      else if (c === 38 && codes[i + 1] === 5) (color = color256(codes[i + 2])), (i += 2);
      else if (c === 38 && codes[i + 1] === 2) (color = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`), (i += 4);
    }
  }
  if (last < line.length) out.push({ text: stripAnsi(line.slice(last)), color, bold });
  return out;
}
