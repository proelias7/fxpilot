// node --test sim/test/textures.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { findMask, readMask, sectionSize } from '../src/geometry/textures.ts'
import { ytd } from './ytd.mjs'

const file = ytd('RadarMaskSm', 32, 16, (x: number, y: number) => (x < 4 ? 0 : 100 + y))

test('a transparência de uma textura DXT5, pelo nome sem diferenciar maiúsculas', () => {
  const mask = readMask(file, 'radarmasksm')!
  assert.deepEqual([mask.width, mask.height, mask.alpha.length], [32, 16, 512])
  assert.deepEqual([mask.alpha[15], mask.alpha[16], mask.alpha[4 * 32 + 16], mask.alpha[511]], [0, 100, 101, 103])
  assert.equal(readMask(file, 'outra'), undefined)
})

test('o tamanho de uma seção pelas flags dela', () => {
  // As de um .ytd de verdade, com duas máscaras: 8 KB de estruturas e 384 KB de pontos.
  assert.deepEqual([sectionSize(0x20000), sectionSize(0xd0000883)], [0x2000, 384 * 1024])
})

test('acha o .ytd em qualquer pasta de stream, e um que não se lê fica de fora', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fxpilot-ytd-'))
  try {
    mkdirSync(join(dir, 'hud/stream/radar'), { recursive: true })
    writeFileSync(join(dir, 'hud/stream/radar/Recorte.ytd'), file)
    writeFileSync(join(dir, 'hud/stream/cifrado.ytd'), 'FXAP e mais alguma coisa')
    const folders = [join(dir, 'nada'), join(dir, 'hud')]
    assert.equal(findMask(folders, 'recorte', 'radarmasksm')?.width, 32)
    assert.equal(findMask(folders, 'cifrado', 'radarmasksm'), undefined)
    assert.equal(findMask(folders, 'falta', 'radarmasksm'), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
