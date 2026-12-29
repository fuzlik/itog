import Cocoa
import WebKit
import UniformTypeIdentifiers

@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    typealias Reply = @MainActor (Any?, String?) -> Void
    let page: URL
    private let recognizer: URL
    private let model = LocalModel()
    private let history = HistoryStore()
    private lazy var player = MeetingPlayer(history: history) { [weak self] event in
        self?.send("itog-player", event)
    }
    private var upload: MediaInput?
    private var recognition: LocalTask?
    private var suggestion: LocalTask?
    weak var webView: WKWebView?
    private(set) var dirty = false
    private(set) var busy = false
    private(set) var autosaving = false
    private(set) var saveFailed = false
    private(set) var canOpen = false
    private(set) var canSave = false
    var onTheme: ((String) -> Void)?

    init(resources: URL) {
        page = resources.appendingPathComponent("Web/index.html")
        recognizer = resources.appendingPathComponent("Audio/transcribe")
    }

    var audioAvailable: Bool {
        FileManager.default.isExecutableFile(atPath: recognizer.path)
    }

    func pausePlayback() { player.pause() }

    func stopAll() {
        player.close()
        history.discardAudio(keeping: [])
        recognition?.stop()
        recognition = nil
        suggestion?.stop()
        suggestion = nil
        upload = nil
    }

    func send(_ event: String, _ detail: Any) {
        webView?.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent(eventName, {detail: payload}))",
            arguments: ["eventName": event, "payload": detail], in: nil, in: .page,
            completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage, replyHandler reply: @escaping Reply) {
        guard message.frameInfo.isMainFrame, message.webView === webView,
              let url = message.frameInfo.request.url, url.isFileURL,
              url.standardizedFileURL.path == page.standardizedFileURL.path,
              let args = message.body as? [String: Any]
        else { return reply(nil, "invalid") }
        perform(args, reply: reply)
    }

    func perform(_ args: [String: Any], reply: @escaping Reply) {
        guard let action = args["action"] as? String else { return reply(nil, "invalid") }
        switch action {
        case "info":
            let theme: Any = UserDefaults.standard.object(forKey: "theme") ?? NSNull()
            reply(["audio": audioAvailable, "ai": model != nil, "theme": theme], nil)
        case "state":
            dirty = args["dirty"] as? Bool ?? dirty
            busy = args["busy"] as? Bool ?? busy
            autosaving = args["autosaving"] as? Bool ?? autosaving
            saveFailed = args["saveFailed"] as? Bool ?? saveFailed
            canOpen = args["canOpen"] as? Bool ?? canOpen
            canSave = args["canSave"] as? Bool ?? canSave
            reply(true, nil)
        case "historyList", "historySave", "historyLoad", "historyDelete":
            history.request(action, args, reply)
        case "discardAudio":
            guard let keep = args["keep"] as? [String] else { return reply(nil, "invalid") }
            history.discardAudio(keeping: Set(keep))
            reply(true, nil)
        case "playback":
            guard let id = args["id"] as? String, let op = args["op"] as? String else {
                return reply(nil, "invalid")
            }
            player.command(id: id, op: op, seconds: args["seconds"] as? Double) { success in
                if success { reply(true, nil) } else { reply(nil, "unavailable") }
            }
        case "theme":
            guard let theme = args["theme"] as? String, ["dark", "light"].contains(theme) else {
                return reply(nil, "invalid")
            }
            UserDefaults.standard.set(theme, forKey: "theme")
            onTheme?(theme)
            reply(true, nil)
        case "copy":
            guard let text = args["text"] as? String else { return reply(nil, "invalid") }
            let board = NSPasteboard.general
            board.clearContents()
            if board.setString(text, forType: .string) { reply(true, nil) }
            else { reply(nil, "failed") }
        case "paste":
            reply(NSPasteboard.general.string(forType: .string) ?? "", nil)
        case "save":
            guard let name = args["name"] as? String, let text = args["text"] as? String,
                  !text.isEmpty, let window = webView?.window, window.attachedSheet == nil
            else { return reply(nil, "invalid") }
            let panel = NSSavePanel()
            panel.title = "Сохранить протокол"
            panel.prompt = "Сохранить"
            panel.allowedContentTypes = [.plainText]
            panel.canCreateDirectories = true
            panel.nameFieldStringValue = (name as NSString).lastPathComponent
            panel.beginSheetModal(for: window) { answer in
                guard answer == .OK, let url = panel.url else { return reply(false, nil) }
                do {
                    try text.write(to: url, atomically: true, encoding: .utf8)
                    reply(true, nil)
                } catch { reply(nil, "storage") }
            }
        case "suggest":
            guard let text = args["text"] as? String, !text.isEmpty, text.utf16.count <= 1000,
                  let kind = args["kind"] as? String, ["task","question","decision"].contains(kind)
            else { return reply(nil, "invalid") }
            shorten(text, question: kind == "question" || text.hasSuffix("?"), reply)
        case "begin", "chunk", "transcribe", "attach", "cancel":
            guard let id = args["id"] as? String, !id.isEmpty, id.count < 128 else { return reply(nil, "invalid") }
            audio(action, id, args, reply)
        default:
            reply(nil, "invalid")
        }
    }

    private func audio(_ action: String, _ id: String, _ args: [String: Any], _ reply: @escaping Reply) {
        if action == "begin" {
            guard audioAvailable else { return reply(nil, "unavailable") }
            guard upload == nil else { return reply(nil, "busy") }
            guard let size = args["size"] as? Int, size > 0 else { return reply(nil, "invalid") }
            guard size <= 1_073_741_824 else { return reply(nil, "large") }
            guard let file = MediaInput(id: id, size: size) else { return reply(nil, "storage") }
            upload = file
            return reply(true, nil)
        }
        if action == "cancel" {
            if upload?.id == id {
                recognition?.stop()
                recognition = nil
                upload = nil
            }
            return reply(true, nil)
        }
        guard let file = upload, file.id == id, recognition == nil else { return reply(nil, "invalid") }
        do {
            if action == "chunk" {
                guard let encoded = args["data"] as? String, encoded.utf8.count <= 700_000,
                      let bytes = Data(base64Encoded: encoded) else {
                    upload = nil
                    return reply(nil, "invalid")
                }
                try file.append(bytes)
                return reply(true, nil)
            }
            guard file.received == file.size else {
                upload = nil
                return reply(nil, "invalid")
            }
            if action == "attach" {
                return archive(file, transcript: nil, reply)
            }
            try file.handle.seek(toOffset: 0)
            let task = LocalTask()
            recognition = task
            send("itog-progress", ["id": id, "stage": "decode", "percent": 0])
            try task.start(executable: recognizer, arguments: [], input: file.handle, limit: 3 * 3600,
                           progress: { [weak self] event in
                guard let self, self.recognition === task, event["stage"] as? String == "recognize",
                      let value = event["percent"] as? Int else { return }
                self.send("itog-progress", ["id": id, "stage": "recognize", "percent": value])
            }) { [weak self] data, error in
                guard let self, self.recognition === task else { return reply(nil, "cancelled") }
                self.recognition = nil
                self.upload = nil
                guard let data, let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
                else { return reply(nil, error ?? "failed") }
                if let code = result["error"] as? String { return reply(nil, code) }
                guard let text = result["text"] as? String, !text.isEmpty,
                      let duration = result["duration"] as? Double, duration > 0
                else { return reply(nil, "failed") }
                self.archive(file, transcript: ["text": text, "duration": duration], reply)
            }
        } catch {
            recognition = nil
            upload = nil
            reply(nil, action == "transcribe" ? "unavailable" : "storage")
        }
    }

    private func archive(_ file: MediaInput, transcript: [String: Any]?, _ reply: @escaping Reply) {
        let task = LocalTask()
        recognition = task
        upload = file
        send("itog-progress", ["id": file.id, "stage": "archive", "percent": 0])
        let finish: (Data?, Double, String?) -> Void = { [weak self] data, duration, error in
            guard let self, self.recognition === task else { return reply(nil, "cancelled") }
            self.recognition = nil
            self.upload = nil
            guard let data else {
                // Preserve a successful transcript even when the audio cannot be archived.
                if let transcript { return reply(transcript, nil) }
                return reply(nil, error ?? "failed")
            }
            let key = UUID().uuidString.lowercased()
            self.history.stageAudio(id: key, data: data)
            var result = transcript ?? [:]
            result["audioId"] = key
            result["duration"] = duration
            reply(result, nil)
        }
        do {
            try AudioArchive.encode(file.handle, encoder: recognizer.deletingLastPathComponent()
                .appendingPathComponent("bin/ffmpeg"), task: task, completion: finish)
        } catch { finish(nil, 0, "storage") }
    }

    private func shorten(_ text: String, question: Bool, _ reply: @escaping Reply) {
        guard let model else { return reply(nil, "unavailable") }
        guard suggestion == nil else { return reply(nil, "busy") }
        let task = LocalTask()
        let pipe = Pipe()
        suggestion = task
        do {
            try pipe.fileHandleForWriting.write(contentsOf: model.prompt(text, question: question))
            try pipe.fileHandleForWriting.close()
            try task.start(executable: model.executable, arguments: model.arguments,
                           input: pipe.fileHandleForReading, limit: 25) { [weak self] data, error in
                self?.suggestion = nil
                guard let data, let raw = String(data: data, encoding: .utf8) else { return reply(nil, error ?? "failed") }
                reply(raw, nil)
            }
        } catch {
            if suggestion === task { task.stop() }
            suggestion = nil
            reply(nil, "unavailable")
        }
    }
}
