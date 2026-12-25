// node --test sim/test/clothes.test.ts   (Node 22.18 ou mais novo)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { PedAppearance } from '../engine/src/core/engine/world/appearance.ts'
import { bodiesIn, Clothes, type Kept } from '../src/clothes.ts'
import { joaat } from '../src/geometry/meta.ts'
import { Props } from '../src/props.ts'
import { readPaint, readWorn } from '../src/shapes.ts'
import { POSED } from '../src/skeleton.ts'
import { clothYdd } from './ydr.ts'
import { ytd } from './ytd.mjs'
import { gameBuildOf } from '../src/build.ts'

const [MALE, FEMALE, SHIRT, SHOES] = [joaat('mp_m_freemode_01'), joaat('mp_f_freemode_01'), 11, 6]
const root = mkdtempSync(join(tmpdir(), 'fxpilot-clothes-'))
after(() => rmSync(root, { recursive: true, force: true }))

/** Uma resource com estes arquivos em `stream`; um .ydd vem com a cor dele, para se saber qual é. */
function resource(name: string, files: Record<string, Uint8Array | string>): string {
  const folder = join(root, name)
  mkdirSync(join(folder, 'stream'), { recursive: true })
  for (const [file, bytes] of Object.entries(files)) writeFileSync(join(folder, 'stream', file), bytes)
  return folder
}
/** No esqueleto dos peds do jogo, o osso 40 é o braço esquerdo, e o 4, o pé dele. */
const [ARM, FOOT] = [40, 4]
const cloth = (color: number, bone = ARM) => clothYdd('peca', [-0.1, -0.1, 0.1], [0.1, 0.1, 0.4], color, bone)
const pack = 'mp_m_freemode_01_mp_m_loja'
const loja = resource('loja', {
  [`${pack}.ymt`]: '',
  [`${pack}^jbib_000_u.ydd`]: cloth(1),
  [`${pack}^jbib_001_u.ydd`]: cloth(2),
  [`${pack}^jbib_diff_001_a_uni.ytd`]: ytd('camisa_a', 8, 8, () => 255),
  [`${pack}^jbib_diff_001_b_uni.ytd`]: ytd('camisa_b', 8, 8, () => 255),
  [`${pack}^feet_000_u.ydd`]: cloth(3, FOOT),
})
const outra = resource('outra', { 'mp_m_freemode_01_outra.ymt': '', 'mp_m_freemode_01_outra^jbib_000_u.ydd': cloth(4) })
const troca = resource('troca', { 'mp_m_freemode_01^jbib_015_u.ydd': cloth(5) })
const mel = resource('mel', { 'mel^jbib_002_u.ydd': cloth(6), 'mel.ymt': '' })

const wardrobe = (folders: string[], build = 3095) => {
  const [props, clothes] = [new Props(), new Clothes()]
  props.learn(folders)
  clothes.learn(props.racks, (extension, name) => props.fileOf(extension, name))
  clothes.build = build
  return clothes
}
/** Os corpos exportados do jogo, como o OpenIV os extrai. */
const peds = join(root, 'peds')
mkdirSync(join(peds, 'mp_m_freemode_01'), { recursive: true })
mkdirSync(join(peds, 'mp_m_freemode_01_mp_m_outra_dlc'))
for (const [file, bytes] of Object.entries({
  'mp_m_freemode_01/head_000_r.ydd': cloth(7),
  'mp_m_freemode_01/head_002_r.ydd': cloth(8),
  'mp_m_freemode_01/head_diff_000_a_whi.ytd': ytd('clara', 8, 8, () => 255),
  'mp_m_freemode_01/head_diff_002_a_bla.ytd': ytd('escura', 8, 8, () => 255, 0x7bef),
  'mp_m_freemode_01/uppr_000_r.ydd': cloth(9),
  'mp_m_freemode_01/uppr_diff_000_a_bla.ytd': ytd('braco_escuro', 8, 8, () => 255),
  'mp_m_freemode_01/uppr_diff_000_a_whi.ytd': ytd('braco_claro', 8, 8, () => 255),
  'mp_m_freemode_01/uppr_001_r.ydd': cloth(9),
  'mp_m_freemode_01/uppr_diff_001_a_whi.ytd': ytd('so_claro', 8, 8, () => 255),
  'mp_m_freemode_01/jbib_015_u.ydd': cloth(10),
  'mp_m_freemode_01_mp_m_outra_dlc/jbib_000_u.ydd': cloth(11),
})) writeFileSync(join(peds, file), bytes)
const wearing = (slot: number, drawable: number, texture = 0) => ({ components: new Map([[slot, [drawable, texture, 0]]]) }) as unknown as PedAppearance
const fileOf = (clothes: Clothes, model: number, slot: number, drawable: number) => {
  const worn = clothes.wornBy(model, wearing(slot, drawable)).worn.find((piece) => piece.slot === slot)
  return worn && clothes.order(worn.shape)?.file.split(/[\\/]/).at(-1)
}
const opened = (bytes: Uint8Array) => {
  const data = Buffer.from(bytes)
  const length = data.readUInt32LE(0)
  return { head: JSON.parse(data.subarray(4, 4 + length).toString()), piece: ([from, size]: [number, number]) => data.subarray(4 + ((length + 3) & ~3) + from).subarray(0, size) }
}

test('as peças de um pacote são numeradas depois das do jogo, na ordem em que as resources começaram', () => {
  const clothes = wardrobe([loja, outra])
  assert.deepEqual([533, 534, 535, 536].map((drawable) => fileOf(clothes, MALE, SHIRT, drawable)), [`${pack}^jbib_000_u.ydd`, `${pack}^jbib_001_u.ydd`, 'mp_m_freemode_01_outra^jbib_000_u.ydd', undefined])
  assert.equal(fileOf(wardrobe([outra, loja]), MALE, SHIRT, 533), 'mp_m_freemode_01_outra^jbib_000_u.ydd')
  assert.deepEqual([clothes.drawablesOf(MALE, SHIRT), clothes.drawablesOf(FEMALE, SHIRT), clothes.texturesOf(MALE, SHIRT, 534)], [536, 575, 2])
  // As do jogo não estão em nenhuma resource, e as do masculino não servem no feminino.
  assert.deepEqual([fileOf(clothes, MALE, SHIRT, 15), fileOf(clothes, FEMALE, SHIRT, 575)], [undefined, undefined])
})

test('cada build do jogo tem um número de peças, e de uma que não se conhece nada se adivinha', () => {
  assert.equal(fileOf(wardrobe([loja], 2944), MALE, SHIRT, 504), `${pack}^jbib_000_u.ydd`)
  const unknown = wardrobe([loja], 1604)
  assert.deepEqual([fileOf(unknown, MALE, SHIRT, 533), unknown.drawablesOf(MALE, SHIRT)], [undefined, undefined])
})

test('sem pacote, um arquivo troca a peça do jogo que tem o mesmo número', () => {
  const clothes = wardrobe([troca])
  assert.deepEqual([fileOf(clothes, MALE, SHIRT, 15), clothes.drawablesOf(MALE, SHIRT)], ['mp_m_freemode_01^jbib_015_u.ydd', 533])
})

test('um ped de uma resource só tem as peças dela, e sem a resource iniciada não há nenhuma', () => {
  const clothes = wardrobe([mel])
  assert.deepEqual([fileOf(clothes, joaat('mel'), SHIRT, 2), clothes.drawablesOf(joaat('mel'), SHIRT), clothes.isFreemode(joaat('mel')), clothes.isFreemode(MALE)], ['mel^jbib_002_u.ydd', 3, false, true])
  for (const model of [joaat('mel'), MALE]) assert.deepEqual(wardrobe([]).wornBy(model, wearing(SHIRT, 2)).worn, [])
})

test('com o corpo exportado do jogo, o player tem a cabeça e a pele que o script escolheu', () => {
  const clothes = wardrobe([loja])
  clothes.learnBodies(peds)
  const painted = (headBlend: number[]) => clothes.wornBy(MALE, { components: new Map(), headBlend } as unknown as PedAppearance).worn.map(({ slot, shape }) => {
    const { file, ytd: texture } = clothes.order(shape)!
    return [slot, ...[file, texture!].map((path) => path.split(/[\\/]/).at(-1))]
  })
  assert.deepEqual(painted([0, 0, 0, 0, 0, 0, 0, 0, 0]), [[0, 'head_000_r.ydd', 'head_diff_000_a_whi.ytd'], [3, 'uppr_000_r.ydd', 'uppr_diff_000_a_whi.ytd']])
  // A forma de um dos pais e a pele do outro.
  assert.deepEqual(painted([0, 2, 0, 0, 2, 0, 0.2, 0.9, 0]), [[0, 'head_000_r.ydd', 'head_diff_002_a_bla.ytd'], [3, 'uppr_000_r.ydd', 'uppr_diff_000_a_bla.ytd']])
  // O jogo só traz o corpo na pele clara: quem o escurece é a da cabeça, e a da roupa não muda.
  const skinOf = (slot: number, drawable: number) => {
    const appearance = { ...wearing(slot, drawable), headBlend: [2, 2, 0, 2, 2, 0, 0, 0, 0] } as unknown as PedAppearance
    return opened(readWorn(clothes.order(clothes.wornBy(MALE, appearance).worn.find((piece) => piece.slot === slot)!.shape)!)!).head.skin?.map((value: number) => Math.round(value * 100) / 100)
  }
  assert.deepEqual([skinOf(3, 1), skinOf(3, 0), skinOf(0, 0), skinOf(SHIRT, 15)], [[0.72, 0.94, 1.06], undefined, undefined, undefined])
  // As dos pacotes seguem depois das do jogo (a 16 é a do pacote dele que está na pasta), e uma resource iniciada troca a do corpo.
  assert.deepEqual([15, 16, 533].map((drawable) => fileOf(clothes, MALE, SHIRT, drawable)), ['jbib_015_u.ydd', 'jbib_000_u.ydd', `${pack}^jbib_000_u.ydd`])
  const swapped = wardrobe([troca])
  swapped.learnBodies(peds)
  assert.equal(fileOf(swapped, MALE, SHIRT, 15), 'mp_m_freemode_01^jbib_015_u.ydd')
  assert.deepEqual([...bodiesIn(peds).rack.packs.keys()], ['mp_m_freemode_01'])
  // Sem a pasta, fica o boneco.
  clothes.learnBodies(join(root, 'nada'))
  assert.deepEqual(painted([0, 0, 0, 0, 0, 0, 0, 0, 0]), [])
})

test('com o corpo exportado, a peça que não está em arquivo não troca a que o ped vestia', () => {
  const folder = join(root, 'peds-simples')
  mkdirSync(join(folder, 'mp_m_freemode_01'), { recursive: true })
  for (const [i, name] of ['head_000_r', 'berd_003_u', 'uppr_000_r', 'uppr_004_r', 'lowr_000_r', 'lowr_002_r', 'feet_000_u', 'feet_001_u', 'accs_002_u', 'jbib_000_u', 'jbib_003_u'].entries()) writeFileSync(join(folder, 'mp_m_freemode_01', `${name}.ydd`), cloth(20 + i))
  const clothes = wardrobe([loja])
  clothes.learnBodies(folder)
  const fileNamed = (shape: string) => clothes.order(shape)!.file.split(/[\\/]/).at(-1)!.split('.')[0]
  const kept: Kept = new Map()
  const dressed = (pieces: [number, number][], before = kept) => {
    const appearance = { components: new Map(pieces.map(([slot, drawable]) => [slot, [drawable, 0, 0]])) } as unknown as PedAppearance
    const { worn, lacking } = clothes.wornBy(MALE, appearance, before)
    return [worn.map(({ shape }) => fileNamed(shape)), lacking.map(({ slot, drawable }) => `${slot}:${drawable}`).filter((name) => !name.endsWith(':0'))]
  }
  // Quem chega já com o que falta começa pelas primeiras do jogo.
  assert.deepEqual(dressed([[3, 4], [4, 90], [6, 80], [8, 2], [11, 300]]), [['head_000_r', 'uppr_000_r', 'lowr_000_r', 'feet_001_u', 'jbib_000_u'], ['4:90', '6:80', '11:300']])
  const outfit = ['head_000_r', 'berd_003_u', 'uppr_004_r', 'lowr_002_r', 'feet_001_u', 'accs_002_u', 'jbib_003_u']
  assert.deepEqual(dressed([[1, 3], [3, 4], [4, 2], [6, 1], [8, 2], [11, 3]]), [outfit, []])
  // Nada muda na tela, nem os braços e a camisa de baixo, que são os da jaqueta.
  const told: string[] = []
  clothes.onLacking = (ped, slot, drawable) => told.push(`${ped} ${slot} ${drawable}`)
  assert.deepEqual(dressed([[1, 60], [3, 0], [4, 90], [6, 80], [8, 0], [11, 300]]), [outfit, ['1:60', '4:90', '6:80', '11:300']])
  // Só o que ainda não se disse.
  assert.deepEqual(told, ['mp_m_freemode_01 1 60'])
  assert.deepEqual(dressed([[1, -1], [3, 0], [4, 0], [6, 0], [8, 2], [11, 533]]), [['head_000_r', 'uppr_000_r', 'lowr_000_r', 'feet_000_u', 'accs_002_u', `${pack}^jbib_000_u`], []])
  // Com a resource parada, a peça dela sai.
  clothes.learn([], () => undefined)
  assert.deepEqual(dressed([[6, 1], [11, 533]])[0], ['head_000_r', 'uppr_000_r', 'lowr_000_r', 'feet_001_u', 'jbib_000_u'])
  // Quem não tem o modelo em arquivo, como o Michael, usa esse corpo.
  assert.equal(clothes.has(joaat('player_zero')), false)
  assert.deepEqual(clothes.lent().map(({ shape }) => fileNamed(shape)), ['head_000_r', 'uppr_000_r', 'lowr_000_r', 'feet_000_u', 'jbib_000_u'])
})

test('as peças dos pacotes do jogo, exportadas cada um numa pasta, vêm depois das do corpo, na ordem em que eles saíram', () => {
  const folder = join(root, 'peds-dlc')
  const put = (path: string, color: number) => {
    mkdirSync(join(folder, path, '..'), { recursive: true })
    writeFileSync(join(folder, path), cloth(color))
  }
  put('mp_m_freemode_01/jbib_000_u.ydd', 1)
  put('mp_m_freemode_01/jbib_001_u.ydd', 1)
  put('dlc/mpheist/mp_m_freemode_01_mp_m_heist/jbib_000_u.ydd', 2)
  put('dlc/mpheist/mp_f_freemode_01_mp_f_heist/jbib_000_u.ydd', 2)
  put('dlc/mpbeach/mp_m_freemode_01_mp_m_beach/jbib_000_u.ydd', 3)
  put('dlc/mpbeach/mp_m_freemode_01_mp_m_beach/jbib_002_u.ydd', 3)
  put('dlc/mpbeach/mp_m_freemode_01_mp_m_beach/uppr_000_r.ydd', 3)
  put('dlc/mpbeach/mp_m_freemode_01_p_mp_m_beach/p_head_000.ydd', 3)
  const clothes = wardrobe([loja])
  clothes.learnBodies(folder)
  const where = (slot: number, drawable: number) => {
    const piece = clothes.wornBy(MALE, wearing(slot, drawable)).worn.find((piece) => piece.slot === slot)
    return piece && clothes.order(piece.shape)!.file.split(/[\\/]/).slice(-2).join('/')
  }
  const [beach, heist] = ['mp_m_freemode_01_mp_m_beach', 'mp_m_freemode_01_mp_m_heist']
  // A 3 não existe no pacote, e a 6 em diante não está em arquivo: fica a primeira do corpo.
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((drawable) => where(SHIRT, drawable)), ['mp_m_freemode_01/jbib_001_u.ydd', `${beach}/jbib_000_u.ydd`, 'mp_m_freemode_01/jbib_000_u.ydd', `${beach}/jbib_002_u.ydd`, `${heist}/jbib_000_u.ydd`, 'mp_m_freemode_01/jbib_000_u.ydd'])
  assert.equal(where(SHIRT, 533), `stream/${pack}^jbib_000_u.ydd`)
  // Uma pasta exportada depois entra sem reiniciar.
  put('dlc/mpluxe/mp_m_freemode_01_mp_m_luxe/jbib_000_u.ydd', 4)
  clothes.learnBodies(folder)
  assert.equal(where(SHIRT, 6), 'mp_m_freemode_01_mp_m_luxe/jbib_000_u.ydd')
})

test('os pacotes do jogo são numerados na ordem do setup2.xml deles, e não na de lançamento', () => {
  const folder = join(root, 'peds-ordem')
  const put = (path: string) => {
    mkdirSync(join(folder, path, '..'), { recursive: true })
    writeFileSync(join(folder, path), cloth(1))
  }
  put('mp_m_freemode_01/jbib_000_u.ydd')
  const packs = ['mpbeach', 'mpchristmas', 'mpbusiness', 'mpchristmas2', 'mpheist', 'mpreplay', 'mpvalentines2', 'mplowrider2', 'mpbiker', 'mpimportexport', 'mpsum2_g9ec', 'mpchristmas3']
  for (const pack of packs) put(`dlc/${pack}/mp_m_freemode_01_${pack}/jbib_000_u.ydd`)
  // O mpg9ec traz 3, e o jogo só conta a primeira.
  for (const number of [0, 1, 2]) put(`dlc/mpg9ec/mp_m_freemode_01_mpg9ec/jbib_00${number}_u.ydd`)
  packs.splice(-2, 0, 'mpg9ec')
  const clothes = wardrobe([loja])
  clothes.learnBodies(folder)
  const packOf = (drawable: number) => clothes.order(clothes.wornBy(MALE, wearing(SHIRT, drawable)).worn.find(({ slot }) => slot === SHIRT)!.shape)!.file.split(/[\\/]/).at(-3)
  assert.deepEqual(packs.map((_, i) => packOf(i + 1)), packs)
})

test('a peça chega à tela com os ossos que levam cada ponto e a textura que o ped escolheu', () => {
  const clothes = wardrobe([loja])
  const [{ shape }] = clothes.wornBy(MALE, wearing(SHIRT, 534, 1)).worn as [{ shape: string }]
  const { head, piece } = opened(readWorn(clothes.order(shape)!)!)
  assert.deepEqual([head.slot, head.parts.length, head.rest.parents.length, head.parts[0].name], [SHIRT, 1, POSED.length, 'camisa_b'])
  assert.deepEqual([...piece(head.parts[0].bones).subarray(0, 8)], [POSED.indexOf(45509), 0, 0, 0, 255, 0, 0, 0])
  assert.equal(opened(readPaint(clothes.paintOrder(head.parts[0].paint)!)!).head.width, 8)
  // Sem o .ytd, vale a textura que vem no próprio modelo.
  const [plain] = clothes.wornBy(MALE, wearing(SHOES, 147)).worn as [{ shape: string }]
  const own = opened(readWorn(clothes.order(plain.shape)!)!).head.parts[0]
  const paint = opened(readPaint(clothes.paintOrder(own.paint)!)!)
  assert.equal(paint.piece(paint.head.data).readUInt16LE(0), 3)
})

test('a build do jogo é a que o cfg pede com set, e o último vale', () => {
  assert.equal(gameBuildOf(['ensure x', 'set sv_enforceGameBuild 2944', 'set sv_enforceGameBuild 3095 # nota']), 3095)
  assert.equal(gameBuildOf(['set sv_enforceGameBuild "mp2024_02"']), 3407)
  assert.equal(gameBuildOf(['sv_enforceGameBuild 3095', '# set sv_enforceGameBuild 3095']), 3258)
})
