import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { decodeGit } from './git'
import { commandEnvironment } from './environment'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from './workbench'

/** 目录入口仅来自已选工作区的 Git 索引。未跟踪文件和常见密钥文件不做预览，也不默认注入模型。 */
export async function trackedFiles(root: string) {
  const { stdout } = await promisify(execFile)('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--', '.'],
    { cwd:root, env:commandEnvironment(process.env), timeout:5000, maxBuffer:8*1024*1024, encoding:'buffer' })
  return decodeGit(stdout).split('\0').filter(path => path && !path.split('/').some(name =>
    name.startsWith('.') || /^(auth\.json|credentials.*|id_rsa|id_ed25519|.*\.(pem|key|p12|pfx))$/i.test(name)))
}

/** 仅接受当前索引中精确匹配的相对路径，拒绝链接、设备、超限内容和非 UTF-8 文本。 */
export async function preview(root: string, path: string) {
  if (!path || !(await trackedFiles(root)).includes(path)) throw new UserError('文件不在可预览列表内', 404)
  const file = join(root, path)
  if (await realpath(file) !== file || relative(root,file).startsWith('..'+sep)) throw new UserError('无法预览符号链接', 403)
  const expected = await lstat(file,{bigint:true})
  if (!expected.isFile()) throw new UserError('只支持普通文件')
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try { return await readVerified(file,handle,expected) }
  finally { await handle.close() }
}

/**
 * O_NOFOLLOW 只约束末级；父目录可能在路径检查和 open 之间被替换。读取前后都要求
 * 路径仍无链接，且路径、已打开描述符与最初元数据指向同一文件。失败不返回部分内容，
 * 调用方负责关闭描述符。该检测用于可信本机的并发变更，不是隔离恶意文件系统的沙箱。
 */
export async function readVerified(file:string,handle:FileHandle,expected:{dev:bigint;ino:bigint;ctimeNs:bigint}) {
  const check = async () => {
    const actual = await handle.stat({bigint:true})
    const current = await lstat(file,{bigint:true})
    if (await realpath(file)!==file || [actual,current].some(info=>!info.isFile() || info.dev!==expected.dev ||
        info.ino!==expected.ino || info.ctimeNs!==expected.ctimeNs)) throw new UserError('文件正在变化，请刷新重试',409)
    return actual
  }
  const info = await check()
  if (info.size > 256n*1024n) throw new UserError('只支持不超过 256 KiB 的普通文本文件')
  const buffer = Buffer.alloc(Number(info.size)+1)
  const { bytesRead } = await handle.read(buffer)
  await check()
  if (bytesRead !== Number(info.size)) throw new UserError('文件正在变化，请刷新重试',409)
  try {
    const text = new TextDecoder('utf-8', {fatal:true}).decode(buffer.subarray(0,bytesRead))
    if (!text.includes('\0')) return text
  } catch { /* 非 UTF-8 文件不降级为乱码，也不直接发送二进制字节。 */ }
  throw new UserError('无法预览二进制或非 UTF-8 文件')
}
