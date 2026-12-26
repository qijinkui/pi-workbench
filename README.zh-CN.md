# Pi Workbench

[English](README.md) · MIT · Web / macOS（Apple Silicon）

在一个工作台中按项目管理 Pi 对话、逐次批准工具、运行本地测试并查看 Git 差异。界面语言为简体中文。项目独立实现，参考 [Pi Web](https://github.com/agegr/pi-web) 的使用场景与 [Codex 桌面应用](https://openai.com/index/introducing-the-codex-app/) 的交互，不属于 OpenAI 官方产品。

## 先试离线演示

开发环境需要 Node.js 24 LTS 和 Corepack。`packageManager` 已固定 pnpm 10.30.3。

```sh
git clone https://github.com/qijinkui/pi-workbench.git
cd pi-workbench
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm demo
```

打开 **http://127.0.0.1:31415**，试着切换项目，选择「逐次审批」发送消息，再刷新页面。演示使用合成数据，不连接模型、不访问真实 Pi 配置或项目。Ctrl+C 停止服务。

## 构建 Mac 应用

需要 Apple Silicon、macOS 14.5 或更新版本和 Xcode 命令行工具。完成上述依赖安装后，在仓库根目录执行：

```sh
corepack pnpm mac
```

脚本输出 `dist/mac-版本-随机串/`，含 `Pi Workbench.app`、ZIP 和 SHA-256 校验文件。可双击本机构建的应用，无需另开终端、另装 Node 或常驻浏览器。构建下载固定版本的官方 Node 并检查摘要；也可用 `PW_NODE_ARCHIVE` 指向同版压缩包。应用只有本地 ad-hoc 签名，**没有 Apple 开发者签名或公证**。请优先从可信源码构建，不要关闭系统安全检查。

1. 首次启动进入离线演示。点击右上角「打开项目」或按 ⌘O，选择一个或多个可信目录。
2. 按需勾选历史、编码工具、技能与指令、已有工作树、本地终端。这些选项彼此独立，每次重新选择。
3. 切换工作区会停止旧任务并丢弃临时草稿；不会回滚已经完成的磁盘修改。退出应用会关闭其专属服务。

## 连接真实 Pi

先在 Pi CLI 配好供应商。桌面应用沿用本机 Pi 目录；通过 Finder 启动时，不会自动继承终端里的临时环境变量。Web 版在停止演示后运行：

```sh
corepack pnpm start --workspace /你的/可信项目绝对路径 --history --tools --terminal
```

| 参数 | 启用内容 |
| --- | --- |
| `--workspace` | 可重复指定；省略时使用当前目录。`--port 0` 可随机选择空闲端口。 |
| `--history` | 列出所选目录的 Pi 历史。预览活动上下文，首次续聊派生文件，不改写来源。新 Pi 对话仍由 SDK 保存。 |
| `--tools` | 允许从「仅对话」切换到「编码 · 逐次审批」。读、写、精确编辑、Bash 调用分别确认；超时或取消默认拒绝。 |
| `--resources` | 加载 Pi 用户技能、项目 `.pi/skills`、`.agents/skills` 及 SDK 发现的上下文指令。所选目录的祖先指令也可能包含在内。不会自动运行扩展脚本。 |
| `--worktrees` | 展开指定 Git 仓库的全部有效检出，包括其他目录的工作树。不会创建、删除或切换分支。 |
| `--terminal` | 允许手动输入单次非交互 Bash 命令。核对审批卡后才执行；无需模型，输出不进入对话。 |

**权限边界**：仅适合可信单用户设备和可信项目。Web 版监听 `127.0.0.1`，不认证其他本机进程，不要共享端口或反向代理。桌面版额外使用独立的临时访问凭证。审批不是沙箱；批准的操作以当前用户身份执行，范围不限于项目目录。模型可能收到正文、引用的文件、历史上下文、技能、项目指令和工具结果。不要在消息或命令中输入密钥。

## 常用操作

- Enter 发送，Shift+Enter 换行。⌘/Ctrl+K 搜索标题，⌘/Ctrl+B 折叠侧栏。部分浏览器会优先处理自己的快捷键。
- 草稿箱、置顶、重命名与导航保存在当前标签页的会话存储中，服务重启后不自动恢复。存储不可用时只保留内存副本。浏览器主题与侧栏宽度使用本地存储。
- 运行中可追加一条仅对话消息。原任务失败、截断或取消时不执行追加。若响应丢失，先点击「核对回执」，不要换一份草稿重复发送。
- 同一工作区一次只运行一个编码任务或本地命令。终端每次从项目目录开始，最长 120 秒，展示最近一次命令的前 64 KiB 输出。不是持续的交互式 PTY。
- 文件面板只预览 Git 跟踪的普通 UTF-8 文本（最多 256 KiB），过滤隐藏路径和部分常见密钥文件名，不是通用敏感信息检测。只有主动加入草稿并发送后才进入消息。
- 变更面板比较相对 HEAD 的已暂存与未暂存变更；未跟踪文件只列名称。首次提交前使用空树。差异超过 2 MiB 时提示错误。

## 验证与限制

`corepack pnpm test` 在临时目录用真实 SDK 和本地模拟供应商测试。`node tests/desktop.mjs '/路径/Pi Workbench.app'` 验证签名、WebKit、随包 SDK、历史恢复和进程退出。修改前端后需重新构建并重启。

当前未提供任意扩展执行、子代理管理、交互式 PTY、英文界面或自动更新。控件尺寸对齐不代表与参考应用完全一致。更多信息见[架构与验收](docs/architecture.md)。
