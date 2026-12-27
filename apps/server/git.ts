import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { devNull } from 'node:os'
import { stat } from 'node:fs/promises'
import type { Review } from '../../packages/protocol'
import { commandEnvironment } from './environment'

/** 只接受服务端确定的工作区，禁用外部 Diff/文本转换；超时和超大输出显式失败，不显示残缺的审查结果。 */
const git = async (cwd: string, ...args: string[]) => {
  const {stdout} = await promisify(execFile)('git', [
    '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'color.ui=false', ...args,
  // 仅读取分支、状态或差异也可能让 Git 调用仓库配置的子程序，不能把专用变量传入进程树。
  ], { cwd, env:commandEnvironment(process.env), timeout:5000, maxBuffer:2*1024*1024, encoding:'buffer' })
  // 严格解码，不把非法文件名字节映射到名称碰巧含替代字符的其他工作树。
  return decodeGit(stdout)
}

/** Git 路径不能丢失 BOM 或非法字节。无法完整表示时拒绝本次目录或差异读取。 */
export function decodeGit(bytes: Buffer) {
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
}

/** 非仓库或 Git 不可用不影响对话。仅在用户主动展开变更时读取文件差异。 */
export async function branch(cwd: string) {
  try { return (await git(cwd, 'symbolic-ref', '--short', 'HEAD')).trim() }
  catch { return null }
}

/** 只在用户显式选择 --worktrees 时展开已存在的工作树，不创建、删除或切换任何检出。 */
export async function worktrees(cwd: string) {
  const output = await git(cwd,'worktree','list','--porcelain','-z')
  const paths: string[] = []
  for (const record of output.split('\0\0')) {
    const [entry,...details] = record.split('\0')
    if (!entry.startsWith('worktree ') || details.includes('bare') || details.some(d => d.startsWith('prunable'))) continue
    const path = entry.slice(9)
    if (await stat(path).then(s=>s.isDirectory(),()=>false)) paths.push(path)
  }
  return paths
}

/** 比较选定目录下相对 HEAD 的暂存及未暂存变更。未跟踪文件只列名称，不读取内容。 */
export async function review(cwd: string): Promise<Review> {
  // 首次提交前没有 HEAD：用当前仓库对象格式的空树作基准。hash-object 不带 -w，不写对象。
  let base:string
  // 锁定本次读取的比较对象。切分支或提交后不把新 HEAD 的补丁当作与上一张快照同一基线。
  try { base=(await git(cwd, 'rev-parse', '--verify', 'HEAD')).trim() }
  catch (error) {
    if (!await branch(cwd)) throw error
    base = (await git(cwd, 'hash-object', '-t', 'tree', devNull)).trim()
  }
  const [diff, status, ref] = await Promise.all([
    git(cwd,'-c','core.quotePath=false','diff','--no-color','--no-ext-diff','--no-textconv','--relative','--src-prefix=a/','--dst-prefix=b/',base,'--','.'),
    git(cwd,'-c','core.quotePath=false','-c','color.status=false','status','--short','--untracked-files=all','--','.'),branch(cwd),
  ])
  return { diff, status, branch: ref, base }
}
