import { setTimeout as pause } from 'node:timers/promises'
import type { Message } from '../../packages/protocol'
import { UserError, type Driver } from './workbench'

const files: Record<string, Record<string,string>> = {
  atlas: { 'src/CommandMenu.tsx': `function onKeyDown(event: KeyboardEvent) {
  if (event.isComposing || !items.length) return
  if (event.key === 'ArrowDown') move(1)
  if (event.key === 'ArrowUp') move(-1)
  if (event.key === 'Enter') select(active)
  if (event.key === 'Escape') close()
}`, 'README.md': '# Atlas\n\nKeyboard-first tools.' },
  notes: { 'README.md': '# Notebook\n\nPlain text notes.' },
}

const samples = [
  ['atlas', '优化命令菜单的键盘导航', '为命令菜单加上方向键选择和回车确认。', '在 `CommandMenu.tsx` 中加入了方向键导航。\n\n- 上下键循环切换可见选项\n- 回车确认，Esc 返回编辑器\n- 输入法组词期间保留原生按键行为\n\n键盘交互测试已通过。'],
  ['atlas', '梳理工作区的目录结构', '这个项目从哪里开始读？', '从 `src/main.tsx` 进入工作区。`components` 放视图，`commands` 管理快捷指令。'],
  ['atlas', '检查深色主题对比度', '哪些颜色需要调整？', '建议先检查辅助文本与分割线。正文保持高对比度，禁用状态不要只依赖颜色。'],
  ['notes', '为笔记添加 Markdown 导出', '列一个导出笔记的实现方案。', '保留标题、正文和本地链接。先导出到临时目录，校验后再替换目标文件。'],
  ['notes', '整理发布说明', '总结本次更新', '本次更新增加了离线草稿、全文搜索和导出功能。'],
]

/** 固定的合成数据只用于 UI 验收，永不接触真实账户、文件、命令和模型。 */
export function demoDriver(): Driver {
  return {
    demo: true, coding: true,
    async files(id) { return Object.keys(files[id]) },
    async preview(id,path) {
      if (!Object.hasOwn(files[id],path)) throw new UserError('没有该文件',404)
      return files[id][path]
    },
    projects: [{ id: 'atlas', name: 'atlas', branch: 'main' }, { id: 'notes', name: 'notebook', branch: 'feat/export' }],
    models: ['GPT-5.4', 'GPT-5.3-Codex'].map(name => ({ id: name, name, provider: 'Demo' })),
    history: samples.map(([project,title], n) => ({ project, id: String(n), title, phase: 'done', updated: Date.now() - [5,38,134,420,1500][n]*60000 })),
    load(id) {
      const [, , question, answer] = samples[Number(id)]
      const steps: Message[] = id === '0' ? ['Read · CommandMenu.tsx', 'Edit · CommandMenu.tsx', 'Run · pnpm test'].map(text => ({ role: 'tool', text })) : []
      return [{ role: 'user', text: question }, ...steps, { role: 'assistant', text: answer }]
    },
    async run({ signal, append, input, approve }) {
      if (input.access==='coding') {
        const ok = await approve?.('演示 · read',JSON.stringify({path:'README.md'},null,2),signal)
        append('tool',ok ? '演示已允许 · README.md' : '演示已拒绝 · README.md')
      }
      const reply = '这是**离线演示**，没有调用模型或更改文件。\n\n你可以切换会话、查看右侧示例变更，或用 `pnpm start` 启动真实 Pi 服务。'
      for (const chunk of reply.match(/.{1,3}|\n/g) ?? []) {
        await pause(80, undefined, { signal })
        append('assistant', chunk)
      }
    },
    async review(project) {
      return project === 'atlas' ? {
        branch: 'main', status: ' M src/CommandMenu.tsx',
        diff: `diff --git a/src/CommandMenu.tsx b/src/CommandMenu.tsx
--- a/src/CommandMenu.tsx
+++ b/src/CommandMenu.tsx
@@ -12,4 +12,8 @@
 function onKeyDown(event: KeyboardEvent) {
-  if (event.key === 'Enter') select(0)
+  if (event.isComposing || !items.length) return
+  if (event.key === 'ArrowDown') move(1)
+  if (event.key === 'ArrowUp') move(-1)
+  if (event.key === 'Enter') select(active)
+  if (event.key === 'Escape') close()
 }
 `,
      } : { branch: 'feat/export', status: '', diff: '' }
    },
  }
}
