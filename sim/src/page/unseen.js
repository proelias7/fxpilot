// O que a tela guarda para desenhar e ninguém vê mais há um tempo sai da memória, mesmo que caiba nela: os modelos
// (props.js) e as imagens (pictures.js).

/** De quanto em quanto tempo, em ms, se procura o que soltar, só enquanto há algo guardado. */
const SORTING = 10_000

/** @type {(() => boolean)[]} */
const keepers = []
let timer
/** Quando começou o último desenho: com tudo parado a tela não se desenha de novo, e o que está nele continua à vista. */
let last = 0
let watched = false

/** A tela começa a desenhar. */
export function drawing() {
  last = performance.now()
}

/** Se alguém olha a tela: sem ninguém, nada do último desenho está à vista. */
export function watching(on) {
  watched = on
}

/** Se alguém olha. */
export const looked = () => watched

/** Se o que apareceu por último em `used` saiu de vista há mais de `life` ms. */
export const unseen = (used, life) => !(watched && used >= last) && performance.now() - used > life

/** `letGo` solta o que não se vê, e diz se ainda há algo guardado. */
export function onSort(letGo) {
  keepers.push(letGo)
}

/** Algo passou a ficar guardado. */
export function stored() {
  timer ??= setTimeout(() => {
    timer = undefined
    // Todos, sem parar no primeiro que ainda guarda alguma coisa.
    if (keepers.map((letGo) => letGo()).some(Boolean)) stored()
  }, SORTING)
}
