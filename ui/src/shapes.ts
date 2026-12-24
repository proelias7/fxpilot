import type { DrawingView } from "./api";

// Marcações do desenho, em pixels da imagem do palco: a janela pode mudar de tamanho sem deslocá-las.
export type Tool = "pen" | "arrow" | "box" | "text";
export type Point = { x: number; y: number };
export type Shape = { tool: Tool; color: string; points: Point[]; text?: string };

export const lineWidth = (imageWidth: number) => Math.max(3, imageWidth / 320);
export const fontSize = (imageWidth: number) => Math.max(14, imageWidth / 55);

function trace(ctx: CanvasRenderingContext2D, { tool, points }: Shape, width: number) {
  const a = points[0];
  const b = points[points.length - 1];
  ctx.beginPath();
  if (tool === "box") {
    ctx.roundRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y), width * 1.5);
    return;
  }
  ctx.moveTo(a.x, a.y);
  if (tool === "arrow") {
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const head = Math.min(width * 5, Math.hypot(b.x - a.x, b.y - a.y));
    ctx.lineTo(b.x, b.y);
    for (const side of [-0.5, 0.5]) {
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - head * Math.cos(angle + side), b.y - head * Math.sin(angle + side));
    }
    return;
  }
  // Traço livre suavizado: curvas passando pelo meio de cada par de pontos.
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const next = points[i + 1];
    ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
  }
  ctx.lineTo(b.x, b.y);
}

/** Pinta uma marcação com contorno escuro, para aparecer tanto em cena clara quanto escura. */
export function paint(ctx: CanvasRenderingContext2D, shape: Shape, imageWidth: number) {
  const width = lineWidth(imageWidth);
  ctx.lineCap = ctx.lineJoin = "round";
  if (shape.tool === "text") {
    const size = fontSize(imageWidth);
    ctx.font = `700 ${size}px Nunito, "Segoe UI", sans-serif`;
    ctx.textBaseline = "top";
    ctx.lineWidth = size / 4;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
    ctx.strokeText(shape.text!, shape.points[0].x, shape.points[0].y);
    ctx.fillStyle = shape.color;
    ctx.fillText(shape.text!, shape.points[0].x, shape.points[0].y);
    return;
  }
  trace(ctx, shape, width);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
  ctx.lineWidth = width * 1.8;
  ctx.stroke();
  ctx.strokeStyle = shape.color;
  ctx.lineWidth = width;
  ctx.stroke();
}

type Area = { x: number; y: number; width: number; height: number };

/**
 * De qual jogador é o desenho e que parte da imagem mandar: a tela em que se desenhou, com folga para o traço que passou
 * da borda. Em mais de uma, ou só com recado e várias telas à vista, a imagem inteira.
 */
export function target(shapes: Shape[], views: DrawingView[], image: { width: number; height: number }): { player: DrawingView["player"]; area: Area; whole: boolean } {
  const points = shapes.flatMap((s) => s.points);
  const hits = views.map((v) => ({ view: v, count: points.filter((p) => p.x >= v.x && p.x < v.x + v.width && p.y >= v.y && p.y < v.y + v.height).length }));
  const best = hits.reduce((a, b) => (b.count > a.count ? b : a));
  if (views.length > 1 && hits.filter((h) => h.count > 0).length !== 1) return { player: best.view.player, area: { x: 0, y: 0, width: image.width, height: image.height }, whole: true };
  const v = best.view;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.max(0, Math.min(v.x, ...xs));
  const y = Math.max(0, Math.min(v.y, ...ys));
  return {
    player: v.player,
    area: { x, y, width: Math.min(image.width, Math.max(v.x + v.width, ...xs)) - x, height: Math.min(image.height, Math.max(v.y + v.height, ...ys)) - y },
    whole: false,
  };
}
