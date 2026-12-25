// node --test sim/test/assets.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { deflateRawSync } from 'node:zlib'

import { type AssetOrder, checkAssets } from '../src/assets.ts'
import { ymap } from './meta.ts'
import { ycd } from './ycd.ts'
import { boxYdr, carYft, clothYdd } from './ydr.ts'
import { ytd } from './ytd.mjs'

const root = mkdtempSync(join(tmpdir(), 'fxpilot-assets-'))
after(() => rmSync(root, { recursive: true, force: true }))
const put = (path: string, content: string | Uint8Array) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

/** Um .ytd com texturas só no cabeçalho delas; `physical` diz quanto de memória o arquivo pede. */
function dictionary(textures: readonly (readonly [name: string, width: number, height: number, format: string | number, mips: number])[], physical = 0): Uint8Array {
  const data = Buffer.alloc(0x2000)
  const at = (offset: number) => 0x5000_0000 + offset
  data.writeUInt32LE(at(0x100), 0x30)
  data.writeUInt16LE(textures.length, 0x38)
  textures.forEach(([name, width, height, format, mips], i) => {
    const texture = 0x200 + i * 0x100
    data.writeUInt32LE(at(texture), 0x100 + i * 8)
    data.writeUInt32LE(at(texture + 0x80), texture + 0x28)
    data.write(`${name}\0`, texture + 0x80, 'latin1')
    data.writeUInt16LE(width, texture + 0x50)
    data.writeUInt16LE(height, texture + 0x52)
    if (typeof format === 'number') data.writeUInt32LE(format, texture + 0x58)
    else data.write(format, texture + 0x58, 'latin1')
    data.writeUInt8(mips, texture + 0x5d)
  })
  const head = Buffer.alloc(16)
  head.write('RSC7', 0, 'latin1')
  head.writeUInt32LE(13, 4)
  head.writeUInt32LE(1 << 17, 8)
  head.writeUInt32LE(physical, 12)
  return Buffer.concat([head, deflateRawSync(data)])
}
/** 256 páginas de 128 KB: 32 MiB. */
const BIG = (1 << 4) | 8

const item = (model: string) => `<Item><modelName>${model}</modelName><gameName>${model.toUpperCase()}</gameName><vehicleClass>VC_SUPER</vehicleClass></Item>`
put('mod/vehicles.meta', `<CVehicleModelInfo__InitDataList><InitDatas>${item('carrinho')}${item('fantasma')}</InitDatas></CVehicleModelInfo__InitDataList>`)
put('mod/carvariations.meta', '<CVehicleModelInfoVariation><variationData><Item><modelName>carrinho</modelName><kits><Item>999_sumido_modkit</Item></kits></Item></variationData></CVehicleModelInfoVariation>')
put('mod/client.lua', "AddTextEntry('CARRINHO', 'Carrinho de Teste')")
const wheels = { wheel_lf: [-1, 1.4, -0.5], wheel_rf: [1, 1.4, -0.5], wheel_lr: [-1, -1.4, -0.5], wheel_rr: [1, -1.4, -0.5] }
put('mod/stream/carrinho.yft', carYft([-1, -2, -0.5], [1, 2, 1], 0xffff, 0.4, wheels))
put('mod/stream/carrinho.ytd', dictionary([['lataria', 1000, 600, 21, 1]]))
put('mod/stream/pesado.ytd', dictionary([['enorme', 4096, 4096, 'DXT5', 13]], BIG))
put('mod/stream/ponteiro.ydr', 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 10\n')
put('mod/stream/trancado.ydr', 'FXAP0000000000000000')
put('mod/stream/vazio.ytd', '')
put('mod/stream/torto.ydr', boxYdr([0, 0, 0], [1, 1, 1], 0).subarray(0, 60))
put('mod/stream/barraca.ydr', boxYdr([-3, -1, 0], [3, 1, 2], 0xf800))
put('mod/stream/copia/barraca.ydr', boxYdr([-3, -1, 0], [3, 1, 2], 0xf800))
put('mod/stream/radar.ytd', ytd('radarmasksm', 64, 32, () => 255))
put('mod/stream/cidade.ymap', ymap([{ model: 'barraca', at: [10, 20, 30] }, { model: 'do_jogo', at: [30, 40, 30] }]))
put('mod/stream/danca.ycd', ycd([{ name: 'gira', frames: 10, seconds: 1, tracks: [{ bone: 0, kind: 1, axes: [0, 0, 0, 1] }] }]))
put('mod/stream/mp_m_freemode_01^jbib_015_u.ydd', clothYdd('jbib_015_u', [0, 0, 0], [1, 1, 1], 1, 38))
put('mod/stream/mp_m_freemode_01^jbib_diff_015_a_uni.ytd', ytd('jbib_diff_015_a_uni', 64, 32, () => 255))
for (const number of ['000', '002']) {
  put(`mod/stream/mp_m_freemode_01_loja^jbib_${number}_u.ydd`, clothYdd('jbib_000_u', [0, 0, 0], [1, 1, 1], 1, 38))
  put(`mod/stream/mp_m_freemode_01_loja^jbib_diff_${number}_a_uni.ytd`, ytd('jbib_diff', 64, 32, () => 255))
}
put('mod/stream/mp_m_freemode_01_loja.ymt', 'PSIN')
put('mod/stream/mp_f_freemode_01_semymt^lowr_000_u.ydd', clothYdd('lowr_000_u', [0, 0, 0], [1, 1, 1], 1, 38))
put('mod/stream/jbib_001_u.ydd', clothYdd('jbib_001_u', [0, 0, 0], [1, 1, 1], 1, 38))
put('outro/vehicles.meta', `<CVehicleModelInfo__InitDataList>${item('carrinho')}</CVehicleModelInfo__InitDataList>`)
put('outro/stream/barraca.ydr', boxYdr([-1, -1, 0], [1, 1, 2], 0x001f))

const metadata = [
  ['file', 'vehicles.meta'], ['file', 'sumiu.meta'],
  ['data_file', 'HANDLING_FILE'], ['data_file_extra', '"vehicles.meta"'],
  ['data_file', 'DLC_ITYP_REQUEST'], ['data_file_extra', '"stream/nada.ytyp"'],
] as const
const order = (more: Partial<AssetOrder> = {}): AssetOrder => ({
  resource: 'mod', started: false, folders: [{ name: 'outro', path: join(root, 'outro') }, { name: 'mod', path: join(root, 'mod') }], metadata, build: 2944, file: undefined, all: false, ...more,
})
type Report = Extract<ReturnType<typeof checkAssets>, { summary: unknown }>
const report = checkAssets(order({ all: true })) as Report
const has = (severity: string, file: string, why: RegExp) =>
  assert.ok(report.problems.some((p) => p.severity === severity && p.file.includes(file) && why.test(p.why)), `${severity} ${file} ${why}\n${JSON.stringify(report.problems, null, 1)}`)

test('o resumo diz o que o mod traz, com os números que o Emulator usa', () => {
  const { summary } = report
  assert.equal(report.state, 'stopped')
  assert.match(report.note!, /parada/)
  assert.deepEqual(summary.vehicles, [['carrinho', 'Carrinho de Teste', 'SUPER'], ['fantasma', 'FANTASMA', 'SUPER']])
  assert.deepEqual(summary.maps, [{ file: 'stream/cidade.ymap', center: [20, 30, 30], entities: 2 }])
  assert.deepEqual(summary.animations, [{ dict: 'danca', clips: ['gira'] }])
  const clothes = (summary.clothes as { ped: string; drawable?: number; textures: number }[]).map((c) => [c.ped, c.drawable, c.textures])
  // As duas do pacote vêm depois das 504 do jogo; a sem .ymt não tem número.
  assert.deepEqual(clothes, [['mp_f_freemode_01', undefined, 0], ['mp_m_freemode_01', 15, 1], ['mp_m_freemode_01', 504, 1], ['mp_m_freemode_01', 506, 1]])
  assert.ok((summary.props as string[]).includes('barraca'))
  assert.ok(summary.physical_mb >= 32)
})

test('os problemas saem do mais grave ao menos, com o conserto', () => {
  const severities = report.problems.map(({ severity }) => severity)
  assert.deepEqual(severities, [...severities].sort())
  has('error', 'ponteiro.ydr', /Git LFS/)
  has('error', 'vazio.ytd', /vazio/)
  has('error', 'torto.ydr', /corrompido/)
  has('warning', 'trancado.ydr', /FXAP/)
  has('error', 'fxmanifest.lua', /sumiu\.meta/)
  has('error', 'fxmanifest.lua', /nada\.ytyp/)
  has('error', 'vehicles.meta', /declarado como HANDLING_FILE/)
  has('error', 'carvariations.meta', /nenhum data_file/)
  has('warning', 'pesado.ytd', /32 MB de memória física.*enorme 4096x4096 DXT5/)
  has('warning', 'carrinho.ytd', /potência de 2/)
  has('warning', 'carrinho.ytd', /sem mipmaps/)
  has('warning', 'carrinho.ytd', /sem compressão/)
  has('error', 'vehicles.meta', /fantasma, que não é do jogo/)
  has('warning', 'carvariations.meta', /999_sumido_modkit/)
  has('warning', 'copia/barraca.ydr', /mesmo nome de/)
  has('warning', 'barraca.ydr', /a resource outro também traz barraca\.ydr: vale o de outro/)
  has('warning', 'vehicles.meta', /carrinho também está na resource outro/)
  has('warning', 'stream', /sem archetype/)
  has('warning', 'barraca.ydr', /sem colisão/)
  has('warning', 'cidade.ymap', /1 de 2 entidades/)
  has('error', 'semymt', /sem \.ymt/)
  has('warning', 'loja^jbib', /faltam 001/)
  has('error', 'stream/jbib_001_u.ydd', /fora do padrão/)
})

test('com file, o detalhe: medidas, faces, ossos e de onde vêm as texturas', () => {
  const detail = checkAssets(order({ file: 'carrinho.yft' })) as Record<string, unknown>
  assert.deepEqual(detail.size_m, [2, 4, 1.5])
  assert.deepEqual(detail.lods, [{ level: 'high', triangles: 12, vertices: 24, distance: undefined }])
  assert.deepEqual(detail.wheels, ['wheel_lf', 'wheel_rf', 'wheel_lr', 'wheel_rr'])
  assert.equal(detail.hi, false)
  assert.deepEqual((detail.textures as { name: string; from: string }[]).map(({ name, from }) => [name, from]), [['pintura', 'model']])
  const dict = checkAssets(order({ file: 'stream/carrinho.ytd' })) as { textures: { name: string; mb: number }[]; problems: unknown[] }
  assert.deepEqual([dict.textures[0]!.name, dict.textures[0]!.mb, dict.problems.length], ['lataria', 2.29, 3])
  assert.throws(() => checkAssets(order({ file: 'barraca' })), /há 2 com esse nome/)
  assert.throws(() => checkAssets(order({ file: 'nada.yft' })), /não há o arquivo/)
})

test('um pacote grande cabe nos limites e não demora', () => {
  for (let i = 0; i < 100; i++) {
    put(`grande/stream/mp_m_freemode_01_g^jbib_${String(i).padStart(3, '0')}_u.ydd`, clothYdd('jbib_000_u', [0, 0, 0], [1, 1, 1], 1, 38))
    put(`grande/stream/mp_m_freemode_01_g^jbib_diff_${String(i).padStart(3, '0')}_a_uni.ytd`, ytd('jbib_diff', 512, 512, () => 255))
    put(`grande/stream/prop${i}.ydr`, boxYdr([0, 0, 0], [1, 1, 1], 1))
  }
  put('grande/stream/mp_m_freemode_01_g.ymt', 'PSIN')
  const start = performance.now()
  const big = checkAssets(order({ resource: 'grande', folders: [{ name: 'grande', path: join(root, 'grande') }] })) as Report
  const ms = performance.now() - start
  console.log(`300 arquivos em ${Math.round(ms)} ms, ${JSON.stringify(big).length} bytes de resposta`)
  assert.equal((big.summary.clothes as unknown[]).length, 30)
  assert.deepEqual(big.summary.omitted, { props: 70, clothes: 70 })
  assert.ok(ms < 5000)
})

test('o mesmo problema em vários arquivos é um item só, e com all volta um por um', () => {
  put('lfs/fxmanifest.lua', "fx_version 'cerulean'\ngame 'gta5'\n")
  for (let i = 0; i < 50; i++) put(`lfs/stream/peca_${i}.ydr`, 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n')
  const pointers = (all: boolean) => checkAssets(order({ resource: 'lfs', folders: [{ name: 'lfs', path: join(root, 'lfs') }], metadata: [], all })).problems.filter(({ why }) => why.includes('LFS')) as { times?: number; also?: string[] }[]
  assert.deepEqual(pointers(false).map(({ times, also }) => [times, also?.length]), [[50, 3]])
  assert.equal(pointers(true).length, 50)
})
