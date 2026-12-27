import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { decodeGit } from './git'
import { commandEnvironment } from './environment'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { UserError } from './workbench'

/** 默认目录仅来自索引；审查面板按启动授权另取未跟踪清单，二者绝不合并。路径由 Git 枚举而非客户端拼接。 */
async function list(root:string,untracked:boolean){
  const mode=untracked?['--others','--exclude-standard']:['--cached']
  const { stdout } = await promisify(execFile)('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'ls-files', '-z',...mode, '--', '.'],
    { cwd:root, env:commandEnvironment(process.env), timeout:5000, maxBuffer:8*1024*1024, encoding:'buffer' })
  return decodeGit(stdout).split('\0').filter(path => path && !/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(path) && !path.split('/').some(name =>
    name.startsWith('.') || /^(auth\.json|credentials.*|id_rsa|id_ed25519|.*\.(pem|key|p12|pfx))$/i.test(name)))
}

/** 文件选择与引用只用索引，不能调用未跟踪审查入口。 */
export const trackedFiles=(root:string)=>list(root,false)
/** 审查只列非忽略的候选名；内容仍须主动选中并重新验证。 */
export const untrackedFiles=(root:string)=>list(root,true)

/** 仅接受当前授权清单中精确匹配的相对路径，拒绝链接、设备、超限内容和非 UTF-8 文本。 */
export async function preview(root: string, path: string,untracked=false) {
  if (!path || !(await list(root,untracked)).includes(path)) throw new UserError('文件不在可预览列表内', 404)
  const file = join(root, path)
  if (await realpath(file) !== file || relative(root,file).startsWith('..'+sep)) throw new UserError('无法预览符号链接', 403)
  const expected = await lstat(file,{bigint:true})
  if (!expected.isFile()) throw new UserError('只支持普通文件')
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const value=await readVerified(file,handle,expected)
    // 读取期间若文件已入库或被加入忽略清单，丢弃结果，不能跨清单悄悄展示。
    if(untracked&&!(await untrackedFiles(root)).includes(path))throw new UserError('文件正在变化，请刷新重试',409)
    return value
  }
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
