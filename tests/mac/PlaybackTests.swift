import Foundation
import AVFoundation

// The two phases run in separate processes. Never touch the real history or
// alter the Mac's output volume, even if a developer runs this test manually.
@MainActor @main
struct PlaybackTests {
    typealias Object = [String: Any]
    static let id = "619cb006-e532-4299-9049-20dd2c29935e"

    static func send(_ bridge: Bridge, _ message: Object) async -> Any {
        await withCheckedContinuation { result in
            bridge.perform(message) { value, error in
                guard let value, error == nil else {
                    fatalError("\(message["action"] ?? "?") failed: \(error ?? "no response")")
                }
                result.resume(returning: value)
            }
        }
    }

    static func upload(_ bridge: Bridge, _ action: String) async throws -> Object {
        let data = try Data(contentsOf: URL(fileURLWithPath: "test.m4a"))
        let key = UUID().uuidString
        _ = await send(bridge, ["action":"begin", "id":key, "size":data.count])
        for offset in stride(from: 0, to: data.count, by: 32768) {
            let part = data[offset..<min(offset + 32768, data.count)]
            _ = await send(bridge, ["action":"chunk", "id":key, "data":part.base64EncodedString()])
        }
        let result = await send(bridge, ["action":action, "id":key]) as! Object
        precondition(result["audioId"] is String, "No audio archived")
        let original = try AVAudioPlayer(contentsOf: URL(fileURLWithPath: "test.m4a"))
        precondition(abs((result["duration"] as! Double) - original.duration) < 0.1)
        return result
    }

    static func main() async throws {
        precondition(ProcessInfo.processInfo.environment["ITOG_HISTORY_DIR"]?.hasSuffix("/history") == true)
        let bridge = Bridge(resources: URL(fileURLWithPath: CommandLine.arguments[1]))
        if CommandLine.arguments[2] == "save" {
            let first = try await upload(bridge, "transcribe")
            let text = first["text"] as! String
            for phrase in ["в пятницу", "Анна подготовит", "завтра", "Кто проверит макет"] {
                precondition(text.contains(phrase), "Missing transcript phrase")
            }
            let second = try await upload(bridge, "attach")
            precondition(second["text"] == nil)
            let refs: [Object] = [first, second].map { ["id":$0["audioId"]!, "duration":$0["duration"]!] }
            let payload: Object = ["version":1, "title":"Тест", "recordingNames":["test.m4a", "copy.m4a"],
                "input":["materials":[text, text]], "rows":[], "audio":refs]
            let json = try JSONSerialization.data(withJSONObject: payload)
            _ = await send(bridge, ["action":"historySave", "id":id, "title":"Тест", "date":"",
                "preview":"", "payload":String(decoding: json, as: UTF8.self)])
            print("GigaAM, attach and atomic history save passed.")
            return
        }
        precondition(!FileManager.default.fileExists(atPath: "test.m4a"))
        let json = await send(bridge, ["action":"historyLoad", "id":id]) as! String
        let payload = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! Object
        let ids = (payload["audio"] as! [Object]).map { $0["id"] as! String }
        precondition(ids.count == 2 && ids[0] != ids[1])
        var events: [Object] = []
        let player = MeetingPlayer(history: HistoryStore(), volume: 0) { events.append($0) }
        func command(_ index: Int, _ op: String, _ seconds: Double? = nil, succeeds: Bool = true) async {
            let success = await withCheckedContinuation { result in
                player.command(id: ids[index], op: op, seconds: seconds) { result.resume(returning: $0) }
            }
            precondition(success == succeeds, "Unexpected playback result for \(op)")
        }
        func position() -> Double { events.last!["position"] as! Double }
        await command(0, "seek", 5)
        precondition(abs(position() - 5) < 0.1)
        await command(0, "play")
        precondition(events.last?["playing"] as? Bool == true)
        try await Task.sleep(nanoseconds: 700_000_000)
        await command(0, "pause")
        let paused = position()
        precondition(paused > 5.2 && events.last?["playing"] as? Bool == false)
        await command(1, "play", 2)
        precondition(abs(position() - 2) < 0.2 && events.last?["id"] as? String == ids[1])
        await command(0, "play", paused)
        precondition(abs(position() - paused) < 0.2)
        player.close()
        _ = await send(bridge, ["action":"historyDelete", "id":id])
        await command(0, "play", succeeds: false)
        await command(1, "play", succeeds: false)
        print("Reopen without source, seek 5s → pause at \(paused)s, switch, resume and deletion passed.")
    }
}
