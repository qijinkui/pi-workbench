import * as Menu from '@radix-ui/react-dropdown-menu'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, X } from 'lucide-react'
import type { ReactNode } from 'react'
import {useText} from './locale'

/** 原生按钮作为触发器，由 Radix 处理焦点回归、方向键和越界翻转。 */
export function Popup({ label, trigger, children, className = 'icon', align = 'start', side = 'bottom' }: {
  label: string; trigger: ReactNode; children: ReactNode; className?: string; align?: 'start'|'end'; side?: 'top'|'bottom'
}) {
  return <Menu.Root><Menu.Trigger asChild><button className={className} aria-label={label} title={label}>{trigger}</button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="menu" sideOffset={6} align={align} side={side} collisionPadding={10}>{children}</Menu.Content></Menu.Portal>
  </Menu.Root>
}

/** 文本保持可搜索，选中状态同时以勾号和无障碍语义表达。 */
export function Choice({ children, checked, onPick, disabled }: {
  children: ReactNode; checked?: boolean; onPick: () => void; disabled?: boolean
}) {
  if (checked === undefined) return <Menu.Item disabled={disabled} onSelect={onPick} className="choice">{children}</Menu.Item>
  return <Menu.CheckboxItem className="choice" checked={checked} disabled={disabled} onSelect={onPick}>
    {children}<Menu.ItemIndicator className="tick"><Check size={15}/></Menu.ItemIndicator>
  </Menu.CheckboxItem>
}
export const Label = Menu.Label
export const Divider = Menu.Separator

/** 弹窗统一管理遮罩和焦点陷阱；通过 Escape、关闭按钮或遮罩关闭，不提交未确认表单。 */
export function Modal({ title, close, children, wide }: { title: string; close: () => void; children: ReactNode; wide?:boolean }) {
  const {t}=useText()
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}><Dialog.Portal>
    <Dialog.Overlay className="overlay"/><Dialog.Content className={wide?'modal wide':'modal'} aria-describedby={undefined} onOpenAutoFocus={event=>{
      // Radix 默认聚焦 DOM 中第一个可交互元素（关闭按钮）。搜索、重命名等显式标记输入框优先。
      const input=(event.currentTarget as HTMLElement).querySelector<HTMLInputElement>('[data-initial-focus]')
      if(input){event.preventDefault();input.focus();input.select()}
    }}>
      <header><Dialog.Title>{title}</Dialog.Title><Dialog.Close className="icon" aria-label={t('close')}><X size={16}/></Dialog.Close></header>
      {children}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
