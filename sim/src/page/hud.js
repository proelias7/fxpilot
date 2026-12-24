// O que os scripts põem na tela com as natives do jogo: DrawText, DrawRect e DrawSprite, no tamanho e na cor que eles pedem.
import { isDui, showDui } from './duis.js'
import { pictureOf, tinted } from './pictures.js'

/** Na escala 1, a altura de uma letra em frações da tela. */
const LETTER = 0.046
/** As fontes do jogo pelo número delas, com as parecidas que o Windows traz. */
const FONTS = {
  1: '"Segoe Script", "Brush Script MT", cursive',
  2: 'Consolas, ui-monospace, monospace',
  4: '"Bahnschrift Condensed", "Arial Narrow", "Roboto Condensed", Arial, sans-serif',
  7: 'Impact, "Arial Black", sans-serif',
}
const PLAIN = '"Segoe UI", Arial, sans-serif'
/** Um texto como os dos scripts, para saber a largura média de uma letra da fonte daqui. */
const SAMPLE = 'Pressione E para abrir a garagem 0123'

/** Quanto estreitar cada fonte daqui para ela ter a largura da do jogo. */
const squeezed = new Map()
function squeezeOf(g, font, letter, aspect) {
  const key = `${font} ${aspect.toFixed(3)}`
  if (!squeezed.has(key)) {
    g.font = `600 100px ${FONTS[font] ?? PLAIN}`
    squeezed.set(key, (letter * aspect * SAMPLE.length * 100) / LETTER / g.measureText(SAMPLE).width)
  }
  return squeezed.get(key)
}

/** O texto em linhas de pedaços coloridos, cada uma com no máximo `most` de largura. */
function rowsOf(g, item, most) {
  const rows = [[]]
  let width = 0
  for (const [text, color] of item.parts ?? [[item.text]]) {
    text.split('\n').forEach((line, i) => {
      if (i > 0) {
        rows.push([])
        width = 0
      }
      if (line === '') return
      // As palavras só importam se a linha pode não caber.
      for (const piece of most === undefined ? [line] : line.split(/(?<= )/)) {
        const wide = g.measureText(piece).width
        if (most !== undefined && width > 0 && width + wide > most) {
          rows.push([])
          width = 0
        }
        rows.at(-1).push({ text: piece, color, wide })
        width += wide
      }
    })
  }
  return rows
}

function drawText(g, item, x, y, screen) {
  const { scale, align, color, font, letter, outline, shadow, wrap } = item
  const size = Math.max(6, scale * LETTER * screen.height)
  const squeeze = squeezeOf(g, font, letter, screen.width / screen.height)
  g.save()
  g.translate(x, y)
  g.scale(squeeze, 1)
  g.font = `600 ${size}px ${FONTS[font] ?? PLAIN}`
  g.textAlign = 'left'
  g.lineJoin = 'round'
  g.globalAlpha = color[3] / 255
  const room = wrap && (align === 'center' ? wrap[1] - wrap[0] : wrap[1] - item.x) * screen.width
  rowsOf(g, item, align !== 'right' && room > 0 ? room / squeeze : undefined).forEach((row, i) => {
    const wide = row.reduce((sum, piece) => sum + piece.wide, 0)
    let left = align === 'center' ? -wide / 2 : align === 'right' ? -wide : 0
    const line = size * (1.05 + i * 1.25)
    for (const { text, color: own, wide } of row) {
      if (shadow) {
        g.fillStyle = 'rgba(0,0,0,.75)'
        g.fillText(text, left + size * 0.07, line + size * 0.07)
      }
      if (outline) {
        g.lineWidth = size * 0.16
        g.strokeStyle = '#000'
        g.strokeText(text, left, line)
      }
      g.fillStyle = `rgb(${(own ?? color).slice(0, 3).join()})`
      g.fillText(text, left, line)
      left += wide
    }
  })
  g.restore()
}

/** Uma textura do jogo, que não está aqui: as mais usadas têm uma forma simples; as outras, uma moldura com o nome. */
function drawUnknown(g, name, w, h, [r, green, b, a]) {
  const color = `rgba(${r},${green},${b},${a / 255})`
  if (/dot|circle|round/.test(name)) {
    g.beginPath()
    g.ellipse(0, 0, w * 0.4, h * 0.4, 0, 0, 7)
    g.fillStyle = color
    g.fill()
    return
  }
  // Uma que cobre a tela toda esconderia o jogo sem dizer nada.
  const whole = w > g.canvas.width * 0.8 && h > g.canvas.height * 0.8
  if (!whole && /gradient|bgd|background|header|\/bg/.test(name)) {
    g.fillStyle = color
    g.fillRect(-w / 2, -h / 2, w, h)
    return
  }
  g.strokeStyle = g.fillStyle = color
  g.lineWidth = 1.5
  g.strokeRect(-w / 2, -h / 2, w, h)
  const size = Math.min(14, h * 0.4)
  if (size < 8 || w < 60) return
  g.font = `500 ${size}px ${PLAIN}`
  g.textAlign = 'center'
  g.fillText(name, 0, size * 0.35, w * 0.94)
}

function drawSprite(g, item, x, y, w, h, arrived) {
  const { color, turn, uv } = item
  if (isDui(item.image)) {
    const [u1, v1, u2, v2] = uv ?? [0, 0, 1, 1]
    const [sin, cos] = [Math.sin(((turn ?? 0) * Math.PI) / 180), Math.cos(((turn ?? 0) * Math.PI) / 180)]
    const corner = (a, b) => [x + w / 2 + a * w * cos - b * h * sin, y + h / 2 + a * w * sin + b * h * cos, 1]
    return showDui(g, item.image, [corner(-0.5, -0.5), corner(0.5, -0.5), corner(-0.5, 0.5)], [[u1, v1], [u2, v1], [u1, v2]], color[3] / 255, [[u1, v1], [u2, v1], [u2, v2], [u1, v2]])
  }
  const image = pictureOf(item.image, arrived)
  if (image === undefined && item.image !== undefined) return
  g.save()
  g.translate(x + w / 2, y + h / 2)
  if (turn) g.rotate((turn * Math.PI) / 180)
  if (image === undefined) drawUnknown(g, item.name.toLowerCase(), w, h, color)
  else {
    g.globalAlpha = color[3] / 255
    const [u1, v1, u2, v2] = uv ?? [0, 0, 1, 1]
    g.drawImage(tinted(image, color), u1 * image.width, v1 * image.height, (u2 - u1) * image.width, (v2 - v1) * image.height, -w / 2, -h / 2, w, h)
  }
  g.restore()
}

/** Na ordem em que o jogo os desenha: os textos por cima, mesmo os escritos antes do fundo deles. */
export const layered = (items) => [...items.filter(({ kind }) => kind !== 'text'), ...items.filter(({ kind }) => kind === 'text')]

/**
 * Desenha um item da tela dos scripts.
 * @param {CanvasRenderingContext2D} g
 * @param {import('./plan.js').Hud} item
 * @param {{ x: number, y: number, width: number, height: number }} screen a tela simulada, a partir do ponto de onde o item conta
 * @param {() => void} arrived a imagem dele chegou, e há o que desenhar de novo
 */
export function drawItem(g, item, screen, arrived) {
  const [x, y] = [screen.x + item.x * screen.width, screen.y + item.y * screen.height]
  if (item.kind === 'text') return drawText(g, item, x, y, screen)
  const [w, h] = [item.w * screen.width, item.h * screen.height]
  if (item.kind === 'sprite') return drawSprite(g, item, x, y, w, h, arrived)
  const [r, green, b, a] = item.color
  g.fillStyle = `rgba(${r},${green},${b},${a / 255})`
  g.fillRect(x, y, w, h)
}
