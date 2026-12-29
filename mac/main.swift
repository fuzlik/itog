import Cocoa
import WebKit
import UniformTypeIdentifiers

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate,
                         WKNavigationDelegate, NSMenuItemValidation {
    private let bridge = Bridge(resources: Bundle.main.resourceURL!)
    private var window: NSWindow!
    private var web: WKWebView!
    private var launchView: PrismLaunchView?
    private var launchSound: LaunchSound?
    private var launchMonitor: Any?
    private var soundEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: "launchSound") }
        set { UserDefaults.standard.set(newValue, forKey: "launchSound") }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        UserDefaults.standard.register(defaults: ["launchSound": true])
        let saved = UserDefaults.standard.string(forKey: "theme")
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let theme = saved == "dark" || (saved != "light" && dark) ? "dark" : "light"
        let animate = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if animate, soundEnabled, let url = Bundle.main.url(forResource: "Prism", withExtension: "wav") {
            launchSound = LaunchSound(url: url)
            launchSound?.prepare()
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsAirPlayForMediaPlayback = false
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "itog")
        config.userContentController.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.theme = '\(theme)'",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: config)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        web.allowsBackForwardNavigationGestures = false
        bridge.webView = web

        let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1152, height: 800)
        let size = NSSize(width: min(1120, screen.width - 44), height: min(780, screen.height - 44))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Итог"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.minSize = NSSize(width: 540, height: 500)
        let content = NSView(frame: NSRect(origin: .zero, size: size))
        content.wantsLayer = true
        window.contentView = content
        web.frame = content.bounds
        web.autoresizingMask = [.width, .height]
        content.addSubview(web)
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("Итог")
        bridge.onTheme = { [weak self] theme in
            self?.window.appearance = NSAppearance(named: theme == "dark" ? .darkAqua : .aqua)
            let paper = PrismLaunchView.background(dark: theme == "dark")
            self?.window.backgroundColor = paper
            self?.web.underPageBackgroundColor = paper
        }
        bridge.onTheme?(theme)
        // Start WebKit before building menus or ordering the window on screen.
        loadPage()
        installMenus()
        if animate {
            let cover = PrismLaunchView(frame: content.bounds, dark: theme == "dark")
            content.addSubview(cover)
            launchView = cover
            window.animationBehavior = .none
        }
        showWindow()
        startLaunch()
    }

    // Called only on process launch. WebKit loads the actual home and its local
    // history in parallel. Reopening the window never replays the introduction.
    private func startLaunch() {
        guard let cover = launchView else { return }
        launchMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel]) {
            [weak self] event in
            guard let self, event.window === self.window else { return event }
            let covered = self.launchView?.coversWindow == true
            self.endLaunch()
            if event.type == .keyDown && event.keyCode == 53 { return nil }
            // A click before the reveal should not open a file or meeting behind the logo.
            if event.type == .leftMouseDown, covered,
               self.window.contentLayoutRect.contains(event.locationInWindow) { return nil }
            return event
        }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(motionPreferenceChanged),
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        guard let sound = launchSound else {
            runPrism(at: CACurrentMediaTime())
            return
        }

        cover.warmUp()
        Task { [weak self] in
            // Only a hung audio device should reach the watchdog. Preparation
            // runs in parallel with WebKit and never consumes the clip's timeline.
            let watchdog = Task {
                try? await Task.sleep(for: .seconds(4))
                if !Task.isCancelled { sound.stop() }
            }
            let scheduled = await sound.schedule()
            watchdog.cancel()
            self?.runPrism(at: scheduled ?? CACurrentMediaTime())
        }
    }

    private func runPrism(at start: CFTimeInterval) {
        // Esc, resizing or closing can remove the overlay while audio warms up.
        launchView?.start(at: start) { [weak self] in self?.endLaunch() }
    }

    @objc private func motionPreferenceChanged() {
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { endLaunch() }
    }

    private func endLaunch() {
        guard let cover = launchView else { return }
        launchView = nil
        if let monitor = launchMonitor { NSEvent.removeMonitor(monitor) }
        launchMonitor = nil
        NSWorkspace.shared.notificationCenter.removeObserver(self,
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        launchSound?.stop()
        launchSound = nil
        cover.removeFromSuperview()
        window.animationBehavior = .default
    }

    func windowWillStartLiveResize(_ notification: Notification) { endLaunch() }
    func windowWillMiniaturize(_ notification: Notification) { endLaunch() }
    func applicationWillResignActive(_ notification: Notification) { endLaunch() }

    private func loadPage() {
        web.loadFileURL(bridge.page, allowingReadAccessTo: bridge.page.deletingLastPathComponent())
    }

    private func showWindow() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        if window.attachedSheet == nil { window.makeFirstResponder(web) }
        NSApp.activate()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if bridge.autosaving {
            // Let the client finish writing the latest revision, including queued edits.
            let deadline = Date().addingTimeInterval(10)
            let timer = Timer(timeInterval: 0.05, repeats: true) { [weak self] timer in
                MainActor.assumeIsolated {
                    guard let self else { timer.invalidate(); return }
                    guard !self.bridge.autosaving || deadline <= Date() else { return }
                    timer.invalidate()
                    if self.bridge.autosaving || self.bridge.saveFailed || self.bridge.dirty || self.bridge.busy {
                        NSApp.reply(toApplicationShouldTerminate: false)
                        self.showWindow()
                    } else {
                        NSApp.reply(toApplicationShouldTerminate: true)
                    }
                }
            }
            RunLoop.main.add(timer, forMode: .common)
            RunLoop.main.add(timer, forMode: .modalPanel)
            return .terminateLater
        }
        guard bridge.dirty || bridge.busy else { return .terminateNow }
        showWindow()
        let alert = NSAlert()
        alert.messageText = "Завершить «Итог»?"
        if bridge.saveFailed {
            alert.informativeText = "Не удалось записать последние правки в историю. Чтобы повторить сохранение или экспортировать протокол, нажмите «Отмена»."
        } else if bridge.busy {
            alert.informativeText = "Обработка остановится. Несохранённые материалы встречи будут потеряны."
        } else {
            alert.informativeText = "Несохранённые материалы будут потеряны. Готовые протоколы останутся в истории на Mac."
        }
        alert.addButton(withTitle: "Отмена")
        alert.addButton(withTitle: "Завершить").hasDestructiveAction = true
        return alert.runModal() == .alertSecondButtonReturn ? .terminateNow : .terminateCancel
    }

    func applicationWillTerminate(_ notification: Notification) {
        endLaunch()
        bridge.stopAll()
    }

    func windowWillClose(_ notification: Notification) {
        endLaunch()
        bridge.pausePlayback()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame == true, let url = action.request.url, url.isFileURL,
              url.standardizedFileURL.path == bridge.page.standardizedFileURL.path else {
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        guard frame.isMainFrame, window.attachedSheet == nil else { return completionHandler(nil) }
        let panel = NSOpenPanel()
        panel.title = "Открыть файл встречи"
        panel.prompt = "Открыть"
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = ["wav", "mp3", "m4a", "aac", "ogg", "opus", "flac", "webm",
                                     "mp4", "mov", "mkv", "txt", "md"].compactMap { UTType(filenameExtension: $0) }
        panel.beginSheetModal(for: window) { answer in completionHandler(answer == .OK ? panel.urls : nil) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        endLaunch()
        bridge.stopAll()
        if bridge.busy || bridge.dirty {
            let alert = NSAlert()
            alert.messageText = "Окно встречи закрылось из-за ошибки"
            alert.informativeText = "Откройте исходную запись или текст заново. Сохранённые файлы остались на диске."
            alert.runModal()
        }
        loadPage()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        endLaunch()
        let alert = NSAlert()
        alert.messageText = "Не удалось открыть «Итог»"
        alert.informativeText = "Проверьте целостность приложения и повторите запуск."
        alert.addButton(withTitle: "Повторить")
        alert.addButton(withTitle: "Завершить")
        if alert.runModal() == .alertFirstButtonReturn { loadPage() } else { NSApp.terminate(nil) }
    }

    private func installMenus() {
        let main = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = main.addItem(withTitle: title, action: nil, keyEquivalent: "")
            let group = NSMenu(title: title)
            item.submenu = group
            return group
        }
        func command(_ menu: NSMenu, _ title: String, _ key: String, _ name: String) {
            let item = menu.addItem(withTitle: title, action: #selector(performCommand(_:)), keyEquivalent: key)
            item.target = self
            item.representedObject = name
        }
        let app = menu("Итог")
        app.addItem(withTitle: "О программе «Итог»", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        let sound = app.addItem(withTitle: "Звук при запуске", action: #selector(toggleLaunchSound(_:)), keyEquivalent: "")
        sound.target = self
        sound.state = soundEnabled ? .on : .off
        app.addItem(.separator())
        app.addItem(withTitle: "Скрыть «Итог»", action: #selector(NSApp.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Скрыть остальные", action: #selector(NSApp.hideOtherApplications(_:)), keyEquivalent: "h")
            .keyEquivalentModifierMask = [.option, .command]
        app.addItem(withTitle: "Показать все", action: #selector(NSApp.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Завершить «Итог»", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let file = menu("Файл")
        command(file, "Новая встреча", "n", "new")
        command(file, "Открыть файл…", "o", "open")
        command(file, "История встреч", "y", "history")
        command(file, "Сохранить протокол в TXT…", "s", "save")
        file.addItem(.separator())
        file.addItem(withTitle: "Закрыть окно", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu("Правка")
        edit.addItem(withTitle: "Отменить", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Повторить", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Вырезать", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Скопировать", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Вставить", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Выбрать всё", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let view = menu("Вид")
        command(view, "Сменить тему", "", "theme")
        view.addItem(withTitle: "На весь экран", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.control, .command]
        let windows = menu("Окно")
        windows.addItem(withTitle: "Свернуть", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Изменить масштаб", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windows.addItem(.separator())
        windows.addItem(withTitle: "Все окна на передний план", action: #selector(NSApp.arrangeInFront(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows
        command(menu("Справка"), "Как пользоваться «Итогом»", "?", "help")
        NSApp.mainMenu = main
    }

    @objc private func toggleLaunchSound(_ sender: NSMenuItem) {
        soundEnabled.toggle()
        sender.state = soundEnabled ? .on : .off
        if !soundEnabled { launchSound?.stop() }
    }

    @objc private func performCommand(_ sender: NSMenuItem) {
        guard let command = sender.representedObject as? String else { return }
        endLaunch()
        showWindow()
        bridge.send("itog-menu", command)
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        guard window.attachedSheet == nil else { return false }
        switch menuItem.representedObject as? String {
        case "open": return bridge.canOpen
        case "save": return bridge.canSave
        case "new": return !bridge.busy && !bridge.autosaving
        default: return true
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.setActivationPolicy(.regular)
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
}
