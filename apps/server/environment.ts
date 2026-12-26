/**
 * Git、文件目录、模型 Bash 和手动终端均不需要网关或 MCP 凭据。按调用复制环境，不能临时修改
 * process.env，否则并行的模型请求可能在还原前读取到错误值。stdio MCP 则从空环境显式映射。
 */
export function commandEnvironment(env:NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(env).filter(([key])=>!/^PW_(MODEL|MCP)_/i.test(key)))
}
