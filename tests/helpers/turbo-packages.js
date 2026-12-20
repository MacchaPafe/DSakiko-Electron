import { createHash } from 'node:crypto'

/** 微型发布源。只替换网络和大文件，保留清单校验、文件入库、安装及形态绑定流程。 */
export function turboPackages() {
  const files = new Map()
  const packages = new Map()
  function add(id, kind, contents, characterId) {
    const entries = Object.entries(contents).map(([path, content]) => {
      const bytes = Buffer.from(content)
      files.set(path, bytes)
      return {
        path,
        source: kind === 'voice' ? 'voices' : id === 'gsv.v5turbo' ? 'gsv-turbo' : 'gsv',
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex')
      }
    })
    packages.set(id, {
      id,
      kind,
      characterId,
      available: true,
      version: 'test',
      requires: [],
      files: entries
    })
  }
  function voice(id, text = '参考台词', recommendedArchitecture = 'v5turbo') {
    const definition = {
      schemaVersion: 1,
      characterId: id,
      architecture: 'v2ProPlus',
      recommendedArchitecture,
      weights: { gpt: 'a.ckpt', sovits: 'b.pth' },
      forms: { default: { defaultReference: { audio: 'c.wav', text, language: 'ja' } } }
    }
    add(
      'voice.' + id,
      'voice',
      {
        [id + '/a.ckpt']: id + 'gpt',
        [id + '/b.pth']: '06' + id + 'sovits',
        [id + '/c.wav']: id + text,
        [id + '/voice.json']: JSON.stringify(definition)
      },
      id
    )
  }
  voice('anon')
  voice('soyo')
  add('gsv.v2ProPlus', 'gsv', {
    'pretrained_models/sv/pretrained_eres2netv2w24s4ep4.ckpt': 'encoder',
    'pretrained_models/v2Pro/s2Gv2ProPlus.pth': '06legacy'
  })
  add('gsv.v5turbo', 'gsv', {
    'gsv-v5-pretrained/s2Gv5turbo.pth': 'PKv5turbo',
    'gsv-v5-pretrained/vocoder.pth': 'vocoder'
  })
  return {
    voice,
    setupOptions: {
      catalog: {
        platform: 'darwin',
        arch: 'arm64',
        components: async () => structuredClone([...packages.values()]),
        select: async (ids) =>
          structuredClone(
            ids.map((id) => packages.get(id) ?? { id, kind: 'gsv', available: false, files: [] })
          )
      }
    },
    fetch: async (url) => {
      const path = [...files.keys()].find((name) => url.endsWith('/' + name))
      return path ? new Response(files.get(path)) : new Response(null, { status: 404 })
    }
  }
}
