import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { writeJson } from '../../src/backend/core/files.js'

/**
 * 为引导测试生成最小的四套模型，供目录和归档测试复用。
 * @param {string} root 测试的临时目录。
 * @returns {Promise<string>} 内置角色清单所在目录。
 */
export async function builtinCharacterFixtures(root) {
  const source = path.join(root, 'builtin-fixture')
  const characters = []
  for (const [id, name, themeColor, formIds] of [
    ['sakiko', '祥子', '#7799CC', ['black', 'white']],
    ['anon', '爱音', '#FF8899', ['default']],
    ['soyo', '素世', '#FFDD88', ['default']]
  ]) {
    const forms = []
    for (const formId of formIds) {
      const directory = 'models/' + id + '-' + formId
      await writeJson(path.join(source, directory, 'model.model3.json'), {
        Version: 3,
        FileReferences: { Moc: 'model.moc3', Textures: [] }
      })
      await writeFile(path.join(source, directory, 'model.moc3'), id + ':' + formId)
      forms.push({ id: formId, directory, entry: 'model.model3.json' })
    }
    characters.push({
      id,
      name,
      description: name,
      themeColor,
      defaultFormId: forms[0].id,
      previewFormId: forms.at(-1).id,
      forms
    })
  }
  await writeJson(path.join(source, 'manifest.json'), { version: 1, characters })
  return source
}
