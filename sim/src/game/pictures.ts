import type { ResourceManager } from '../../engine/src/core/engine/index.ts'
import type { Texture as Streamed } from '../geometry/drawable.ts'
import { joaat } from '../geometry/meta.ts'
import { contextSetterOf, setterOf, vector } from '../natives.ts'
import { Duis } from './dui.ts'
import { props } from '../props.ts'

/** Uma imagem para a página: um arquivo como a resource o traz, ou, com o tamanho, os pontos em RGBA. */
export interface Picture {
  readonly bytes: Uint8Array
  readonly size?: readonly [width: number, height: number]
  /** Sem ele, os pontos estão em RGBA; com ele, como o .ytd os guarda, e a placa de vídeo os lê assim. */
  readonly format?: Streamed['format']
}

interface Texture {
  readonly id: number
  readonly key: string
  /** Sobe quando a imagem muda, para a página a pedir de novo. */
  version: number
  read: () => Picture | undefined
  /** Os pontos de uma textura criada vazia, que o script pinta um a um. */
  readonly pixels?: Uint8Array
  readonly width?: number
  readonly height?: number
  /** A página de CreateDui que ela mostra: não há imagem para ler, a tela põe a própria página ali. */
  readonly dui?: number
}

/** O lado maior de uma textura que um script cria: a placa de vídeo também não passa disto. */
const LARGEST = 8192

/** As texturas que os scripts de um client criam, pelo nome com que DrawSprite, DrawMarker e afins as pedem. */
export class Pictures {
  readonly #client: ResourceManager
  readonly #dicts = new Map<number, string>()
  readonly #named = new Map<string, Texture>()
  readonly #textures = new Map<number, Texture>()
  /** O que os scripts puseram no lugar das texturas de um modelo (AddReplaceTexture), pela que saiu. */
  readonly #replaced = new Map<string, { readonly dict: number; readonly name: string; readonly by: readonly [dict: string | null, name: string | null] }>()
  /** As páginas que os scripts usam como textura. */
  readonly duis: Duis
  #last = 0

  constructor(client: ResourceManager) {
    this.#client = client
    this.duis = new Duis(client)
    this.#natives()
  }

  /**
   * Como a página pede a imagem de uma textura: muda quando ela muda. `dui.` e um número para a que é uma página. As que as
   * resources trazem na pasta stream vão pelo nome; undefined para as do jogo, que não estão aqui.
   */
  find(dict: string | null, name: string | null): string | undefined {
    const texture = this.#named.get(keyOf(dict, name))
    if (texture?.dui !== undefined) return `dui.${texture.dui}`
    if (texture !== undefined) return `${texture.id}.${texture.version}`
    return dict && name && props.brings(dict) ? `${keyOf(dict, name)}.0` : undefined
  }

  /** Troca a textura `name` do modelo ou do .ytd `dict`; sem `by`, volta a de antes. */
  replace(dict: string | null, name: string | null, by?: readonly [dict: string | null, name: string | null]): void {
    const key = keyOf(dict, name)
    if (by === undefined || keyOf(...by) === key) this.#replaced.delete(key)
    else this.#replaced.set(key, { dict: joaat(dict ?? ''), name: (name ?? '').toLowerCase(), by })
  }

  /** As trocas que valem agora, com a imagem de cada uma como a página a pede. */
  get replaced() {
    return [...this.#replaced.values()].flatMap(({ dict, name, by }) => {
      const image = this.find(...by)
      return image === undefined ? [] : [{ dict, name, image }]
    })
  }

  read(id: string): Picture | undefined {
    const key = id.slice(0, id.lastIndexOf('.'))
    const slash = key.indexOf('/')
    if (slash < 0) return this.#textures.get(Number(key))?.read()
    const texture = props.textureOf(key.slice(0, slash), key.slice(slash + 1))
    return texture && { bytes: texture.data, size: [texture.width, texture.height], format: texture.format }
  }

  #natives(): void {
    const set = setterOf(this.#client)
    const withContext = contextSetterOf(this.#client)
    const add = (dict: number, name: string | null, texture: Pick<Texture, 'read'> & Partial<Texture>) => {
      const key = keyOf(this.#dicts.get(dict) ?? '', name)
      const made = { ...texture, id: ++this.#last, key, version: 0 }
      this.#textures.set(made.id, made)
      this.#named.set(key, made)
      return made.id
    }
    const fileOf = (resource: { name: string; file(path: string): Uint8Array | undefined }, file: string | null) => {
      const inline = /^data:[^,]*;base64,(.*)$/s.exec(file ?? '')?.[1]
      if (inline !== undefined) return () => ({ bytes: Buffer.from(inline, 'base64') })
      const path = (file ?? '').replaceAll('\\', '/').replace(/^\/+/, '')
      if (resource.file(path) === undefined) this.#client.output.diagnose(resource.name, `a textura não tem imagem: ${path} não está nos arquivos que ${resource.name} manda ao client.`)
      return () => {
        const bytes = resource.file(path)
        return bytes && { bytes }
      }
    }

    set('CreateRuntimeTxd', 'long', 'char* name', (name: string | null) => {
      this.#dicts.set(++this.#last, (name ?? '').toLowerCase())
      return this.#last
    })
    set('CreateRuntimeTexture', 'long', 'long dict, char* name, int width, int height', (dict: number, name: string | null, width: number, height: number) => {
      const size = [width, height].map((side) => Math.max(1, Math.min(LARGEST, side))) as [number, number]
      const pixels = new Uint8Array(size[0] * size[1] * 4)
      return add(dict, name, { pixels, width: size[0], height: size[1], read: () => ({ bytes: pixels, size }) })
    })
    withContext('CreateRuntimeTextureFromImage', 'long', 'long dict, char* name, char* file', (ctx, dict, name, file) => add(dict, name, { read: fileOf(ctx.resource, file) }))
    withContext('SetRuntimeTextureImage', 'BOOL', 'long texture, char* file', (ctx, id, file) => {
      const texture = this.#textures.get(id)
      if (texture === undefined) return false
      texture.read = fileOf(ctx.resource, file)
      texture.version++
      return true
    })
    set('CreateRuntimeTextureFromDuiHandle', 'long', 'long dict, char* name, char* dui', (dict: number, name: string | null, handle: string | null) => {
      const dui = this.duis.idOf(handle)
      const [width, height] = this.duis.sizeOf(dui) ?? [4, 4]
      return add(dict, name, { read: () => undefined, width, height, ...(dui === undefined ? {} : { dui }) })
    })
    set('SetRuntimeTexturePixel', 'void', 'long texture, int x, int y, int r, int g, int b, int a', (id: number, x: number, y: number, ...color: number[]) => {
      const { pixels, width = 0, height = 0 } = this.#textures.get(id) ?? {}
      if (pixels !== undefined && x >= 0 && y >= 0 && x < width && y < height) pixels.set(color, (y * width + x) * 4)
    })
    set('CommitRuntimeTexture', 'void', 'long texture', (id: number) => {
      const texture = this.#textures.get(id)
      if (texture !== undefined) texture.version++
    })
    set('GetRuntimeTextureWidth', 'int', 'long texture', (id: number) => this.#sizeOf(this.#textures.get(id))[0])
    set('GetRuntimeTextureHeight', 'int', 'long texture', (id: number) => this.#sizeOf(this.#textures.get(id))[1])
    set('GetRuntimeTexturePitch', 'int', 'long texture', (id: number) => this.#sizeOf(this.#textures.get(id))[0] * 4)
    // 4 x 4 é o que o jogo dá para uma textura que ele não tem.
    set('GetTextureResolution', 'Vector3', 'char* dict, char* name', (dict: string | null, name: string | null) => {
      const key = keyOf(dict, name)
      const streamed = this.#named.has(key) || !dict || !name ? undefined : props.sizeOf(dict, name)
      return vector([...(streamed ?? this.#sizeOf(this.#named.get(key))), 0])
    })
    // As do jogo e as da pasta stream contam como carregadas: um script espera por elas num laço.
    set('HasStreamedTextureDictLoaded', 'BOOL', 'char* dict', () => true)
    set('RequestStreamedTextureDict', 'void', 'char* dict, BOOL now', () => {})
    set('SetStreamedTextureDictAsNoLongerNeeded', 'void', 'char* dict', () => {})
  }

  #sizeOf(texture: Texture | undefined): readonly [number, number] {
    if (texture?.width !== undefined) return [texture.width, texture.height!]
    return imageSize(texture?.read()?.bytes) ?? [4, 4]
  }
}

const keyOf = (dict: string | null, name: string | null) => `${dict ?? ''}/${name ?? ''}`.toLowerCase()

/** O tamanho de um PNG ou de um JPEG, pelo cabeçalho. */
function imageSize(bytes: Uint8Array | undefined): [width: number, height: number] | undefined {
  if (bytes === undefined || bytes.length < 24) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0) === 0x89504e47) return [view.getUint32(16), view.getUint32(20)]
  if (view.getUint16(0) !== 0xffd8) return undefined
  // Os pedaços de um JPEG, até o que diz o tamanho.
  for (let at = 2; at + 9 < bytes.length; at += 2 + view.getUint16(at + 2)) {
    const kind = bytes[at + 1]!
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return [view.getUint16(at + 7), view.getUint16(at + 5)]
  }
  return undefined
}
