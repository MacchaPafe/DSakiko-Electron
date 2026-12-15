import { existsSync, readFileSync } from 'node:fs'
import { list } from 'tar'
import { expect, test } from 'vitest'
import { createWasmCore } from '../../src/renderer/src/performance/cubism/wasm.js'

const binary = 'src/renderer/src/performance/cubism/core.wasm'
const archive = 'resources/builtin-characters/archives/sakiko.tar.gz'

test.skipIf(!existsSync(binary) || !existsSync(archive))(
  '同一份 moc 可独立驱动多个实例，销毁其中一个不影响另一个，也不改写缓存',
  async () => {
    const chunks = []
    let first
    await list({
      file: archive,
      onReadEntry(entry) {
        if (!first && entry.path.endsWith('.moc3')) {
          first = entry.path
          entry.on('data', (chunk) => chunks.push(chunk))
        }
      }
    })
    const cached = Buffer.concat(chunks)
    expect(cached.length).toBeGreaterThan(0)
    const bytes = Uint8Array.from(cached).buffer
    const core = createWasmCore(await WebAssembly.compile(readFileSync(binary)))
    const a = core.Moc.fromArrayBuffer(bytes)
    const b = core.Moc.fromArrayBuffer(bytes)
    const left = core.Model.fromMoc(a)
    const right = core.Model.fromMoc(b)
    expect(left.parameters.values.buffer).not.toBe(right.parameters.values.buffer)
    const index = left.parameters.ids.indexOf('ParamAngleX')
    expect(index).toBeGreaterThanOrEqual(0)
    const value = right.parameters.values[index]
    left.parameters.values[index] = value + 1
    left.update()
    expect(right.parameters.values[index]).toBe(value)
    left.release()
    a._release()
    right.update()
    expect(right.drawables.vertexPositions.some((vertices) => vertices.some((v) => v !== 0))).toBe(
      true
    )
    expect(Buffer.from(bytes).equals(cached)).toBe(true)
    right.release()
    b._release()
  }
)
