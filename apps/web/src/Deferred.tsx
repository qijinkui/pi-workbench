import {Component,lazy,Suspense,useState,type ComponentType,type ReactNode} from 'react'
import {Modal} from './components'
import {useText} from './locale'

/** 只有按需加载的区域会被替换。失败的模块不能卸载审批、停止按钮或持有内存草稿的父组件。 */
class PanelBoundary extends Component<{children:ReactNode;fallback:ReactNode}> {
  state={failed:false}
  static getDerivedStateFromError(){return {failed:true}}
  render(){return this.state.failed?this.props.fallback:this.props.children}
}

/**
 * 同一个加载器供主栏和侧聊独立挂载。重试必须创建新的 lazy 对象和错误边界，不能复用已拒绝的 Promise。
 * 只在用户点击时重读模块，不刷新整页、不重放提交；设置失败也保留关闭入口。异常原文不出现在界面。
 */
export function deferred<P extends object>(load:()=>Promise<{default:ComponentType<P>}>,dialogClose?:(props:P)=>()=>void){
  return function Deferred(props:P){
    const {text,t}=useText()
    const [{View,version},set]=useState(()=>({View:lazy(load),version:0}))
    const close=dialogClose?.(props)
    function frame(content:ReactNode){
      if(close)return <Modal title={t('settings')} close={close}>{content}</Modal>
      return <div className="panel-load">{content}</div>
    }
    const failure=frame(<div role="alert" className="load-error">{text('面板加载失败。请检查本地服务后重试。','Panel unavailable. Check the local service and try again.')}
      <button type="button" className="secondary" onClick={()=>set({View:lazy(load),version:version+1})}>{text('重试','Retry')}</button></div>)
    return <PanelBoundary key={version} fallback={failure}>
      <Suspense fallback={frame(text('正在载入…','Loading…'))}><View {...props}/></Suspense>
    </PanelBoundary>
  }
}

export const Conversation=deferred(async()=>({default:(await import('./Conversation')).Conversation}))
