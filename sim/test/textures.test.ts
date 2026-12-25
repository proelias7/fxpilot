// node --test sim/test/textures.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

import { texturesOf } from '../src/geometry/drawable.ts'
import { Rsc } from '../src/geometry/rsc.ts'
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

test('as texturas de um canal só, que a placa não lê, chegam em BGRA', () => {
  const pixels = (format: string | number, bytes: readonly number[]) => {
    const plain = ytd('Decalque', 8, 4, () => 0)
    const data = inflateRawSync(plain.subarray(16))
    data.writeUInt32LE(typeof format === 'number' ? format : Buffer.from(format, 'latin1').readUInt32LE(), 0x258)
    data.set(bytes, 0x2000)
    const [texture] = texturesOf(new Rsc(Buffer.concat([plain.subarray(0, 16), deflateRawSync(data)])), 0, new Set(['decalque']))
    assert.deepEqual([texture!.format, texture!.width, texture!.height, texture!.data.length], ['bgra', 8, 4, 128])
    return (x: number, y: number) => [...texture!.data.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)]
  }
  // A8: um byte por ponto, que diz quanto ele cobre.
  const cover = pixels(28, Array.from({ length: 32 }, (_, i) => i))
  assert.deepEqual([cover(0, 0), cover(7, 0), cover(1, 3)], [[0, 0, 0, 0], [0, 0, 0, 7], [0, 0, 0, 25]])
  // ATI1: dois tons e, de cada ponto, 3 bits que dizem qual: o segundo ponto do segundo bloco usa o tom 1, e o terceiro, o do meio.
  const gray = pixels('ATI1', [200, 60, 0, 0, 0, 0, 0, 0, 240, 100, 0b10_001_000, 0, 0, 0, 0, 0])
  assert.deepEqual([gray(0, 0), gray(4, 0), gray(5, 0), gray(6, 0)], [[200, 200, 200, 255], [240, 240, 240, 255], [100, 100, 100, 255], [220, 220, 220, 255]])
})
