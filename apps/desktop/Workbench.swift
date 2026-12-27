import AppKit
import WebKit
import UserNotifications

/// 只托管本应用启动的回环服务。目录选择、进程和临时访问凭证由原生窗口持有，
/// 页面不能提交路径、传递启动参数、读取凭证或把窗口导航到另一个供应商页面。
@main @MainActor
final class Workbench: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
    private let offline = CommandLine.arguments.contains("--smoke-test")
    private let fixture = CommandLine.arguments.contains("--fixture-test")
    private var smoke: Bool { offline || fixture || CommandLine.arguments.contains("--check-live") }
    private var window: NSWindow!
    private var view: WKWebView?
    private var child: Process?
    private var pipe: Pipe?
    private var address: URL?
    private var pending: [String]?
    private var terminating = false
    private var smokeStatus: Int32 = 1
    private var ready = Data()
    private let status = NSTextField(labelWithString: "")
    // 服务可用前只能按系统语言显示启动提示。首个可信快照及后续切换才决定菜单，
    // 不另写 UserDefaults 或在原生端重读 Pi 配置，避免与设置的版本锁和演示模式冲突。
    private var chinese = Locale.preferredLanguages.first?.lowercased().hasPrefix("zh") ?? true
    private var receivedLanguage: String?
    private var menuBar: NSMenu?
    private func text(_ zh: String, _ en: String) -> String { chinese ? zh : en }

    /// 自检不展示或激活窗口；真实配置检查只读取数量。发送测试仅限演示或显式隔离的本地夹具。
    static func main() {
        // 自检模式互斥，尤其不能把 --check-live 与任何会发送消息的夹具混用。
        guard CommandLine.arguments.filter({ ["--smoke-test", "--fixture-test", "--check-live"].contains($0) }).count <= 1 else { exit(1) }
        let app = NSApplication.shared
        let delegate = Workbench()
        app.delegate = delegate
        app.setActivationPolicy(delegate.smoke ? .prohibited : .regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
            styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Pi Workbench"; window.titleVisibility = .hidden; window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false; window.minSize = NSSize(width: 740, height: 520)
        window.center()
        status.alignment = .center; status.textColor = .secondaryLabelColor
        status.translatesAutoresizingMaskIntoConstraints = false
        let content = window.contentView!
        content.addSubview(status)
        NSLayoutConstraint.activate([status.centerXAnchor.constraint(equalTo: content.centerXAnchor), status.centerYAnchor.constraint(equalTo: content.centerYAnchor)])
        configureMenu()
        if !smoke {
            UNUserNotificationCenter.current().delegate = self
            window.makeKeyAndOrderFront(nil)
        } else {
            // WebKit 即使没有对外展示也需要实际的内容视图尺寸。
            DispatchQueue.main.asyncAfter(deadline: .now() + 28) { [weak self] in self?.finishSmoke(false) }
        }
        // 普通启动不传 --demo，直接发现本机 Pi。自动发现与项目工具授权由后端互斥校验。
        if !smoke && CommandLine.arguments.contains("--choose-folder") {
            // 新实例先显示系统选择器；取消就关闭这个空实例，不能悄悄回退为发现全部历史。
            choose()
        } else if fixture {
            let env = ProcessInfo.processInfo.environment
            guard let home = env["HOME"], URL(fileURLWithPath: home).lastPathComponent.hasPrefix("pw-install-"),
                  env["PI_CODING_AGENT_DIR"] == home + "/agent", env["PI_CODING_AGENT_SESSION_DIR"] == nil,
                  let nonce = env["PW_FIXTURE_ID"], UUID(uuidString: nonce) != nil,
                  let port = env["PW_FIXTURE_PORT"], let number = UInt16(port), number > 0, !offline else { exit(1) }
            start(["--pi-web-port", port])
        } else { start(offline ? ["--demo"] : []) }
    }

    /// 只更新展示文案，菜单命令、快捷键及项目授权边界不随语言变化。自测使用同一菜单树但不接管系统菜单栏。
    private func configureMenu() {
        let bar = NSMenu()
        func menu(_ name: String) -> NSMenu {
            let item = NSMenuItem(); bar.addItem(item)
            let result = NSMenu(title: name); item.submenu = result; return result
        }
        let app = menu("Pi Workbench")
        app.addItem(withTitle: text("关于 Pi Workbench", "About Pi Workbench"), action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: text("退出 Pi Workbench", "Quit Pi Workbench"), action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let file = menu(text("文件", "File"))
        file.addItem(withTitle: text("打开项目…", "Open Project…"), action: #selector(choose), keyEquivalent: "o").target = self
        file.addItem(withTitle: text("全部 Pi 会话", "All Pi Chats"), action: #selector(allSessions), keyEquivalent: "").target = self
        file.addItem(withTitle: text("离线演示", "Offline Demo"), action: #selector(demo), keyEquivalent: "").target = self
        file.addItem(withTitle: text("重新载入", "Reload"), action: #selector(refresh), keyEquivalent: "r").target = self
        file.addItem(withTitle: text("关闭", "Close"), action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu(text("编辑", "Edit"))
        for (name, command, key) in [(text("撤销","Undo"),"undo:","z"),(text("重做","Redo"),"redo:","Z"),
                                     (text("剪切","Cut"),"cut:","x"),(text("拷贝","Copy"),"copy:","c"),
                                     (text("粘贴","Paste"),"paste:","v"),(text("全选","Select All"),"selectAll:","a")] {
            edit.addItem(withTitle: name, action: NSSelectorFromString(command), keyEquivalent: key)
        }
        menuBar = bar
        if !smoke { NSApp.mainMenu = bar }
    }

    /// 现有实例可能持有正在等待审批的任务和未发送草稿。新开项目时不切断其管道，启动本包的独立进程；
    /// 传递的唯一参数只是请求系统选择器，绝不传递目录、票据或旧授权。实际目录只来自新实例的 NSOpenPanel。
    private var opening = false
    @objc private func choose() {
        guard !smoke, !opening, pending == nil, !terminating, window.attachedSheet == nil else { return }
        if child != nil {
            opening = true
            let config = NSWorkspace.OpenConfiguration()
            config.createsNewApplicationInstance = true
            config.arguments = ["--choose-folder"]
            NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: config) { [weak self] app, error in
                DispatchQueue.main.async {
                    guard let self, !self.terminating else { return }
                    self.opening = false
                    if error != nil || app == nil {
                        let alert = NSAlert()
                        alert.messageText = self.text("未能打开新窗口，原任务不受影响。", "Cannot open another window. Existing tasks are unaffected.")
                        alert.beginSheetModal(for: self.window)
                    }
                }
            }
            return
        }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true; panel.canChooseFiles = false; panel.allowsMultipleSelection = true
        panel.prompt = text("打开", "Open")
        panel.message = text("只选择可信目录。新窗口独立运行，不要在多个窗口同时修改同一项目。", "Choose trusted folders only. Each window runs independently. Do not edit one project in multiple windows.")
        let flags = [("--history", text("显示 Pi 历史（续聊会派生副本）", "Show Pi history (replies create copies)")),
                     ("--tools", text("启用逐次审批的编码工具（非沙箱）", "Coding tools (approve each action, not sandboxed)")),
                     ("--resources", text("加载技能及项目指令，内容可发给模型", "Load skills and project instructions (may be sent to the model)")),
                     ("--worktrees", text("包含这些仓库的全部已检出工作树", "Include all checked-out worktrees of these repositories")),
                     ("--untracked", text("允许在变更面板逐个预览未跟踪文本文件", "Allow individual untracked text previews in Changes")),
                     ("--terminal", text("启用本地终端（逐次审批，非交互 Bash）", "Local terminal (approve each command, non-interactive Bash)"))]
        let boxes = flags.map { NSButton(checkboxWithTitle: $0.1, target: nil, action: nil) }
        boxes.first?.state = .on
        let stack = NSStackView(views: boxes); stack.orientation = .vertical; stack.alignment = .leading
        stack.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
        stack.frame.size = stack.fittingSize; panel.accessoryView = stack; panel.isAccessoryViewDisclosed = true
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, !panel.urls.isEmpty else {
                if self?.child == nil && CommandLine.arguments.contains("--choose-folder") { self?.window.close() }
                return
            }
            let options = zip(flags, boxes).compactMap { $1.state == .on ? $0.0 : nil }
            self?.replace(panel.urls.flatMap { ["--workspace", $0.path] } + options)
        }
    }
    @objc private func allSessions() { replace([]) }
    @objc private func demo() { replace(["--demo"]) }
    @objc private func refresh() { view?.reload() }

    /// 仅在本窗口改用自动发现或演示模式时替换服务，等待旧进程退出。⌘O 走独立实例，不经过这条替换路径。
    private func replace(_ arguments: [String]) {
        guard !terminating, pending == nil else { return }
        guard child != nil else { start(arguments); return }
        let alert = NSAlert()
        alert.messageText = text("切换工作区？", "Switch workspace?")
        alert.informativeText = text("将停止当前任务，关闭临时会话视图并丢弃未发送的草稿。已写入磁盘的变更不会回滚。",
            "This stops current tasks, closes temporary chat views and discards unsent drafts. Changes on disk will not be rolled back.")
        alert.addButton(withTitle: text("切换", "Switch")); alert.addButton(withTitle: text("取消", "Cancel"))
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        pending = arguments
        stop()
    }

    /// 凭证只走匿名管道，回环端口由内核选择。子进程标准输出只接受当前实例的启动标记，不解析任意 URL。
    private func start(_ arguments: [String]) {
        guard let resources = Bundle.main.resourceURL, child == nil, !terminating else { return }
        let process = Process(), output = Pipe(), input = Pipe()
        let token = UUID().uuidString + UUID().uuidString
        process.executableURL = resources.appendingPathComponent("bin/node")
        process.currentDirectoryURL = resources.appendingPathComponent("runtime")
        process.arguments = ["--import", "tsx", "apps/server/main.ts", "--desktop", "--port", "0"] + arguments
        var env = ProcessInfo.processInfo.environment
        env.removeValue(forKey: "NODE_OPTIONS"); env.removeValue(forKey: "NODE_PATH")
        env["PATH"] = (env["PATH"] ?? "/usr/bin:/bin") + ":/opt/homebrew/bin:/usr/local/bin:" + resources.appendingPathComponent("bin").path
        env["TSX_DISABLE_CACHE"] = "1"; env["PI_SKIP_VERSION_CHECK"] = "1"
        process.environment = env
        process.standardInput = input; process.standardOutput = output; process.standardError = FileHandle.nullDevice
        ready = Data(); status.stringValue = text("正在启动 Pi Workbench…", "Starting Pi Workbench…"); status.isHidden = false
        output.fileHandleForReading.readabilityHandler = { [weak self, weak process] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async {
                guard let self, let process, process === self.child, self.pending == nil, !self.terminating, self.address == nil else { return }
                self.ready.append(data)
                if self.ready.count > 8192 { self.stop(); return }
                while let end = self.ready.firstIndex(of: 10) {
                    let line = String(decoding: self.ready[..<end], as: UTF8.self)
                    self.ready.removeSubrange(...end)
                    if line.hasPrefix("PW_READY:"), let port = UInt16(line.dropFirst(9)), port > 0 {
                        self.connect(port, token: token); return
                    }
                }
            }
        }
        process.terminationHandler = { [weak self] finished in
            output.fileHandleForReading.readabilityHandler = nil
            DispatchQueue.main.async { self?.didExit(finished) }
        }
        do {
            try process.run(); child = process; pipe = input
            try input.fileHandleForWriting.write(contentsOf: Data("\(token)\n".utf8))
        } catch {
            if child != nil { stop() } else { failed() }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self, weak process] in
            guard let self, let process, self.child === process, self.address == nil else { return }
            self.stop()
        }
    }

    /// WebKit 使用内存数据仓库；操作系统浏览器和其他实例都不共享 Cookie。异步写入完成时再次校验窗口归属。
    private func connect(_ port: UInt16, token: String) {
        let url = URL(string: "http://127.0.0.1:\(port)/")!
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "openWorkspace")
        config.userContentController.add(self, name: "workbenchLanguage")
        if !smoke { config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "workbenchAlerts") }
        config.userContentController.addUserScript(WKUserScript(source: "document.documentElement.dataset.desktop='true'", injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let web = WKWebView(frame: window.contentView!.bounds, configuration: config)
        web.autoresizingMask = [.width, .height]; web.navigationDelegate = self; web.uiDelegate = self
        view = web; address = url; window.contentView!.addSubview(web)
        let cookie = HTTPCookie(properties: [.name: "pw_session", .value: token, .domain: "127.0.0.1", .path: "/", HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
        config.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self, weak web] in
            guard let self, let web, self.view === web, self.address == url else { return }
            web.load(URLRequest(url: url))
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        // 子框架、已卸载的视图和任意菜单文案均不能进入原生层。语言同步不会触发选择器或进程切换。
        guard let source = view, let address, message.webView === source, message.frameInfo.isMainFrame,
              message.frameInfo.request.url == address, let value = message.body as? String else { return }
        switch message.name {
        case "openWorkspace" where value == "choose": choose()
        case "workbenchLanguage" where ["zh-CN","zh-TW","en","ko","ru","ar"].contains(value):
            receivedLanguage = value
            let next = value.hasPrefix("zh-")
            if chinese != next { chinese = next; configureMenu() }
        default: return
        }
    }
    /// 选择“始终”或手动测试时，前台也申请展示横幅。最终是否展示仍由 macOS 的通知与专注设置决定。
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list])
    }

    /// 系统通知只接受受信顶层页面的枚举值，不接收正文、路径、审批参数或 URL。查询权限和发送均不自动弹窗。
    /// 权限请求由用户在设置页单击触发。异步返回前复核窗口归属，避免换项目后投递上一实例事件。
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard !smoke, let source = view, message.webView === source, message.frameInfo.isMainFrame,
              message.frameInfo.request.url == address, message.name == "workbenchAlerts" else {
            replyHandler("unavailable", nil); return
        }
        let data = message.body as? [String: String]
        let action = message.body as? String ?? "notify"
        let labels = ["zh-CN":["测试通知","任务完成","任务失败","需要审批"], "en":["Test notification","Task finished","Task failed","Approval required"],
                      "zh-TW":["測試通知","工作完成","工作失敗","需要核准"], "ko":["알림 테스트","작업 완료","작업 실패","승인 필요"],
                      "ru":["Тест уведомления","Задача завершена","Ошибка задачи","Нужно подтверждение"], "ar":["اختبار الإشعار","اكتملت المهمة","فشلت المهمة","مطلوب موافقة"]]
        Task { @MainActor [weak self, weak source] in
            let center = UNUserNotificationCenter.current()
            do {
                if action == "request" { _ = try await center.requestAuthorization(options: [.alert]) }
                let settings = await center.notificationSettings()
                guard let self, let source, source === self.view, !self.terminating else { replyHandler("unavailable", nil); return }
                guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
                    replyHandler(settings.authorizationStatus == .denied ? "denied" : "default", nil); return
                }
                if action == "request" || action == "status" { replyHandler("granted", nil); return }
                guard let language = data?["language"], let localized = labels[language], let kind = data?["kind"],
                      let index = ["test", "completion", "failed", "attention"].firstIndex(of: kind) else { replyHandler("unavailable", nil); return }
                let content = UNMutableNotificationContent(); content.title = "Pi Workbench"; content.body = localized[index]
                try await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
                replyHandler("submitted", nil)
            } catch { replyHandler("unavailable", nil) }
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if webView === view, let url = action.request.url, url == address, action.targetFrame?.isMainFrame == true {
            decisionHandler(.allow); return
        }
        // 仅右侧沙盒子框架可加载 HTTPS 页面；主页面和原生桥仍只信任当前回环实例。
        // 不对来自嵌入网页的导航调用系统浏览器，也不允许它打开文件选择器。
        if !smoke, webView === view, action.targetFrame?.isMainFrame == false, action.request.url?.scheme == "https" {
            decisionHandler(.allow); return
        }
        decisionHandler(.cancel)
        if !smoke, webView === view, action.sourceFrame.isMainFrame, action.navigationType == .linkActivated, let url = action.request.url,
           ["http", "https"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard !smoke, webView === view, frame.isMainFrame, frame.request.url == address else { completionHandler(nil); return }
        let panel = NSOpenPanel(); panel.allowsMultipleSelection = false; panel.canChooseDirectories = false
        panel.prompt = text("打开", "Open")
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === view else { return }
        status.isHidden = true
        if smoke { probe(webView) }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === view { webView.reload() }
    }

    /// 只读实机检查不展开私有会话，也不读取输入值。夹具必须匹配本次随机模型 ID 和合成历史，
    /// 在真实 WebKit 中选择不同模型、发送、核对派生与回复。任何失败均由超时或退出码报告。
    private func probe(_ web: WKWebView) {
        let code: String
        if fixture, let stage = ProcessInfo.processInfo.environment["PW_PREFERENCES_TEST"], ["save", "check", "restore", "verify"].contains(stage) {
            // 同一隔离 HOME 四次完整启动，保存英文、只读复验、切回中文、再只读复验。还须收到当前视图的语言桥消息。
            let zh = stage == "restore" || stage == "verify"
            let file = menuBar?.item(at: 1)?.submenu
            let menuOK = receivedLanguage == (zh ? "zh-CN" : "en") && file?.title == (zh ? "文件" : "File") &&
                file?.item(at: 0)?.title == (zh ? "打开项目…" : "Open Project…") && file?.item(at: 0)?.keyEquivalent == "o" &&
                menuBar?.item(at: 2)?.submenu?.item(at: 3)?.title == (zh ? "拷贝" : "Copy")
            code = """
            (()=>{const q=s=>document.querySelector(s),root=document.documentElement,p=q('#prompt');
            if(!p||!q('.brand'))return 'loading';if(document.cookie.includes('pw_session='))return 'unsafe';
            const zh=\(zh),menuOK=\(menuOK),stage='\(stage)';
            if(menuOK&&root.dataset.theme==='dark'&&root.dataset.palette==='pine'&&getComputedStyle(p).fontSize==='19px'&&
               root.lang===(zh?'zh-CN':'en')&&p.getAttribute('aria-label')===(zh?'消息':'Message')&&!p.spellcheck&&p.title===''&&
               root.dataset.motion==='reduce'&&getComputedStyle(p).fontWeight==='500'&&getComputedStyle(p).fontFamily.includes('Menlo')&&
               getComputedStyle(root).getPropertyValue('--chat-width')==='900px'&&!q('.context-limit')&&q('.send')?.title.includes('Ctrl')){
              if(['check','verify'].includes(stage)||q('.settings-notice')?.textContent===(zh?'设置已保存':'Settings saved'))return 'ok'}
            if(['check','verify'].includes(stage))return 'waiting';
            const step=window.settingStep||0,click=s=>{const b=q(s);if(b&&!b.disabled){window.settingStep=step+1;b.click()}};
            const set=(name,value)=>{const el=q('[name='+name+']');if(!el)return;window.settingStep=step+1;
              Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
              el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
            if(zh){switch(step){case 0:click('.language-entry');break;case 1:set('language','zh-CN');break;
              case 2:click('.settings footer .primary');break}return 'waiting'}
            switch(step){case 0:click('.sidebar footer button');break;case 1:set('language','en');break;
              case 2:click('[name=spellcheck]');break;case 3:click('[name=showContext]');break;
              case 4:set('sendKey','modifier');break;case 5:set('shortcut','followUp');break;case 6:click('[name=expanded]');break;
              case 7:click('[data-section=appearance]');break;case 8:set('theme','dark');break;case 9:set('palette','sand');break;
              case 10:set('darkPalette','pine');break;case 11:set('chatSize','19');break;case 12:set('width','900');break;
              case 13:set('uiFont','Menlo');break;case 14:set('uiWeight','500');break;case 15:set('codeSize','16');break;
              case 16:set('codeWeight','600');break;case 17:set('codeFont','Monaco');break;case 18:set('uiSize','16');break;
              case 19:click('[name=reducedMotion]');break;case 20:click('[data-section=alerts]');break;
              case 21:set('attention','background');break;case 22:set('completion','always');break;
              case 23:click('.settings footer .primary');break}return 'waiting'})()
            """
        } else if fixture {
            let nonce = ProcessInfo.processInfo.environment["PW_FIXTURE_ID"]!
            code = """
            (()=>{const q=s=>document.querySelector(s), input=q('#prompt'), model=q('.model');
            if(document.cookie.includes('pw_session='))return 'unsafe';
            const long='取回长草稿'.repeat(320), saved=q('.missing-source textarea');
            if(window.pwStage===12)return saved?.readOnly&&saved.value===long&&!q('.send')?'ok':'waiting';
            if(!input||!model||!q('.open-project')||!q('.brand')?.innerText.includes('Pi 已连接'))return 'loading';
            const type=text=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,text);
              input.dispatchEvent(new Event('input',{bubbles:true}))};
            const send=q('.send'),stale=q('.stale button'),revoked=q('.composer-wrap .notice')?.innerText.includes('原模型不可用');
            if(!window.pwStage&&model.title==='fixture/offline'){
              window.pwStage=1;type('默认模型草稿');return 'typed'}
            if(window.pwStage===1&&input.value==='默认模型草稿'&&!send.disabled){
              const t=q('.thread-link');if(t?.title!=='reply-to-bundle'||!q('.live'))return 'loading';
              window.pwStage=2;t.click();return 'open'}
            if(window.pwStage===2&&q('.source-note')&&q('.answer')?.innerText.includes('bundle-response')){
              window.pwStage=3;type('桌面派生验证');return 'typed'}
            if(window.pwStage===3&&input.value==='桌面派生验证'&&!send.disabled){
              window.pwStage=4;return 'fixture-update'}
            // 只在合成夹具中校验旧历史的零正文超时，不能用通用授权提示冒充分类，不能回显底层错误。
            if(window.pwStage===4&&stale&&revoked&&send.disabled&&q('article')?.innerText.includes('外部追加')&&
               q('article .notice')?.innerText.includes('连接模型服务超时')&&!q('article').innerText.includes('UND_ERR')){
              window.pwStage=5;q('[aria-label="返回"]').click();return 'back'}
            if(window.pwStage===5&&input.value==='默认模型草稿'&&revoked&&send.disabled){
              window.pwStage=6;q('[aria-label="前进"]').click();return 'forward'}
            if(window.pwStage===6&&input.value==='桌面派生验证'&&stale&&send.disabled){
              window.pwStage=7;model.click();return 'picker'}
            if(window.pwStage===7){const option=q('[data-model="fixture/\(nonce)"]');if(!option)return 'waiting';
              window.pwStage=8;option.click();return 'select'}
            if(window.pwStage===8&&model.title==='fixture/\(nonce)'&&stale&&send.disabled){
              window.pwStage=9;stale.click();return 'confirmed'}
            if(window.pwStage===9&&input.value==='桌面派生验证'&&!send.disabled&&model.title==='fixture/\(nonce)'){
              window.pwStage=10;send.click();return 'sent'}
            if(window.pwStage===10&&!q('.source-note')&&q('article')?.innerText.includes('fork-response')&&q('.process .usage')&&
              document.querySelectorAll('.thread-link').length===2&&q('[aria-label="发送"]')){
              window.pwStage=11;q('[aria-label="返回"]').click();return 'back'}
            if(window.pwStage===11&&q('.source-note')&&input.value===''){type(long);window.pwStage=12;return 'fixture-remove'}
            return 'waiting'})()
            """
        } else if !offline {
            code = """
            (()=>{const q=s=>document.querySelector(s);if(document.cookie.includes('pw_session='))return 'unsafe';
            if(!q('#prompt')||!q('.open-project')||!q('[data-action=sync]'))return 'loading';
            if(!q('.model-list')){if(!window.pwRead){window.pwRead=true;q('.model')?.click()}return 'waiting'}
            return ['counts','.folder','.thread-link','.live','[data-model]'].map(s=>s==='counts'?s:document.querySelectorAll(s).length).join(':')})()
            """
        } else {
        // 离线分支只操作合成数据，按可见控件推进。桌面包必须能打开并保存管理面板、打开工作区、
        // 发送侧聊、关闭再找回侧聊草稿；再在模拟审批期间切换语言，核对控件身份而非只比两个页面的截图。
        // 这段探针仅在 --smoke-test 操作离线服务。拒绝模拟审批，不在普通工作区触发任何授权或会话写入。
        code = """
        (()=>{const q=s=>document.querySelector(s), input=q('#prompt'), stage=window.pwStep||0;
        if(!input || !q('.open-project') || !/离线演示|Offline demo/.test(q('.brand')?.innerText))return 'loading';
        if(document.cookie.includes('pw_session='))return 'unsafe';
        const click=s=>{const b=q(s);if(b&&!b.disabled){window.pwStep=stage+1;b.click()}};
        const type=(e,v)=>{if(!e)return;window.pwStep=stage+1;
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,v);
          e.dispatchEvent(new Event('input',{bubbles:true}))};
        switch(stage) {
          case 0:click('.sidebar footer button');break;
          case 1:click('[data-section=models]');break;
          case 2:click('[aria-label="设为默认 GPT-5.3-Codex"]');break;
          case 3:click('.settings footer .primary');break;
          case 4:if(q('.settings-notice'))click('[data-section=mcp]');break;
          case 5:if(q('.settings-body')?.innerText.includes('添加 MCP 服务'))click('[data-section=skills]');break;
          case 6:if(q('.settings-toolbar'))click('.modal [aria-label="关闭"]');break;
          case 7:if(q('.model')?.title==='GPT-5.3-Codex')click('[aria-label="右侧工作区"]');break;
          case 8:if(q('.quick-tools'))click('[aria-label="查看变更"]');break;
          case 9:if(q('.patch')&&document.querySelectorAll('.tab').length===2)type(input,'desktop-smoke');break;
          case 10:if(input.value==='desktop-smoke')click('main .send');break;
          case 11:if(q('.steer-action')&&q('.follow-action')&&q('.stop-action'))type(input,'side-smoke');break;
          case 12:if(input.value==='side-smoke')click('.side-action');break;
          case 13:if(q('.dock .question')?.innerText==='side-smoke'){
            const details=q('.dock .frozen-context');if(!details)break;
            if(!details.open){details.querySelector('summary').click();break}
            if(details.querySelector('bdi')?.textContent==='desktop-smoke')type(q('.side-compose textarea'),'side-draft')}break;
          case 14:if(q('.side-compose textarea')?.value==='side-draft')click('[aria-label="关闭侧聊标签"]');break;
          case 15:click('.sidebar .action:nth-of-type(4)');break;
          case 16:click('.draft-row .row');break;
          case 17:if(q('.side-compose textarea')?.value==='side-draft' && q('main .question')?.innerText==='desktop-smoke' &&
            q('main .answer')?.innerText.includes('启动真实 Pi 服务') && q('[aria-label="发送侧聊"]') && q('[aria-label="发送"]')){
              window.pwStep++;q('.permission').dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerType:'mouse',bubbles:true}))}break;
          case 18:if(q('.menu .choice:nth-child(2)')?.textContent.includes('编码'))click('.menu .choice:nth-child(2)');break;
          case 19:if(q('.permission.coding'))type(input,'demo-approval');break;
          case 20:if(input.value==='demo-approval')click('main .send');break;
          case 21:if(q('.approval pre'))type(input,'/main-草稿');break;
          case 22:if(input.value==='/main-草稿' && q('.steer-action')?.disabled){
            window.pwStep++;input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))}break;
          case 23:if(q('.composer-wrap .notice')?.textContent.includes('排队')){
            window.original=[input,q('.side-compose textarea'),q('.approval pre'),q('.approval pre').textContent];click('.language-entry')}break;
          case 24:{const el=q('[name=language]');if(!el)break;window.original.push(el);window.pwStep++;
            el.value='en';el.dispatchEvent(new Event('change',{bubbles:true}));break}
          case 25:if(input.getAttribute('aria-label')==='消息'&&q('.settings footer small')?.textContent==='未保存')click('.settings footer .primary');break;
          case 26:if(q('.settings-notice')?.textContent.includes('Settings saved')){
            const [main,side,card,params,language]=window.original;
            if(input!==main||side!==q('.side-compose textarea')||card!==q('.approval pre')||language!==q('[name=language]')||
               card.textContent!==params||!params.includes('README.md')||main.value!=='/main-草稿'||side.value!=='side-draft')return 'unsafe';
            if(q('.composer-wrap .notice')?.textContent.includes('Use Follow-up')&&q('[aria-label="Side message"]')&&
               q('[aria-label="Message"]')&&q('.approval .secondary')?.textContent==='Deny')click('.modal [aria-label="Close"]')}break;
          // 模拟审批作为屏障。验证两个快捷键分别入队、整批撤回拼接顺序和审批 DOM 身份，再明确拒绝。
          case 27:if(!q('.settings'))type(input,'guide');break;
          case 28:if(input.value==='guide'&&!q('.steer-action')?.disabled){window.pwStep++;
            input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))}break;
          case 29:if(input.value===''&&q('.steer-label'))type(input,'later');break;
          case 30:if(input.value==='later'&&!q('.follow-action')?.disabled){window.pwStep++;
            input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',altKey:true,bubbles:true,cancelable:true}))}break;
          case 31:if(input.value===''&&q('.follow-label'))type(input,'/main-草稿');break;
          case 32:if(input.value==='/main-草稿'&&q('.queue .recall')?.textContent==='Recall to input')click('.queue .recall');break;
          case 33:if(!q('.queue')&&!input.readOnly&&input.value==='guide\\n\\nlater\\n\\n/main-草稿'){
            if(q('.approval pre')!==window.original[2])return 'unsafe';type(input,'/main-草稿')}break;
          // 在同一审批屏障下再生成两个独立排队项。只取回第二条后，第一条仍须留队，原审批不得被重建。
          case 34:if(input.value==='/main-草稿')type(input,'earlier');break;
          case 35:if(input.value==='earlier')click('.follow-action');break;
          case 36:if(input.value===''&&q('.queue bdi')?.textContent==='earlier')type(input,'last');break;
          case 37:if(input.value==='last')click('.follow-action');break;
          case 38:if(input.value===''&&q('.queue p:last-child bdi')?.textContent==='last')click('.queue p:last-child .recall-one');break;
          case 39:if(!input.readOnly&&input.value==='last'&&document.querySelectorAll('.queue p').length===1){
            if(q('.queue bdi').textContent!=='earlier'||q('.approval pre')!==window.original[2])return 'unsafe';click('.recall')}break;
          case 40:if(!q('.queue')&&!input.readOnly&&input.value==='earlier\\n\\nlast')type(input,'/main-草稿');break;
          case 41:if(input.value==='/main-草稿')click('.approval .secondary');break;
          case 42:if(!q('.approval')&&q('main .send')&&q('main .tools')?.textContent.includes('Demo denied')&&
            q('.side-compose textarea')?.value==='side-draft'&&input.value==='/main-草稿'&&q('.stale'))click('.sidebar .action:nth-of-type(2)');break;
          // 只搜索演示问答，定位后引用正文，不写系统剪贴板，不提交新的模型请求。
          case 43:{const field=q('.chat-finder input');if(!field)break;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'方向键');
            window.pwStep++;field.dispatchEvent(new Event('input',{bubbles:true}));break}
          case 44:click('.scope button:nth-child(2)');break;
          case 45:if(q('.snippet')?.textContent.includes('方向键'))click('#chat-option-0');break;
          case 46:if(q('.located .answer'))click('.located .message-actions button:last-child');break;
          case 47:if(input.value.startsWith('> ')&&input.value.includes('方向键')&&q('main .send')&&q('.side-compose textarea')?.value==='side-draft')return 'ok';break;
        }
        return 'waiting'})()
        """
        }
        web.evaluateJavaScript(code) { [weak self, weak web] value, error in
            guard let self, let web, self.view === web else { return }
            if error != nil || value as? String == "unsafe" { self.finishSmoke(false); return }
            // 仅向隔离测试父进程输出固定阶段标记。由它改写合成配置或移走来源，产品没有测试写接口。
            if self.fixture, let stage = value as? String, ["fixture-update", "fixture-remove"].contains(stage) {
                print(stage); fflush(stdout)
            }
            if let counts = value as? String, counts.range(of: "^counts:[0-9]+:[0-9]+:[0-9]+:[0-9]+$", options: .regularExpression) != nil {
                print(counts); self.finishSmoke(true); return
            }
            if value as? String == "ok" { self.finishSmoke(true); return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self, weak web] in
                guard let self, let web, self.view === web else { return }
                self.probe(web)
            }
        }
    }
    private func finishSmoke(_ ok: Bool) {
        guard !terminating else { return }
        smokeStatus = ok ? 0 : 1; terminating = true
        if child == nil { exit(1) }
        stop()
    }
    private func discardView() {
        receivedLanguage = nil
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "workbenchLanguage")
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "openWorkspace")
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "workbenchAlerts", contentWorld: .page)
        view?.stopLoading(); view?.removeFromSuperview(); view = nil; address = nil
    }
    /// 关闭管道让 Node 停止接单并取消运行。只对仍绑定的同一子进程设置退出上限，不匹配端口或进程名杀进程。
    private func stop() {
        discardView(); status.isHidden = false; status.stringValue = text("正在关闭工作区…", "Closing workspace…")
        try? pipe?.fileHandleForWriting.close(); pipe = nil
        guard let process = child else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self, weak process] in
            guard let self, let process, self.child === process, process.isRunning else { return }
            self.smokeStatus = 1
            kill(process.processIdentifier, SIGKILL)
        }
    }
    private func didExit(_ process: Process) {
        guard child === process else { return }
        discardView(); child = nil; pipe = nil
        if terminating {
            if smoke {
                let ok = smokeStatus == 0 && process.terminationStatus == 0
                print(ok ? "desktop-webkit-smoke-ok" : "desktop-webkit-smoke-failed"); exit(ok ? 0 : 1)
            }
            NSApp.reply(toApplicationShouldTerminate: true)
        } else if let arguments = pending {
            pending = nil; start(arguments)
        } else { failed() }
    }
    private func failed() {
        status.isHidden = false; status.stringValue = text("无法启动服务。请检查 Pi 配置，按 ⌘O 重新选择项目或从「文件」打开离线演示。",
            "Cannot start the service. Check Pi settings, press ⌘O to choose a project or select File → Offline Demo.")
        if smoke { finishSmoke(false) }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard child != nil else { return .terminateNow }
        terminating = true; pending = nil; stop(); return .terminateLater
    }
}
