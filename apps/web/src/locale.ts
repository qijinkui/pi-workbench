import {createContext,useContext,useEffect,useState} from 'react'
import type {Feedback} from './feedback'
import {defaults,type InterfaceOptions} from '../../../packages/protocol'

/** 只翻译产品文案。用户输入、批准参数、路径、模型与工具原文不走字典，避免按 DOM 文本替换损坏数据。 */
export const Interface=createContext<InterfaceOptions>(defaults)
export const locales=['zh-CN','en','zh-TW','ko','ru','ar'] as const
export type Locale=typeof locales[number]
export const languageNames={system:'Auto', 'zh-CN':'简体中文',en:'English','zh-TW':'繁體中文',ko:'한국어',ru:'Русский',ar:'العربية'}
/** 系统语言按浏览器偏好顺序解析，繁中地区优先于泛中文；不支持的语言回落到英语。 */
export function detect(value:InterfaceOptions['language'],choices:readonly string[]):Locale {
  if(value!=='system')return value
  for(const tag of choices){
    // 文字系统优先于地区，地区要按完整子标签判断，不能把 zh-Mong-CN 误判为澳门地区。
    if(/^zh(-|$)/i.test(tag))return /^zh-(Hant|TW|HK|MO)(-|$)/i.test(tag)?'zh-TW':'zh-CN'
    const match=locales.find(l=>l===tag.toLowerCase().split('-')[0]);if(match)return match
  }
  return 'en'
}
const words={
  settings:['设置','Settings','設定','설정','Настройки','الإعدادات'],general:['通用','General','一般','일반','Общие','عام'],
  appearance:['外观','Appearance','外觀','모양','Оформление','المظهر'],alerts:['通知','Notifications','通知','알림','Уведомления','الإشعارات'],
  models:['模型','Models','模型','모델','Модели','النماذج'],providers:['模型供应商','Providers','模型供應商','공급자','Провайдеры','المزودون'],
  skills:['Skills 技能','Skills','技能','스킬','Навыки','المهارات'],packs:['插件','Plugins','外掛','플러그인','Плагины','الإضافات'],mcp:['MCP 服务','MCP servers','MCP 服務','MCP 서버','Серверы MCP','خوادم MCP'],
  permissions:['同步与权限','Sync & access','同步與權限','동기화 및 권한','Доступ','المزامنة والأذونات'],tools:['工具与指令','Tools & instructions','工具與指令','도구 및 지침','Инструменты','الأدوات والتعليمات'],
  newChat:['新对话','New chat','新增對話','새 채팅','Новый чат','محادثة جديدة'],search:['搜索','Search','搜尋','검색','Поиск','بحث'],projects:['项目','Projects','專案','프로젝트','Проекты','المشاريع'],
  draft:['草稿箱','Drafts','草稿','초안','Черновики','المسودات'],welcome:['接下来做什么？','What should we work on?','接下來要做什麼？','무엇을 도와드릴까요?','Чем займёмся?','ما الذي سنعمل عليه؟'],
  resume:['继续之前的对话','Continue a conversation','繼續先前的對話','이전 대화 계속하기','Продолжить разговор','متابعة محادثة'],review:['审查工作区变更','Review changes','檢視專案變更','변경 사항 검토','Проверить изменения','مراجعة التغييرات'],
  input:['向 Pi 提问或描述任务','Ask Pi or describe a task','向 Pi 提問或描述任務','Pi에게 질문하거나 작업을 설명하세요','Задайте вопрос Pi или опишите задачу','اسأل Pi أو صف مهمة'],
  more:['继续对话，或提出新的要求','Continue the conversation','繼續對話','대화 계속하기','Продолжить диалог','متابعة المحادثة'],
  running:['引导当前任务，或排队稍后发送…','Steer now / queue follow-up...','引導或加入佇列…','지시하거나 대기열에 추가…','Уточнить или поставить в очередь…','توجيه أو إضافة إلى قائمة الانتظار…'],
  send:['发送','Send','傳送','전송','Отправить','إرسال'],message:['消息','Message','訊息','메시지','Сообщение','الرسالة'],stop:['停止','Stop','停止','중지','Стоп','إيقاف'],
  chat:['仅对话','Chat only','僅對話','채팅만','Только чат','محادثة فقط'],ask:['逐次审批','Ask each time','逐次核准','매번 승인','С подтверждением','الموافقة كل مرة'],
  allow:['仅允许这次','Allow once','僅允許這次','한 번 허용','Разрешить один раз','سماح لمرة واحدة'],deny:['拒绝','Deny','拒絕','거부','Отклонить','رفض'],
  language:['界面语言','Language','介面語言','언어','Язык','اللغة'],sendKey:['发送快捷键','Send shortcut','傳送快捷鍵','전송 단축키','Отправка','اختصار الإرسال'],
  shortcut:['任务运行中','While running','工作執行中','실행 중','Во время работы','أثناء التنفيذ'],multiline:['多行时用修饰键','Modifier for multiline','多行時用修飾鍵','여러 줄일 때 조합키','Модификатор для нескольких строк','مفتاح تعديل للأسطر المتعددة'],
  steer:['Steer · 引导','Steer','Steer · 引導','지시','Уточнить','توجيه'],followUp:['Follow-up · 排队','Queue follow-up','Follow-up · 排隊','대기열에 추가','В очередь','إضافة إلى القائمة'],
  spellcheck:['拼写检查','Spell check','拼字檢查','맞춤법 검사','Проверка орфографии','التدقيق الإملائي'],expanded:['默认展开过程','Expand activity by default','預設展開過程','과정 자동 펼치기','Раскрывать этапы','توسيع الخطوات'],showContext:['显示模型上下文上限','Show context limit','顯示上下文上限','컨텍스트 한도 표시','Лимит контекста','حد السياق'],
  theme:['主题','Theme','主題','테마','Тема','السمة'],system:['跟随系统','System','跟隨系統','시스템','Системная','النظام'],light:['浅色','Light','淺色','라이트','Светлая','فاتح'],dark:['深色','Dark','深色','다크','Тёмная','داكن'],
  palette:['配色','Palette','配色','색상','Палитра','الألوان'],neutral:['中性','Neutral','中性','기본','Нейтральная','محايد'],blue:['岩蓝','Slate','岩藍','슬레이트','Сланец','أزرق'],rose:['蔷薇','Rose','薔薇','장미','Роза','وردي'],pine:['松夜','Pine','松夜','소나무','Сосна','صنوبر'],contrast:['高对比度','High contrast','高對比','고대비','Контрастная','تباين عالٍ'],
  darkPalette:['深色配色','Dark palette','深色配色','어두운 색상','Тёмная палитра','ألوان الوضع الداكن'],same:['与主配色相同','Same as main palette','與主配色相同','기본 색상과 동일','Как основная','مثل الألوان الأساسية'],
  mist:['雾青','Mist','霧青','안개','Туман','ضباب'],sand:['暖沙','Sand','暖沙','모래','Песок','رمال'],lilac:['丁香','Lilac','丁香','라일락','Сирень','ليلك'],
  dusk:['暮紫','Dusk','暮紫','황혼','Сумерки','غسق'],ember:['余烬','Ember','餘燼','잔불','Угли','جمر'],zenburn:['Zenburn','Zenburn','Zenburn','Zenburn','Zenburn','Zenburn'],
  width:['内容宽度','Content width','內容寬度','콘텐츠 너비','Ширина','عرض المحتوى'],uiFont:['界面字体','Interface font','介面字型','인터페이스 글꼴','Шрифт интерфейса','خط الواجهة'],codeFont:['等宽字体','Monospace font','等寬字型','고정폭 글꼴','Моноширинный шрифт','خط ثابت العرض'],
  uiWeight:['界面字重','Interface weight','介面字重','글꼴 굵기','Насыщенность','وزن خط الواجهة'],codeWeight:['等宽字重','Code weight','等寬字重','코드 굵기','Насыщенность кода','وزن خط الشفرة'],
  uiSize:['界面字号','Interface size','介面字級','인터페이스 크기','Размер интерфейса','حجم الواجهة'],chatSize:['聊天字号','Chat size','聊天字級','채팅 크기','Размер текста','حجم المحادثة'],codeSize:['代码与终端字号','Code and terminal size','程式碼與終端機字級','코드 및 터미널 크기','Код и терминал','حجم الشفرة والطرفية'],
  reducedMotion:['减少动画','Reduce motion','減少動畫','동작 줄이기','Меньше анимации','تقليل الحركة'],reset:['恢复默认','Reset to defaults','還原預設','기본값 복원','Сбросить','استعادة الإعدادات الافتراضية'],
  completion:['任务完成','Task finished','工作完成','작업 완료','Задача завершена','اكتملت المهمة'],failed:['任务失败','Task failed','工作失敗','작업 실패','Ошибка задачи','فشلت المهمة'],attention:['需要审批','Approval required','需要核准','승인 필요','Нужно подтверждение','مطلوب موافقة'],
  never:['从不','Never','永不','안 함','Никогда','أبداً'],background:['仅在后台','When unfocused','僅在背景','백그라운드에서','В фоне','في الخلفية'],always:['始终','Always','一律','항상','Всегда','دائماً'],systemAlerts:['系统通知','System notifications','系統通知','시스템 알림','Системные уведомления','إشعارات النظام'],
  test:['发送测试通知','Test notification','傳送測試通知','알림 테스트','Тест уведомления','اختبار الإشعار'],request:['请求权限','Request permission','要求權限','권한 요청','Запросить доступ','طلب الإذن'],
  saved:['设置已保存','Settings saved','已儲存設定','저장됨','Сохранено','تم الحفظ'],save:['保存设置','Save settings','儲存設定','설정 저장','Сохранить','حفظ الإعدادات'],reload:['重新载入','Reload','重新載入','다시 로드','Обновить','إعادة تحميل'],
  cancel:['取消','Cancel','取消','취소','Отмена','إلغاء'],close:['关闭','Close','關閉','닫기','Закрыть','إغلاق'],unsaved:['未保存','Unsaved','未儲存','저장 안 됨','Не сохранено','غير محفوظ'],discard:['放弃修改','Discard','放棄修改','삭제','Сбросить','تجاهل'],
  insert:['插入','Insert','插入','삽입','Вставить','إدراج'],preview:['预览','Preview','預覽','미리보기','Просмотр','معاينة'],add:['添加','Add','新增','추가','Добавить','إضافة'],
  saveDraft:['加入草案','Apply to draft','加入草稿','초안에 적용','В черновик','إضافة للمسودة'],connect:['测试连接','Test connection','測試連線','연결 테스트','Проверить','اختبار الاتصال'],
  available:['启用','Enable','啟用','사용','Включить','تفعيل'],disabled:['停用','Disable','停用','사용 안 함','Отключить','تعطيل'],
  demo:['离线演示','Offline demo','離線示範','오프라인 데모','Демо','عرض دون اتصال'],local:['本地','Local','本機','로컬','Локально','محلي'],
  activity:['活动','Activity','活動','활동','Активность','النشاط'],usage:['用量','Usage','用量','사용량','Расход','الاستخدام'],changes:['变更','Changes','變更','변경','Изменения','التغييرات'],files:['文件','Files','檔案','파일','Файлы','الملفات'],terminal:['终端','Terminal','終端機','터미널','Терминал','الطرفية'],web:['浏览器','Browser','瀏覽器','브라우저','Браузер','المتصفح'],side:['侧聊','Side chat','側聊','보조 채팅','Чат сбоку','محادثة جانبية'],
} as const satisfies Record<string,readonly [string,string,string,string,string,string]>
export type Key=keyof typeof words
/** 主要导航与设置按完整词条呈现。高级说明提供中英双语回退，不能把回退当成所有语种全文翻译。 */
export function useText(){return messages(useContext(Interface))}
export function messages(ui:InterfaceOptions,choices:readonly string[]=navigator.languages){
  const locale=detect(ui.language,choices),i=locales.indexOf(locale)
  const text=(zh:string,en:string)=>locale.startsWith('zh')?zh:en
  return {ui,locale,t:(name:Key)=>words[name][i],text,show:(value:Feedback)=>value&&text(value.zh,value.en)}
}

/** 仅自动模式订阅系统语言变化。保留 ui.language=system，避免下一次保存把系统选择固化为当前语种。 */
export function useSystemLanguage(language:InterfaceOptions['language']){
  const [,update]=useState(0)
  useEffect(()=>{
    if(language!=='system')return
    const changed=()=>update(n=>n+1)
    window.addEventListener('languagechange',changed)
    return ()=>window.removeEventListener('languagechange',changed)
  },[language])
}
