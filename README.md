# Pi Workbench

[简体中文](README.zh-CN.md) · MIT · Web and macOS (Apple Silicon)

A local workspace for the [Pi coding agent](https://pi.dev/). Follow work across projects, approve individual tool calls, run a test command, and review Git changes. The interface is in Simplified Chinese.

## Try it offline

Use Node.js 24 LTS with Corepack. The project pins pnpm 10.30.3.

```sh
git clone https://github.com/qijinkui/pi-workbench.git
cd pi-workbench
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm demo
```

Open **http://127.0.0.1:31415**. Demo projects, approvals, files, replies and diffs are synthetic. There is no access to a Pi account or real workspace. Stop with Ctrl+C.

## Build the Mac app

On Apple Silicon with macOS 14.5+ and Xcode Command Line Tools, run `corepack pnpm mac` after installing dependencies. The output directory under `dist/` contains a standalone `.app`, ZIP and SHA-256 checksum. The build verifies a pinned official Node archive. Set `PW_NODE_ARCHIVE` to use a local copy of that archive. The application is ad-hoc signed, **not Developer ID signed or notarized**. Build from trusted source; do not disable system security protections.

Open the app to start in demo mode. Press ⌘O to select trusted folders. Choose permissions on each switch. Switching stops the previous server and discards temporary drafts; it does not roll back changes. The app includes Node and production dependencies. Configure a Pi provider beforehand for model access.

## Run with Pi in a browser

After configuring Pi and stopping the demo, run:

```sh
corepack pnpm start --workspace /absolute/path/to/a/trusted/project --history --tools --terminal
```

- Repeat `--workspace` to add projects. The default is the current directory. `--port 0` selects a free port.
- `--history` shows the active context of existing Pi sessions. Continuing one forks a new file. New Pi chats persist through the SDK even without this flag.
- `--tools` makes guarded coding available. Select it in the composer. Every read, write, edit and shell call requires separate approval. An approval expires after two minutes. Chat mode registers no tools.
- `--resources` opts into Pi user and project skills and context instructions, potentially including ancestor directories. Extensions are not auto-discovered.
- `--worktrees` includes all existing live checkouts of the supplied repositories, potentially outside the selected folders. No worktrees are created or deleted.
- `--terminal` enables manually entered, individually approved, non-interactive Bash commands. Each starts in the project directory. The limit is 120 seconds and 64 KiB of displayed output. Commands do not go to the model.

**Trusted single-user machines only.** The web server binds to IPv4 loopback and does not authenticate other local processes. Do not expose or proxy it. The Mac app additionally uses an ephemeral access credential. Approvals are **not a sandbox**. Approved commands and tools run with your privileges, including outside the workspace. Models may receive prompts, referenced text, history, enabled resources and tool results.

## Workflow

- Navigate by project or search by title. Drafts, pins and aliases belong to the current tab and service instance. Changes to these labels never rename a Pi file.
- Queue one chat-only follow-up. It runs only on successful completion, not on interruption, truncation or failure. On lost responses the client can query the original receipt instead of replaying a request.
- Inspect tracked UTF-8 files up to 256 KiB. Hidden paths, symlinks and common key filenames are excluded. This is not a secret scanner. Git review shows tracked changes against HEAD and untracked names, without staging or restoring files.
- Run `corepack pnpm test` for isolated Git and SDK tests with a scripted local provider. Run `node tests/desktop.mjs '/path/to/Pi Workbench.app'` for the Mac bundle verification. Rebuild and restart after UI changes.

Arbitrary extension execution, subagent management, interactive PTYs, English UI and automatic updates are not included. See [architecture and acceptance tests](docs/architecture.md) (Chinese).

Independent implementation inspired by [Pi Web](https://github.com/agegr/pi-web) and the [Codex desktop app](https://openai.com/index/introducing-the-codex-app/). Not an OpenAI product.
