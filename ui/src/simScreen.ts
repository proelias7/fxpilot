// A tela do jogador simulado: as NUIs desenhadas por cima da planta, e o mouse e o teclado de volta para elas.
import { InputEvent, Player, getSimScreen, sendSimInput } from "./api";

/** Tamanho da tela simulada, o mesmo de SCREEN em sim/src/drawn.ts. */
export const SCREEN = { width: 1920, height: 1080 };

const VERTEX = "attribute vec2 p;varying vec2 at;void main(){at=vec2(p.x,1.-p.y);gl_Position=vec4(p*2.-1.,0,1);}";
const FRAGMENT = "precision mediump float;varying vec2 at;uniform sampler2D s;void main(){gl_FragColor=texture2D(s,at);}";

/**
 * O navegador do simulador manda as cores já multiplicadas pela transparência. Um canvas 2D as multiplicaria
 * de novo e tudo que é translúcido sairia escuro; o WebGL as mostra como vieram.
 */
function painter(canvas: HTMLCanvasElement): (image: ImageBitmap) => void {
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) {
    const g = canvas.getContext("2d")!;
    return (image) => {
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(image, 0, 0);
    };
  }
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(gl.getAttribLocation(program, "p"));
  gl.vertexAttribPointer(gl.getAttribLocation(program, "p"), 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [name, value] of [
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ]) {
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  }
  return (image) => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const painters = new WeakMap<HTMLCanvasElement, (image: ImageBitmap) => void>();

/** Mantém no canvas as NUIs do jogador até chamarem o que ela devolve. */
export function showScreen(canvas: HTMLCanvasElement, player: Player): () => void {
  const stop = new AbortController();
  const paint = painters.get(canvas) ?? painter(canvas);
  painters.set(canvas, paint);
  void (async () => {
    let since = 0;
    while (!stop.signal.aborted) {
      // Minimizada, ninguém vê: o simulador para de mandar quadros.
      if (document.hidden) {
        await wait(500);
        continue;
      }
      try {
        const frame = await getSimScreen(player, since, stop.signal);
        if (!frame) continue;
        const image = await createImageBitmap(frame.png, { premultiplyAlpha: "none" });
        if (!stop.signal.aborted) paint(image);
        image.close();
        since = frame.id;
      } catch {
        // Reiniciando, ou o jogador saiu: o aviso vem do resto da janela.
        await wait(1000);
      }
    }
  })();
  return () => stop.abort();
}

/** Manda mouse e teclado em ordem: um pedido por vez, com tudo o que juntou enquanto o anterior ia. */
export function inputSender(player: Player): (event: InputEvent) => void {
  let queue: InputEvent[] = [];
  let sending = false;
  return (event) => {
    // Do caminho do mouse só interessa onde ele está.
    if (event.type === "move" && queue[queue.length - 1]?.type === "move") queue.pop();
    queue.push(event);
    if (sending) return;
    sending = true;
    void (async () => {
      while (queue.length) {
        const events = queue;
        queue = [];
        await sendSimInput(player, events).catch(() => {});
      }
      sending = false;
    })();
  };
}

/** Bits de modificadores do DevTools. */
export const modifiersOf = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
