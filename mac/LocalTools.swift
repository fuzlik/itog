import Foundation

// Only the app chooses executables and arguments. Meeting content travels through
// anonymous descriptors, never through an argument list, URL or shell.
@MainActor
final class LocalTask {
    private let process = Process()
    private var timeout: DispatchWorkItem?

    func start(executable: URL, arguments: [String], input: FileHandle, limit: TimeInterval,
               fileOutput: FileHandle? = nil, progress: (([String: Any]) -> Void)? = nil,
               finished: @escaping (Data?, String?) -> Void) throws {
        let pipe = Pipe()
        process.executableURL = executable
        process.currentDirectoryURL = executable.deletingLastPathComponent()
        process.arguments = arguments
        process.standardInput = input
        if let fileOutput { process.standardOutput = fileOutput }
        else { process.standardOutput = pipe }
        process.standardError = FileHandle.nullDevice
        // Avoid user Python paths, network model resolution and diagnostic logs.
        process.environment = [
            "HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR": NSTemporaryDirectory(), "LANG": "en_US.UTF-8",
            "PYTHONDONTWRITEBYTECODE": "1", "HF_HUB_OFFLINE": "1"
        ]
        try process.run()
        let deadline = DispatchWorkItem { [weak self] in self?.stop(timedOut: true) }
        timeout = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + limit, execute: deadline)
        let child = process
        DispatchQueue.global(qos: .userInitiated).async {
            if let fileOutput {
                child.waitUntilExit()
                let data: Data? = {
                    guard child.terminationStatus == 0,
                          let count = try? fileOutput.seekToEnd(), count > 0, count <= 100 * 1024 * 1024,
                          (try? fileOutput.seek(toOffset: 0)) != nil,
                          let bytes = try? fileOutput.readToEnd(), bytes.count == count else { return nil }
                    return bytes
                }()
                DispatchQueue.main.async {
                    self.timeout?.cancel()
                    self.timeout = nil
                    finished(data, self.timedOut ? "timeout" : nil)
                }
                return
            }
            let output = pipe.fileHandleForReading
            var buffer = Data()
            var result: Data?
            let bound = progress == nil ? 16_384 : 4_194_304
            var oversized = false
            while true {
                let bytes = output.availableData
                if bytes.isEmpty { break }
                if oversized { continue }
                if buffer.count + bytes.count > bound {
                    oversized = true
                    DispatchQueue.main.async { self.stop() }
                    continue
                }
                buffer.append(bytes)
                guard let progress else { continue }
                while let newline = buffer.firstIndex(of: 10) {
                    let line = Data(buffer[..<newline])
                    buffer.removeSubrange(...newline)
                    guard let event = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { continue }
                    if event["stage"] != nil {
                        DispatchQueue.main.async { progress(event) }
                    } else { result = line }
                }
            }
            child.waitUntilExit()
            let success = !oversized && child.terminationStatus == 0
            let data = progress == nil ? buffer : result
            DispatchQueue.main.async {
                self.timeout?.cancel()
                self.timeout = nil
                finished(success ? data : nil, self.timedOut ? "timeout" : nil)
            }
        }
    }

    private var timedOut = false
    func stop(timedOut: Bool = false) {
        timeout?.cancel()
        guard process.isRunning else { return }
        self.timedOut = timedOut
        let pid = process.processIdentifier
        // If Foundation created a child group, include the audio decoder.
        if pid > 1 { kill(getpgid(pid) == pid ? -pid : pid, SIGKILL) }
    }
}

final class MediaInput {
    let id: String
    let size: Int
    let handle: FileHandle
    private(set) var received = 0

    init?(id: String, size: Int) {
        var path = (NSTemporaryDirectory() as NSString).appendingPathComponent("itog-XXXXXX").utf8CString
        let fd = path.withUnsafeMutableBufferPointer { mkstemp($0.baseAddress!) }
        guard fd >= 0 else { return nil }
        guard path.withUnsafeBufferPointer({ unlink($0.baseAddress!) }) == 0 else {
            close(fd)
            return nil
        }
        self.id = id
        self.size = size
        handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    func append(_ bytes: Data) throws {
        guard !bytes.isEmpty, bytes.count <= 512 * 1024, received + bytes.count <= size else {
            throw CocoaError(.fileReadCorruptFile)
        }
        try handle.write(contentsOf: bytes)
        received += bytes.count
    }
}

// Shortening is optional and uses the existing local installation, if present.
// No discovery via network, CLI downloads or automatic model installation.
struct LocalModel {
    let executable = URL(fileURLWithPath: "/opt/homebrew/bin/llama-completion")
    let model: URL

    init?() {
        let files = FileManager.default
        let folder = files.homeDirectoryForCurrentUser.appendingPathComponent(".ollama/models")
        let manifest = folder.appendingPathComponent("manifests/registry.ollama.ai/library/llama3.2/3b")
        guard ProcessInfo.processInfo.environment["ITOG_MODEL"] != "off",
              files.isExecutableFile(atPath: executable.path),
              let data = try? Data(contentsOf: manifest),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let layers = object["layers"] as? [[String: Any]],
              let digest = layers.first(where: { $0["mediaType"] as? String == "application/vnd.ollama.image.model" })?["digest"] as? String,
              digest.range(of: "^sha256:[a-f0-9]{64}$", options: .regularExpression) != nil else { return nil }
        model = folder.appendingPathComponent("blobs/" + digest.replacingOccurrences(of: ":", with: "-"))
        if !files.isReadableFile(atPath: model.path) { return nil }
    }

    var arguments: [String] {
        ["--offline", "--conversation", "--single-turn", "--simple-io", "--no-display-prompt", "--no-warmup",
         "--no-escape", "-f", "/dev/stdin", "--temp", "0", "-n", "256", "-c", "2048", "-m", model.path]
    }

    func prompt(_ text: String, question: Bool) -> Data {
        let line = text.replacingOccurrences(of: "<|", with: "‹|")
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return Data([
            "Ты редактор деловых сообщений. Сократи фразу в кавычках на русском языке. Удали вводные слова и повторы.",
            question ? "Оставь вопрос вопросом. Не отвечай на него." : "Сохрани тип высказывания.",
            "Сохрани исходные имена, числа, даты, отрицания и смысл. Верни одну строку без пояснений.",
            "Фраза: «" + line + "»", "Краткая версия:"
        ].joined(separator: "\n").utf8)
    }
}
