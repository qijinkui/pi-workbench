# Pi Workbench

[English](README.md) · MIT · Web 预览版

在浏览器里按项目管理 Pi 对话，查看流式回复，并在右侧审查 Git 变更。当前界面为简体中文。

## 不接模型，先看界面

需要 Node.js 24 LTS 和 pnpm 10.30.3。使用 Corepack 时，将命令中的 `pnpm` 换成 `corepack pnpm`。

```sh
git clone https://github.com/qijinkui/pi-workbench.git
cd pi-workbench
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

打开 **http://127.0.0.1:31415**。左侧切换会话，右上角查看示例变更。试着发送一条消息，在生成过程中停止或切换会话。演示回复、模型和文件差异均为合成数据，不访问本机 Pi 账户和项目。按 Ctrl+C 停止。

## 连接真实 Pi

先在 Pi CLI 中配置可用的模型供应商。停止演示，在工作台仓库根目录执行：

```sh
pnpm start --workspace /你的/可信项目绝对路径 --history
```

| 选项 | 含义 |
| --- | --- |
| `--workspace` | 可重复指定。省略时使用当前目录。 |
| `--history` | 启动时列出指定目录的 Pi 历史。读取活动上下文，首次续聊派生新文件，不写回来源会话。 |
| `--tools` | 允许在输入框中选择完整访问。默认仅对话。 |
| `--port 0` | 使用随机可用端口，以终端打印的地址为准。 |

**权限边界**：仅限可信的单用户设备。服务只监听 `127.0.0.1`，不认证本机其他进程，不要代理到公网。完整访问可执行命令和读写文件，**不是沙箱**，范围不限于工作目录，也没有逐工具审批。模型会收到你发送的正文、附加文本、历史上下文和工具结果。请先检查 Pi 的模型配置。

## 使用提示

- Enter 发送，Shift+Enter 换行。支持中文输入法、文本附件、模型及思考深度选择。
- `⌘/Ctrl + K` 按标题搜索，`⌘/Ctrl + B` 折叠侧栏。部分快捷键可能由浏览器保留。
- 切换线程保留草稿和滚动位置。置顶、重命名和草稿限当前页面；主题与侧栏宽度保存在浏览器。
- 刷新页面不取消服务端任务，从列表重新进入会话即可。新对话使用 Pi SDK 保存，重启服务后用 `--history` 查看。页面最多显示最近 200 条消息。
- Git 面板按需读取选定目录相对 HEAD 的差异；未跟踪文件只列名称。首次提交前与空树比较，差异超过 2 MiB 时显示错误，不会自动执行 Git 写操作。
- 修改前端后，重新运行 `pnpm build` 并重启服务。`pnpm check` 做类型检查，`pnpm test` 使用隔离目录和本地模拟供应商测试。

## 当前边界

首版使用独立的 Pi 工具和资源配置，不自动加载项目指令、插件或 Skills。暂未提供扩展管理、终端、Worktree 操作、消息排队、原生桌面安装包及多语言切换。详见[架构与验收说明](docs/architecture.md)。

本项目独立实现，参考 [Pi Web](https://github.com/agegr/pi-web) 的使用场景和 [Codex 桌面应用](https://openai.com/index/introducing-the-codex-app/) 的交互，不属于 OpenAI 官方产品。
