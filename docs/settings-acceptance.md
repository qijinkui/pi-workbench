# Pi Workbench 设置对照与验收

0.5.0 的设置对照与实测记录保留如下。0.5.1 增加[中英文切换专项验收](#language-051)，不改变原对照的证据等级。

**使用入口：** 左下角「设置」或 ⌘/Ctrl+,。资源编辑器先「加入草案」，再「保存设置」。保存、登录、测试连接、执行工具是四个独立动作。自动发现的历史目录不授予项目权限。

本版实现了十类设置。下表逐项区分入口、保存、实际效果和冷启动。**不是对两款产品全部功能或当前账号开放范围的等价声明。**

## 对照依据

- **P**：Pi Web `0.24.1-20261222144122` 安装包。核对设置组件 `1309.52e874e6495ce8bc.js` 的 `settings-section-tabs`、`page-0f72f8012d6b9fb3.js` 的分类及默认值，以及 `queue-modes`、`tools/settings`、`subagents/settings`、`skills`、`plugins`、`mcp` 路由。六类为常规、模型、技能、子代理、插件、MCP。技能、子代理和插件要求打开项目。翻译只辅助定位。
- **C**：macOS `com.openai.codex` 26.1218.51550（48034）。按 `webview.asar` 的 `keys.9a4479b386f00385` 与简中资源同索引核对。下表 `S.` 代表 `settings.`。这些是**本地打包文案**，不证明某个账号能看到、保存或使用相应控件。含 IDE、其他系统、云端和实验项。没有读取用户对话或设置值。
- **交集候选**：P 有行为依据、C 有同义设置证据。**相邻**：只有部分语义重合，或 C 仅在其他界面出现。**补充**：不把单端功能算入交集。两端默认值和权限不一定相同。

## 怎样读验收表

**B** = Chromium 隔离实测；**W** = 打包后真实 WKWebView 两次独立启动；**N** = 包内 Node 两个独立进程，第二个使用新端口及票据；**S** = 真实 Pi SDK、磁盘和回环模拟服务；**T** = 协议或组件逻辑自动测试。`文件` 表示逐项校验了落盘值，不代表逐项操作了重启后的控件。`—` 表示未单独验证。多项共用一行时，最后一列只覆盖列出的样例。

### 通用、外观、通知

| 选项与对照 | 入口 / 保存 | 实际效果与默认值 | 冷启动证据 |
| --- | --- | --- | --- |
| 语言：P 六语言；C `S.ide.language`（桌面入口待核） | 通用 B / B、W | 默认简中；自动、简中、繁中、英语、韩语、俄语、阿拉伯语。B 逐一切换标题、MCP 类别及 `lang/dir`；T 验证系统语言回退 | W 英文输入框标签；并非全应用六语翻译 |
| 主题：P 预设；C `S.appearance.mode/themePreset/separateModes` | 外观 B / B、W | 默认跟随系统、中性。11 种主配色，深色可共用或另选。B 模拟系统明暗变化，未重新保存即从暖沙切到松夜再切回暖沙；另测 Zenburn。T 校验枚举和旧数据 | W 主配色暖沙、深色松夜，实际使用松夜 |
| 字体与字重：P 界面、等宽；C `S.appearance.ui/content/code` | 外观 B / B、W | 本机字体，留空系统栈；两组字重 100–600，默认 400。B 输入框 Menlo/500，代码预览 Monaco/600，RTL 下代码保持 LTR | W 输入框 Menlo/500，等宽设置验文件 |
| 字号：P 聊天与终端；C `S.appearance.uiFontSize` 等 | 外观 B / B、W | 界面 12–20、聊天 12–24、代码与终端 11–24，默认 14/15/13。B 最大字号下检查十页和代码预览；另测终端输入与日志区的计算样式 | W 聊天 19px；界面/代码 16 验文件。B 更换服务进程和端口后，终端两处仍为 Monaco/23px/600、LTR |
| 内容宽度、减动画（补充） | 外观 B / B、W | 宽 600–2000，默认 736，受可用空间约束；减动画默认关。B 测得 900px；恢复默认仅改该分类 | W 根节点宽度变量与动画标识 |
| Enter：P `enterSendMode`；C `S.general.enterBehavior` | 通用 B / B、W | 默认 Enter；另有始终按 ⌘/Ctrl、仅多行按修饰键。B 多行裸 Enter 不提交，Ctrl+Enter 一条请求、一条回答；T 覆盖 Shift、IME 229 和组合输入 | W 修饰键提示；未在冷启动后逐键重复 |
| 运行中输入：P 引导与追加；C `S.general.followUpQueueMode`（相邻） | 通用 B / W | 默认 Steer，Alt 反转，可交换。S 实际验证一次引导、独立侧聊和 FIFO Follow-up。不是一次送达全部消息；最多一条待引导、八条追加 | W `followUp` 验文件 |
| 拼写、默认展开、上下文上限（相邻） | 通用 B / B、W | 默认开、关、开。B 核对输入框 `spellcheck`、过程 `open`、8,192 tokens 显示和重置。展开的是工具与用量，不是私有思考正文；上限不是已用比例 | W 拼写关闭、上限隐藏；展开验文件 |
| 完成：P 完成提示；C `notifications.turnMode` | 通知 B / B、W | 默认从不；另有未聚焦、始终。B 收到 `Task finished`；模拟过期快照收到回复但无提醒。失败归入完成，手动停止不提醒 | W `always` 验文件 |
| 需要输入：P 需要输入；C `notifications.permissions/questions`（部分） | 通知 B / B、W | 审批单独三态，默认从不。T 核对前后台、审批结束即失效、重复领取失败。没有独立的模型提问协议 | W `background` 验文件 |
| 系统通知：P 浏览器；C `notifications.systemSettings` | 通知 B / T | 默认关闭。已有权限才尝试领取，同服务只领取一次；首次载入不补历史，完成事件一分钟失效。没有关闭页面后的推送 | W 关闭值。未请求真实系统授权或验证横幅 |

### 模型、技能、插件、MCP 和权限

| 选项与对照 | 入口 / 保存 | 实际效果与边界 | 冷启动证据 |
| --- | --- | --- | --- |
| 模型：P 目录与筛选；C `S.agent.modelPicker` | 模型 B / W、N | 搜索、筛选结果启停、星标默认或跟随 Pi。B/W 演示模型切换，S 不可用时阻止旧草稿发送，不静默换供应商 | N 只剩启用模型，默认值正确 |
| 思考档位：P 模型规格；C `S.agent.modelFeatures.reasoningEfforts` | 模型 B / N | 只列 SDK 支持档位，按供应商和模型隔离。S 校验请求与历史记录；不保证每个模型都有七档 | N `off` 并完成一次请求 |
| 自定义端点（补充，C 未确认为通用密钥编辑器） | 模型供应商 B / S、N | 支持 OpenAI Completions、Responses、Anthropic Messages。模型 ID、推理能力、上下文和输出上限。远程 HTTPS 需 `PW_MODEL_` 专用变量名。B 测试 `OK`。S 三种协议均验证探测、流式会话和禁止重定向 | N 仅 Completions 做包内冷启动；三种上游均为回环模拟，不代表公网服务互通 |
| 技能来源、搜索、预览：P 技能；C `S.nav.skills-settings`、`skills.page/card` | Skills B / 查询无需保存 | B 按用户、项目、自建、插件筛选，查看正文。用户目录只读；项目需 `--resources`。同名冲突不按扫描顺序执行 | N 插件技能可调用；磁盘预览 — |
| 隐藏与禁用：P 提示目录；C `skills.card.enableSkill/disableSkill`（相邻） | Skills B / B、S | 自动目录仅在 `--resources` 且允许 `wb_read` 的编码轮次出现。S 隐藏后仍可显式调用，禁用则拒绝。B 筛选命中三项，仅两项可批量隐藏 | B 重启服务后两项仍隐藏，手动项、筛选外条目和四项启用状态不变；批量列出后隐藏列表为空 |
| 新建、编辑、移除和调用技能（相邻） | Skills B / B、S | 自建文本或插件资源不写 Pi 目录。B 重名保留正文，改名保存后插入 `/skill:name`；S 请求包含展开后的正文 | N 核对插件技能实际进入模型请求 |
| 插件：P 安装与管理；C `S.nav.plugins-settings`、`plugins.management`（部分） | 插件 B / B、S、N | 可搜索、预览、安装、替换清单、启停、移除。仅文本技能和 MCP 声明；编辑器导入后默认关。B 伪造索引被拒，启用后包内技能不能编辑自建项；S 关闭后撤出资源 | N 同一包的技能与项目 MCP 都实际可用 |
| 命令与目录：P MCP；C `S.mcp.detail` | MCP 服务 B / S | stdio 绝对路径，逐行参数，项目内真实子目录；固定 PATH 与显式变量。S 验证真实进程 cwd、映射、工具枚举和退出，越界链接、缺变量拒绝 | — |
| HTTP 与认证头：P MCP；C `S.mcp.detail.http` | MCP 服务 B / S、N | Streamable HTTP；远程 HTTPS 或本机 IPv4 高端口。普通头和 `$PW_MCP_…` 引用，Bearer 只填变量名。B 枚举 `echo`；S 校验实际收到的头、Bearer 和工具调用 | N 冷启动后只在确认时握手并枚举一次 |
| 范围、启停、删除：P 全局/项目；C `S.mcp.server.enable/fromPlugins` | MCP 服务 B / S、N | 全局或指定项目；包级与单项同时启用才生效。S 错项目拒绝，保存不发请求；Pi 自有 `mcp.json` 只列名称 | N 保存、重启均零连接；测试时项目匹配 |
| OAuth：P 登录、取消、退出；C `S.mcp.server.clientRegistration/login` | MCP 服务 B / S | auto、DCR、CIMD；CIMD 需自有 HTTPS 元数据目录。B 双任务恢复及准确取消；S 模拟 DCR、PKCE、授权码回调、凭据交换、注销及竞态。只存访问令牌，不自动刷新 | S 新驱动读取同一隔离目录并完成认证探测；非真实账号或独立 OS 登录实测 |
| 工具权限：P 内置工具；C `S.agent.configuration.approval`（部分） | 工具与指令 B / S、N | 启动授权、当前轮选择、单项开关取交集。S 检查模型实际工具列表、拒绝及逐次批准。开关不能开启项目权限，不提供免审或系统级沙盒 | N 请求含 `wb_read`、`wb_mcp`，无已禁用的 `wb_bash` |
| 全局自定义指令（补充） | 工具与指令 B / S、N | 新轮次生效，不写 `AGENTS.md`，普通状态快照与供应商测试不含指令 | N 模型实际收到指令 |
| 本地同步与项目边界（工作台专有） | 同步与权限 B / 启动参数 | 列出项目、外部活跃及文件、编码、终端、资源权限。自动发现仅跟随磁盘，不接管外部任务 | W 只读检查，不展开私人会话 |

## 运行结果、失败场景和判据

| 用例 | 通过条件及证据 |
| --- | --- |
| 旧版迁移、损坏或锁冲突 | `settings-fixture.ts` 读取旧技能，保存后新文件 0600，旧文件逐字节不变；`controls.test.ts` 验证损坏、链接及锁冲突不覆盖。旧版本继续使用旧文件。 |
| 并发、断线、回执丢失 | `settings.test.ts` 同版本并发写恰有一次成功、一次 409。B 冲突保留草案；接受后丢响应时未重发，重载可核对落盘值。 |
| 供应商正常回复 | `gateway-stream-fixture.ts` 三种协议使用同名模型，保存零请求。各一次探测、一次普通会话，检查路径、认证头和指令隔离。每次会话把两段增量还原为一条完整回答，状态为 `done`，没有重复投递。 |
| 供应商重定向及撤权 | `gateway-fixture.ts` 三协议分别跑测试与正式请求，六次首跳、跨端口接收为零。设置损坏冷热启动均不可发。分别在 Steer 入队前、入队后撤权，后者即使被 SDK 取走也没有第二个 HTTP 请求。 |
| OAuth 并发与撤权 | `settings-fixture.ts` 错 ID 取消失败；禁用再还原、跨驱动注销后迟到回调不兑换；相同令牌重新登录后旧审批不能执行；握手期间注销只收到 `initialize`。B 页面刷新恢复第二项，取消后第一项仍可继续。 |
| 工具与环境隔离 | `coding-fixture.ts` 订单红测→实际修改两文件→绿测→独立终端复测。模型 Bash、手动终端和五次 Git 调用均未继承专用变量。`mcp-peer.mjs` 只收到声明的映射。不是对任意获批程序的安全隔离保证。 |
| 通知 | `settings.test.ts` 校验一分钟边界、过期领取失败、同事件只领取一次、审批结束删除；不含消息、命令和审批票据。B 对单次回环请求模拟过期响应，无迟到提醒。 |
| 桌面与移动布局 | B 1380×860 和 390×844。后者为阿拉伯语 RTL、最大字号、宽度 2000。十页根节点、设置正文、面板和输入栏 `scrollWidth - clientWidth` 均为 0；分类栏允许独立横滑。不是全尺寸或像素级一致性保证。 |

<a id="language-051"></a>

## 0.5.1 中英文切换专项验收

点击左下角的当前语言，或进入「设置 → 通用 → 界面语言」。选择 **English → 保存设置**，再用 **Language → 简体中文 → Save settings** 切回。选择后仍是草案，保存成功才生效。以下 B 使用隔离项目、离线演示或回环夹具；W 使用离屏 WKWebView，不操作个人账号。

| 路径 | 操作与实际结果 |
| --- | --- |
| 打开、保存、刷新 | B 英文保存显示 `Settings saved`，切回简中显示「设置已保存」。刷新后保留语言和同一标签页的主区、侧聊草稿；服务换端口后保留语言，不带入原实例草稿。 |
| 系统语言 | B 在单独测试页面模拟语言列表和 `languagechange`，核对简中、繁中、韩语、俄语、阿拉伯语 RTL 和英语回退，保存值仍为 `system`。显式英语不随事件改变。未修改操作系统设置。 |
| 十类设置与窄屏 | B 1380×860 英文；390×844 简中、英文、阿拉伯语各十页无页面级横向溢出。英文检查可见正文、辅助标签、标题和占位符，排除语言自称。窄屏中英审批、引导、排队、停止均在视口内。 |
| 双窗口与冲突 | B 第一个窗口保留插件草案和 `multiline`，第二个窗口切换语言。原窗口的 `Invalid JSON.` 变为「JSON 格式无效。」且输入节点和正文不变。原窗口保存被拒，磁盘仍为 `modifier`。再切回英语，原冲突也变为英文，主动重载恢复磁盘版本。 |
| 审批、侧聊和队列 | B 模拟审批时加入一条引导、一条排队并打开侧聊。中英往返后审批 ID、参数和轮次不变。停止后正文只出现一次，中文同形前缀不丢失。W 验证四个控件未重挂载、草稿不变、斜杠指令提示随语言切换，拒绝演示操作后显示 `Demo denied`。 |
| 终端、文件与 Git | B/S 在临时项目人工批准 `printf '退出码 7'; exit 7`。命令按预期失败，英文只把系统状态改为 `Exit code 7`，实际输出仍是「退出码 7」。B 中文文件内容及 Git 补丁不变。 |
| 过程用量与提醒 | B 同一示例从「3 条消息 · 3 次工具调用 · 用时 18 秒」切到 `3 messages · 3 tool calls · took 18s`，费用仍为 `$0.0321`，含最终回答 `$0.0425`。一次回环请求只出现一问一答和一个完成事件，同一页内提醒随语言往返。 |
| 公开错误 | T 遍历 137 项兼容文案。HTTP 409 区分服务重启和版本冲突；500 不回传底层错误。未标记消息、命令输出、用户标题与工具名不按字面值翻译。 |
| MCP 登录中 | B 在本项目启动模拟登录，不打开授权站点。语言入口仍显示通用页，提示并暂停编辑；常规设置恢复同一请求，取消后无待登录项，配置版本不变。 |
| Mac 冷启动 | W 用相同隔离 HOME 独立启动四次：保存英语 → 只读核对 → 改回简中 → 只读核对。核对页面语言、输入标签、语言桥、文件及编辑菜单树和 ⌘O 键值。两次只读复查均未改变配置内容或文件代次。 |

自动化入口：`corepack pnpm exec vitest run tests/language.test.tsx tests/controls.test.ts`。完整构建及桌面复验见下。离线示例正文和用户数据不跟随界面翻译；高级文案与应用菜单采用简中或英语，并非完整六语。未人工点击 macOS 系统菜单、目录选择框或核验系统通知横幅。

## 复验

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm accept
# Apple Silicon、macOS 14.5+，包含上述检查、打包、签名验证、ZIP 解压及八项桌面检查
corepack pnpm accept:mac
```

0.5.1 本机记录：8 个 Vitest 文件共 56 项通过，另有 8 项桌面回执，具体断言见[架构与验收](architecture.md)。

0.5.0 本机记录：交付包在 48 项测试通过后构建；补入三协议成功路径后，7 个 Vitest 文件共 49 项通过。补测未改应用代码。两次 WebKit 启动核对完整 `ui`，第二次文件字节不变；包内资源验证另用两个进程。安装包测试入口为 `tests/desktop.mjs`。CI 不运行 macOS 专项或人工浏览器步骤。

复现 Chromium 操作时，先构建，再用以下隔离夹具，不要指定个人 Pi 目录。访问它打印的回环地址。所有演示登录仅用于回环模拟，不用真实账号。按 Ctrl+C 退出。

```sh
corepack pnpm build
home=$(mktemp -d "${TMPDIR:-/tmp}/workbench-pi-XXXXXXXX")
env -i HOME="$home" USERPROFILE="$home" PATH="$PATH" PI_CODING_AGENT_DIR="$home/agent" \
  PI_SKIP_VERSION_CHECK=1 node --import tsx tests/settings-fixture.ts --interactive
```

1. 打开设置，跨页修改主题、输入和通知，保存后检查输入框的实际样式与按键。重载页面核对选择。演示模式只存内存，不能替代冷启动检查。
2. 在同一夹具的两个测试窗口编辑同一版本。先保存一边，再保存另一边。检查冲突、草案和重载，不能只看提示文字。
3. 将 `login` 的**本机模拟**地址再配置为另一个 DCR 服务；在两个窗口分别发起登录，不打开外站。刷新第二个窗口，确认恢复正确的服务，取消后另一个仍可继续。不要记录完整授权链接。
4. 连接测试只选择夹具中的 `lab` 和 `web`。核对固定模型回复以及工具 `echo`。再测试多行按键和过程展开。重复步骤前先检查任务、审批和草稿，避免重复执行。

### 补测：终端样式和批量技能可见性

这项检查使用另一个全新临时目录。只查看空终端，不执行命令。首次准备四个测试技能：

```sh
home=$(mktemp -d "${TMPDIR:-/tmp}/workbench-pi-XXXXXXXX") || exit 1
mkdir "$home/project"
for name in ui-match-a ui-match-b ui-match-manual ui-excluded; do
  manual=false
  if [ "$name" = ui-match-manual ]; then manual=true; fi
  mkdir -p "$home/agent/skills/$name"
  printf '%s\n' '---' "name: $name" 'description: temporary UI fixture' \
    "disable-model-invocation: $manual" '---' 'demo body' > "$home/agent/skills/$name/SKILL.md"
done
```

在同一个 shell 内执行以下命令。两次启动复用这个临时目录，不再运行上面的准备步骤：

```sh
env -i HOME="$home" USERPROFILE="$home" PATH="$PATH" PI_CODING_AGENT_DIR="$home/agent" \
  PI_SKIP_VERSION_CHECK=1 node --import tsx apps/server/main.ts \
  --workspace "$home/project" --resources --terminal --port 0
```

1. 打开输出的地址。没有模型是预期结果。技能页搜索 `ui-match`，应显示三项。选择「隐藏匹配项 (2)」。
2. 在外观页选择跟随系统、日间暖沙、夜间松夜，等宽字体 `Monaco`、字号 23、字重 600。保存后打开右侧终端，核对 `.terminal-input input` 和 `.terminal-log` 的计算样式。
3. 按 Ctrl+C 结束该测试服务，重启并打开新地址。核对终端和四项技能状态，再搜索 `ui-match`，选择「列出匹配项 (2)」并保存。确认隐藏列表已清空，外观没有改变。最后按 Ctrl+C 退出。

## 0.5.3 连接设置边界

工作台运行时会读取启动环境和 Pi 全局 `httpProxy`，不提供代理设置编辑器，不改写 Pi 偏好。Codex 配置代理时使用 SSE。独立网关仍有单独的端点及凭据校验。代理优先级、回环直连、取消、并发与模拟凭据刷新的验证方式见[模型请求验收](architecture.md#053-模型请求验收)。这不计作两个产品的同名设置交集。

## 不计入等价交付的项目

- Pi Web 的逐条/全部批送、选文浮窗、文件区位置、提示策略、HTTP 代理、Windows PowerShell、子代理档案与并发，以及 MCP 代码模式，没有同义的本机 Codex 设置证据。看到子代理活动不等于能管理或接管它。
- Codex 的 Git/归档/自动化、系统启动、语音、声音、自定义审批沙盒、网络规则和记忆等，不能仅因有相邻功能就判为交集。工作台不会通过设置绕过审批。
- 不支持任意插件脚本、在线市场及依赖更新、原生 Pi 包管理、外部供应商账号登录管理、模型自动发现导入或价格和采样配置。插件、技能和 MCP 的安全子集见上表。未验证真实付费模型、第三方 HTTPS/OAuth、CIMD 站点、系统通知实际展示、完整六语翻译或 Apple 公证。
