import { execFileSync } from 'node:child_process'

/**
 * 发布前确认远端标签指向已验收的源提交，兼容轻量标签和附注标签。
 * @param {object} options 仓库、版本标签和已验证的候选提交。
 */
export function ensureReleaseTag({ repository, tag, revision }) {
  const ref = 'refs/tags/' + tag

  function matchesRemote() {
    const output = execFileSync('git', ['ls-remote', '--tags', 'origin', ref, ref + '^{}'], {
      encoding: 'utf8'
    }).trim()
    if (!output) return false
    const refs = new Map(
      output.split('\n').map((line) => {
        const [sha, name] = line.split('\t')
        return [name, sha]
      })
    )
    const sha = refs.get(ref + '^{}') ?? refs.get(ref)
    if (sha !== revision) throw new Error(`标签 ${tag} 已指向 ${sha}，候选源提交为 ${revision}。`)
    return true
  }

  if (matchesRemote()) return
  try {
    execFileSync(
      'gh',
      [
        'api',
        '--method',
        'POST',
        `repos/${repository}/git/refs`,
        '-f',
        `ref=${ref}`,
        '-f',
        `sha=${revision}`
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: {
          ...process.env,
          GH_TOKEN: process.env.DSAKIKO_RELEASE_TAG_TOKEN || process.env.GH_TOKEN
        }
      }
    )
  } catch (error) {
    // 接口超时或另一端刚刚建好标签时，按远端真实状态恢复。
    if (matchesRemote()) return
    if (!/\b403\b/.test(error.stderr ?? '')) throw error
    throw new Error(
      `GitHub 拒绝创建标签 ${tag}。请用有权限的账号运行 git push origin ${revision}:${ref}，再重试同一候选；也可为工作流配置 DSAKIKO_RELEASE_TAG_TOKEN。`,
      { cause: error }
    )
  }
  if (!matchesRemote()) throw new Error(`GitHub 创建标签后无法核实 ${ref}。`)
}
