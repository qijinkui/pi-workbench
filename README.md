# Pi Workbench

[简体中文](README.zh-CN.md) · MIT · Web and macOS (Apple Silicon)

A local workspace for the [Pi coding agent](https://pi.dev/). Follow work across projects, approve individual tool calls, run a test command, and review Git changes. The default is Simplified Chinese. To switch to English, click **简体中文** at the bottom of the sidebar, select **English** under **界面语言** and click **保存设置**.

## Connect to local Pi

Use Node.js 24 LTS with Corepack. The project pins pnpm 10.30.3.

```sh
git clone https://github.com/qijinkui/pi-workbench.git
cd pi-workbench
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm start
```

Open **http://127.0.0.1:31415** on a trusted single-user machine. With no arguments, the app discovers local Pi sessions across projects and lists models available through Pi. It does not send a prompt or grant workspace access on startup. Stop with Ctrl+C. For synthetic data without a Pi account, use `corepack pnpm demo` instead.

The app follows saved messages and reads activity IDs from the optional local Pi Web status endpoint. It cannot observe unsaved tokens or approve or stop another process's work. Continuing an external thread creates a separate session. Use the refresh button to rescan sessions and models. If the model or thinking level becomes unavailable, choose a replacement before sending. If the source changes while you write, review the new context and confirm it. If it disappears, open the draft to copy its full text.

## From finding a chat to checking the result (0.6.0)

1. Press **⌘/Ctrl+K**, choose a project and select **Messages**. Use ↑↓ and Enter to open the latest match per chat. **Show more** scans the next 36 chats. **Retry search** resumes at the failed batch. Search covers visible questions and replies only. Large or unreadable sessions may be skipped.
2. Copy a code block, quote a reply, or put a question back in the composer. These actions never send a message or replace an existing draft. Returning to a long chat restores its reading position. Search again if the source changed.
3. Open **Changes** before starting work. Compare with the first snapshot or choose **Reset snapshot**. **Changed patches only** includes outside edits. It does not attribute changes to the agent.
4. Check actual tool outcomes and Bash exit codes separately from the answer. A failed test remains visible after a passing rerun. Node test counts summarize recognizable output only. **Recorded** means a saved result, not a fresh run. Older sessions may have no receipt.
5. If saving fails, copy drafts or retry saving before reloading. While offline, you can recover main drafts, side drafts and unconfirmed recalls on the existing page. After a service restart, copy what you need before confirming the reload. Drafts and permissions do not transfer.

## If a model request fails (0.5.3)

**A connection timeout does not mean your login expired.** Check the network, proxy and `NO_PROXY` exclusions first. Coding permission does not affect the connection. If the response stopped partway through, check what arrived before sending anything again.

- For ordinary Pi model requests, Workbench checks `http_proxy` / `https_proxy`, then their uppercase equivalents, then Pi's global `httpProxy` setting. Use a trusted HTTP(S) proxy. Local loopback requests stay local. Workbench does not read a project's proxy settings or discover system proxies.
- Finder may not inherit temporary shell variables. Start the Web service in the configured shell or use Pi's global setting. Restart after changing the launch environment. With a proxy configured, Codex uses HTTP streaming (SSE) without a WebSocket attempt. Codex SSE does not follow redirects.
- Authentication, access denial, request limits and context overflow have separate messages. A 429 alone does not prove that you ran out of credit. Reopening saved failures does not resend them. Unsent text stays in the current instance; copy it before closing.

## While a task runs (0.5.2)

Start a task in Workbench and type in the main composer. You don't need coding access to use these controls.

| Goal | Action | What happens |
| --- | --- | --- |
| Ask a separate question | **Speech bubble +** | Sends the text to a new chat in the right pane, with a frozen copy of recent visible conversation text. The parent keeps running. |
| Change the next step | **Steer** · Enter | One plain-text message waits for the current response and tools. It keeps the model, reasoning level and approvals. |
| Ask for another turn | **Follow-up** · Option/Alt+Enter | Up to eight messages run in order as chat-only turns. Stopping, truncation or failure halts the queue. |
| Edit pending messages | **Recall** or **Recall to input** | Prepend one item or the entire queue to your draft without sending. If the combined text exceeds 60,000 UTF-16 units, recall one item or shorten the draft. |

The bubble includes up to 100 complete messages and 60,000 UTF-16 code units, not tool events, pending requests or partial answers. Text you inserted into messages may include file contents. Expand the context in a new side chat to inspect it. Its saved history retains that context. To send only your new text, use **+ → Send without context**. Contextual side chats cannot run tools or create another contextual side chat. Review the destination before sharing with a different model.

You can swap the shortcuts in **Settings → General**. If your send key requires ⌘/Ctrl, keep that modifier. Check the queue before retrying. If a receipt is missing, keep the recovery copy and check again. A changed turn requires a draft review. **Stop** cancels only the selected run and does not undo completed work.

**Pi active** means another process owns the task. Use the original Pi Web window for steering, follow-ups, approvals or stopping. Workbench can start a side chat from verified saved messages or continue in a copy. Neither action controls the external task.

## Settings

Open **Settings → General → Language** (⌘/Ctrl+,) or click the current language in the sidebar. Choose a language or **System**, then **Save settings**. If MCP sign-in is pending, finish or cancel it in Settings first.

No restart is needed. The interface, pending approvals, usage, Workbench errors and Mac menus update without translating your conversations, commands or files. Navigation and core settings support six languages. Detailed messages and Mac menus use Simplified Chinese for Chinese locales and English otherwise. The browser and macOS control their own dialogs.

Edits across sections share one draft. After a conflict or a lost response, verify what was saved before reloading. See the [settings comparison and acceptance matrix](docs/settings-acceptance.md) (Chinese).

- **General and Appearance:** choose language, send keys, running-task shortcuts, spell checking, activity expansion and the context limit display. Choose system, light or dark mode, 11 palettes, a separate dark palette, fonts, weights, sizes, width and reduced motion.
- **Notifications:** choose when to alert for completion or approval. System notifications need permission. A submitted notification may still be suppressed by the OS. No push after closing the app.
- **Models and Providers:** set a default and reasoning levels. Pi manages its own credentials. Add a separate OpenAI Completions, Responses or Anthropic Messages endpoint using a variable name such as `PW_MODEL_KEY`. Confirming a test sends a fixed short prompt and may incur charges.
- **Skills and Plugins:** filter by source, preview and hide skills from the automatic catalog without disabling manual use. Create a text skill, apply to draft, save, then insert `/skill:name`. Install or update a local JSON manifest with skills and MCP servers. Review and enable it explicitly. No installation scripts run.
- **Tools and instructions:** restrict individual coding tools. Instructions apply to new turns across projects. They go to the model, not to `AGENTS.md`.
- **MCP servers:** configure stdio with an absolute executable and project-relative working directory, or Streamable HTTP over HTTPS or IPv4 loopback. Use `PW_MCP_TOKEN` for a Bearer variable name and `$PW_MCP_TOKEN` in a header or environment mapping. OAuth supports auto, DCR and CIMD registration. Saving never starts a server. **Testing can run code.** Tests and login require a trusted project, `--tools`, and enabled MCP. Model tool discovery and each call require separate approval. Pi MCP entries are name-only. Stateless MCP is rejected to prevent automatic replay.

Settings live in `workbench-v2.json` under the Pi agent directory. If absent, the app reads `workbench.json` until the first explicit save. It never updates the old file. Demo settings are in memory only. OAuth access tokens use separate local files (0600), not the system keychain. Never paste secrets into text fields.

## Build the Mac app

On Apple Silicon with macOS 14.5+ and Xcode Command Line Tools, run `corepack pnpm mac` after installing dependencies. The output directory under `dist/` contains a standalone `.app`, ZIP and SHA-256 checksum. The build verifies a pinned official Node archive. Set `PW_NODE_ARCHIVE` to use a local copy of that archive. The application is ad-hoc signed, **not Developer ID signed or notarized**. Build from trusted source; do not disable system security protections.

Open the app to connect to Pi in chat-only mode. Press ⌘O to choose trusted folders in a separate window. Select permissions, then choose per-tool approval in the composer. The original window keeps its tasks and drafts. Instances do not share a write lock: avoid editing the same project concurrently. Switching the current window to **File → All Pi Chats** or the demo stops that window’s server and discards temporary drafts without rolling back changes. The app includes Node and production dependencies. Configure a Pi provider beforehand for model access.

## Run with Pi in a browser

Select **Open project** and review the generated command. Run it from the Workbench repository root. Alternatively, start a scoped server on a free port:

```sh
corepack pnpm start --workspace /absolute/path/to/a/trusted/project --history --tools --terminal --port 0
```

- Repeat `--workspace` to restrict discovery to selected projects. Project capabilities without a workspace use the current directory. `--port 0` selects a free port.
- `--pi-web-port N` selects a loopback Pi Web status endpoint (default 30141 in discovery mode, 0 in scoped mode). Use 0 to disable it. No cookies or credentials are forwarded.
- `--history` shows the active context of existing Pi sessions. Continuing one forks a new file. New Pi chats persist through the SDK even without this flag.
- `--tools` makes guarded coding available. Select it in the composer. Every read, write, edit and shell call requires separate approval. An approval expires after two minutes. Chat mode registers no tools.
- `--resources` opts into Pi user and project skills and context instructions, potentially including ancestor directories. Extensions are not auto-discovered.
- `--worktrees` includes all existing live checkouts of the supplied repositories, potentially outside the selected folders. No worktrees are created or deleted.
- `--untracked` requires an explicit `--workspace`. It allows individual previews of eligible untracked files in Changes, not in the file picker or prompt.
- `--terminal` enables manually entered, individually approved, non-interactive Bash commands. Each starts in the project directory. The limit is 120 seconds and 64 KiB of displayed output. Commands do not go to the model.

**Trusted single-user machines only.** The web server binds to IPv4 loopback and does not authenticate other local processes. Do not expose or proxy it. The Mac app additionally uses an ephemeral access credential. Approvals are **not a sandbox**. Approved commands and tools run with your privileges, including outside the workspace. Models may receive prompts, referenced text, history, enabled resources and tool results.

## Workflow

- In the model picker, search by name, ID or provider. Combine words and use ↑↓ and Enter to choose a model. Drafts, pins and aliases belong to the current tab and service instance. Changes to these labels never rename a Pi file.
- Closing a side tab doesn't cancel the task. Recover its draft in the draft list. Open the right workspace with ⌘/Ctrl+J for activity, usage, changes, files, terminal and a script-disabled HTTPS preview. Sites may refuse embedding.
- Expand process statistics for recorded token and cache usage. The collapsed price excludes the separate final answer. Expanded estimates include the answer and attributable tool and compaction usage, not a complete provider invoice.
- Inspect tracked UTF-8 files up to 256 KiB. Hidden paths, symlinks and common key filenames are excluded. This is not a secret scanner. Git review shows tracked changes against HEAD and, by default, only the names of untracked files, without staging or restoring files.
- Run `corepack pnpm accept` for type checking, a Web build, isolated Git and SDK tests with a scripted local provider, and a production dependency audit. The HTTPS proxy test needs `openssl` on PATH to generate a one-time test certificate. `corepack pnpm accept:mac` also builds and verifies a relocated Mac bundle, including a WebKit model switch, fork, language changes during approval, and four launches to verify saved English and Chinese settings. Rebuild and restart after UI changes.

Arbitrary extension execution, subagent management, interactive PTYs and automatic updates are not included. See [architecture and acceptance tests](docs/architecture.md) (Chinese).

Independent implementation inspired by [Pi Web](https://github.com/agegr/pi-web) and the [Codex desktop app](https://openai.com/index/introducing-the-codex-app/). Not an OpenAI product.
