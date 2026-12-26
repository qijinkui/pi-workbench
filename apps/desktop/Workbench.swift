import AppKit
import WebKit

/// 只托管本应用启动的回环服务。目录选择、进程和临时访问凭证由原生窗口持有，
/// 页面不能提交路径、传递启动参数、读取凭证或把窗口导航到另一个供应商页面。
@main @MainActor
final class Workbench: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private let smoke = CommandLine.arguments.contains("--smoke-test")
    private var window: NSWindow!
    private var view: WKWebView?
    private var child: Process?
    private var pipe: Pipe?
    private var address: URL?
    private var pending: [String]?
    private var terminating = false
    private var smokeStatus: Int32 = 1
    private var ready = Data()
    private let status = NSTextField(labelWithString: "正在启动 Pi Workbench…")

    /// 自检只运行离线演示且不展示、激活窗口；结果码由真实 WebKit 收到完整回复和子进程回收共同决定。
    static func main() {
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
        if !smoke {
            configureMenu()
            window.makeKeyAndOrderFront(nil)
        } else {
            // WebKit 即使没有对外展示也需要实际的内容视图尺寸。
            DispatchQueue.main.asyncAfter(deadline: .now() + 28) { [weak self] in self?.finishSmoke(false) }
        }
        start(["--demo"])
    }

    private func configureMenu() {
        let bar = NSMenu()
        func menu(_ name: String) -> NSMenu {
            let item = NSMenuItem(); bar.addItem(item)
            let result = NSMenu(title: name); item.submenu = result; return result
        }
        let app = menu("Pi Workbench")
        app.addItem(withTitle: "关于 Pi Workbench", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "退出 Pi Workbench", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let file = menu("文件")
        file.addItem(withTitle: "打开项目…", action: #selector(choose), keyEquivalent: "o").target = self
        file.addItem(withTitle: "离线演示", action: #selector(demo), keyEquivalent: "").target = self
        file.addItem(withTitle: "重新载入", action: #selector(refresh), keyEquivalent: "r").target = self
        file.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu("编辑")
        for (name, command, key) in [("撤销","undo:","z"),("重做","redo:","Z"),("剪切","cut:","x"),("拷贝","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle: name, action: NSSelectorFromString(command), keyEquivalent: key)
        }
        NSApp.mainMenu = bar
    }

    /// 每次打开重新选择信任范围，不从上一次项目继承工具、指令或历史权限。取消面板不影响旧进程。
    @objc private func choose() {
        guard !smoke, pending == nil, !terminating, window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true; panel.canChooseFiles = false; panel.allowsMultipleSelection = true
        panel.message = "只选择可信目录。模型、授权与会话沿用本机 Pi 配置。"
        let flags = [("--history", "显示 Pi 历史（续聊会派生副本）"), ("--tools", "启用逐次审批的编码工具（非沙箱）"),
                     ("--resources", "加载技能及项目指令，内容可发给模型"), ("--worktrees", "包含这些仓库的全部已检出工作树"),
                     ("--terminal", "启用本地终端（逐次审批，非交互 Bash）")]
        let boxes = flags.map { NSButton(checkboxWithTitle: $0.1, target: nil, action: nil) }
        let stack = NSStackView(views: boxes); stack.orientation = .vertical; stack.alignment = .leading
        stack.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
        stack.frame.size = stack.fittingSize; panel.accessoryView = stack; panel.isAccessoryViewDisclosed = true
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, !panel.urls.isEmpty else { return }
            let options = zip(flags, boxes).compactMap { $1.state == .on ? $0.0 : nil }
            self?.replace(panel.urls.flatMap { ["--workspace", $0.path] } + options)
        }
    }
    @objc private func demo() { replace(["--demo"]) }
    @objc private func refresh() { view?.reload() }

    /// 切换工作区必须等旧进程退出。避免两份写入者在清理期间同时对同一项目运行。
    private func replace(_ arguments: [String]) {
        guard !terminating, pending == nil else { return }
        guard child != nil else { start(arguments); return }
        let alert = NSAlert()
        alert.messageText = "切换工作区？"
        alert.informativeText = "将停止当前任务，关闭临时会话视图并丢弃未发送的草稿。已写入磁盘的变更不会回滚。"
        alert.addButton(withTitle: "切换"); alert.addButton(withTitle: "取消")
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
        ready = Data(); status.stringValue = "正在启动 Pi Workbench…"; status.isHidden = false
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
        guard message.webView === view, message.frameInfo.isMainFrame, message.frameInfo.request.url == address,
              message.name == "openWorkspace", message.body as? String == "choose" else { return }
        choose()
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if webView === view, let url = action.request.url, url == address, action.targetFrame?.isMainFrame == true {
            decisionHandler(.allow); return
        }
        decisionHandler(.cancel)
        if !smoke, webView === view, action.navigationType == .linkActivated, let url = action.request.url,
           ["http", "https"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard !smoke, webView === view, frame.isMainFrame, frame.request.url == address else { completionHandler(nil); return }
        let panel = NSOpenPanel(); panel.allowsMultipleSelection = false; panel.canChooseDirectories = false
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

    /// 真实 WebKit 自测：输入合成消息并等待完整回复、审批入口和停止状态复位，不把 HTTP 成功当作界面成功。
    private func probe(_ web: WKWebView) {
        let code = """
        (()=>{const q=s=>document.querySelector(s), input=q('#prompt');
        if(!input || !q('.open-project') || !q('.brand')?.innerText.includes('离线演示'))return 'loading';
        if(document.cookie.includes('pw_session='))return 'unsafe';
        if(!window.pwSmoke){window.pwSmoke=true;
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'desktop-smoke');
          input.dispatchEvent(new Event('input',{bubbles:true}));return 'typed'}
        if(!window.pwSent && input.value==='desktop-smoke' && !q('.send').disabled){window.pwSent=true;q('.send').click();return 'sent'}
        return q('.question')?.innerText==='desktop-smoke' && q('.answer')?.innerText.includes('启动真实 Pi 服务') && q('.permission') && q('[aria-label="发送"]')?'ok':'waiting'})()
        """
        web.evaluateJavaScript(code) { [weak self, weak web] value, error in
            guard let self, let web, self.view === web else { return }
            if error != nil || value as? String == "unsafe" { self.finishSmoke(false); return }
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
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "openWorkspace")
        view?.stopLoading(); view?.removeFromSuperview(); view = nil; address = nil
    }
    /// 关闭管道让 Node 停止接单并取消运行。只对仍绑定的同一子进程设置退出上限，不匹配端口或进程名杀进程。
    private func stop() {
        discardView(); status.isHidden = false; status.stringValue = "正在关闭工作区…"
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
        status.isHidden = false; status.stringValue = "无法启动服务。请检查 Pi 配置，按 ⌘O 重新选择项目或从「文件」打开离线演示。"
        if smoke { finishSmoke(false) }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard child != nil else { return .terminateNow }
        terminating = true; pending = nil; stop(); return .terminateLater
    }
}
