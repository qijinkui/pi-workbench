# Pi Workbench

[简体中文](README.zh-CN.md) · MIT · Web preview

A local workspace for the [Pi coding agent](https://pi.dev/). Switch between project threads, follow a running task, and inspect Git changes without leaving the conversation. The first preview has a Simplified Chinese interface.

## Try the offline demo

Install Node.js 24 LTS and pnpm 10.30.3. If Corepack is installed, use `corepack pnpm` in place of `pnpm`.

```sh
git clone https://github.com/qijinkui/pi-workbench.git
cd pi-workbench
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

Open **http://127.0.0.1:31415**. Demo replies, projects, models, and diffs are synthetic. No Pi credentials, model requests, or project files are used. Stop with Ctrl+C.

## Connect Pi

Configure a model with Pi first. Then, from the Workbench checkout, run:

```sh
pnpm start --workspace /absolute/path/to/a/trusted/project --history
```

- Repeat `--workspace` for more projects. The default is the current directory. Use `--port 0` to pick a free port.
- `--history` lists Pi sessions from those directories at startup. Preview reads the active context. Continuing a previous session forks a new Pi file. New Pi turns persist through the SDK, even without `--history`.
- Chat mode registers no tools. Only start with **`--tools`** if you accept unsandboxed host access. Selecting full access in the composer then allows file reads, writes and shell commands without per-call approval. The workspace is **not** a sandbox.
- Use only on a trusted, single-user machine. The loopback server does not authenticate other local processes. Do not expose or proxy it. Models can receive prompts, attached text, past context and tool results. Review your Pi provider configuration before use.
- Git review shows tracked changes relative to HEAD under the selected directory, plus untracked names. It does not stage, restore or commit files.

## Development

`pnpm check` checks TypeScript. `pnpm test` runs Vitest, including a temporary Git fixture and the real Pi SDK against a local mock endpoint. Rebuild and restart after front-end edits. Never commit real transcripts, credentials, or personal screenshots.

This is an independent implementation inspired by [Pi Web](https://github.com/agegr/pi-web) and the [Codex desktop app](https://openai.com/index/introducing-the-codex-app/). It is not an OpenAI product. Native installers, plugin management, worktree operations, and terminal integration are not part of this preview.
