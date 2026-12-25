// Um .ytd com uma textura DXT5, para testar o recorte do minimapa sem depender de um arquivo do jogo.
import { deflateRawSync } from 'node:zlib'

/** `alpha(x, y)` diz a transparência, de 0 a 255, de cada bloco de 4 x 4 pontos. */
export function ytd(name, width, height, alpha, color = 0) {
  // Uma página de 8 KB para a seção virtual e as que os pontos pedirem.
  const data = Buffer.alloc(0x2000 + Math.ceil((width * height) / 0x2000) * 0x2000)
  const at = (offset) => 0x5000_0000 + offset
  data.writeUInt32LE(at(0x100), 0x30)
  data.writeUInt16LE(1, 0x38)
  data.writeUInt32LE(at(0x200), 0x100)
  data.writeUInt32LE(at(0x180), 0x200 + 0x28)
  data.write(`${name}\0`, 0x180, 'latin1')
  data.writeUInt16LE(width, 0x250)
  data.writeUInt16LE(height, 0x252)
  data.writeUInt16LE(width, 0x256)
  data.write('DXT5', 0x258, 'latin1')
  data.writeUInt32LE(0x6000_0000, 0x270)
  for (let y = 0; y < height / 4; y++) {
    for (let x = 0; x < width / 4; x++) {
      const block = 0x2000 + (y * (width / 4) + x) * 16
      data.fill(alpha(x, y), block, block + 2)
      data.writeUInt16LE(color, block + 8)
      data.writeUInt16LE(color, block + 10)
    }
  }
  const head = Buffer.alloc(16)
  head.write('RSC7', 0, 'latin1')
  head.writeUInt32LE(13, 4)
  head.writeUInt32LE(1 << 17, 8)
  head.writeUInt32LE(((data.length - 0x2000) / 0x2000) << 17, 12)
  return Buffer.concat([head, deflateRawSync(data)])
}
