import Foundation
import SQLite3

@MainActor
@main struct HistoryStoreTests {
    typealias Record = [String: Any]
    static let store = HistoryStore()
    static let id = "8b5d340c-a659-4c51-a190-d454dfe2192a"
    static let other = "7f81d506-c523-4e50-ba44-ab46a4369687"
    static let first = ["id": id, "title": "Запуск беты", "date": "2026-03-12",
                        "preview": "Саша подготовит письмо в 17:00", "payload": #"{"version":1,"rows":[]}"#]
    static let second = ["id": other, "title": "Встреча '); DELETE FROM meetings; --",
                         "date": "", "preview": "Первая\u{0}строка\nвторая", "payload": #"{"version":1,"rows":[{}]}"#]
    static let edited = first.merging([
        "title": "Письмо с приглашением",
        "payload": {
            let input = String(repeating: "я", count: 100_000)
            let json: Record = ["version": 1, "input": ["materials": [input]],
                                "rows": [["text": "Исправлено", "sources": [["text": input]]]]]
            return String(decoding: try! JSONSerialization.data(withJSONObject: json, options: .sortedKeys), as: UTF8.self)
        }()
    ]) { _, new in new }

    static func send(_ action: String, _ args: Record = [:], error: String? = nil) async -> Any? {
        await withCheckedContinuation { result in
            store.request(action, args) { value, code in
                precondition(code == error && (value == nil) == (error != nil),
                             "\(action) returned \(code ?? "success"), expected \(error ?? "success")")
                result.resume(returning: value)
            }
        }
    }

    static func check(_ condition: Bool, _ label: String) {
        precondition(condition, label)
    }

    static let clip = "cf650625-8710-463a-b9b5-eefd35f28b97"
    static let another = "224ff227-daa6-4b6f-8137-884fa25edea4"
    static let replacement = "6a70cd14-6c8c-4365-beeb-76b55be393c1"
    static let bytes = Data(repeating: 0x55, count: ProcessInfo.processInfo.environment["ITOG_TEST_BIG_AUDIO"] == "1"
                           ? 100 * 1024 * 1024 : 256 * 1024)
    static let otherBytes = Data([0, 0x04, 0x22, 0xF5])

    static func audio(_ id: String) async -> Data? {
        await withCheckedContinuation { result in
            store.loadAudio(id: id) { result.resume(returning: $0) }
        }
    }

    static func recording(_ record: [String: String], _ ids: [String?], seconds: Double = 10.544) -> [String: String] {
        let tracks: [Any] = ids.map { id in
            guard let id else { return NSNull() }
            return ["id": id, "duration": seconds]
        }
        let json: Record = ["version": 1, "input": ["materials": ids.map { _ in "Вымышленная расшифровка" }],
                            "rows": [], "recordingNames": ids.map { _ in "../исходник.m4a" }, "audio": tracks]
        var saved = record
        saved["payload"] = String(decoding: try! JSONSerialization.data(withJSONObject: json, options: .sortedKeys),
                                  as: UTF8.self)
        return saved
    }

    static func execute(_ path: URL, sql: String) {
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        check(sqlite3_open(path.path, &db) == SQLITE_OK, "Open temporary SQLite fixture")
        check(sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK, "Write temporary SQLite fixture")
    }

    static func saveAudio(_ db: URL) async throws {
        let files = FileManager.default
        try files.createDirectory(at: db.deletingLastPathComponent(), withIntermediateDirectories: false,
                                  attributes: [.posixPermissions: 0o700])
        execute(db, sql: """
            CREATE TABLE meetings (
                id TEXT NOT NULL PRIMARY KEY COLLATE NOCASE,
                title TEXT NOT NULL, meeting_date TEXT NOT NULL, preview TEXT NOT NULL,
                payload TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
            );
            CREATE INDEX recent ON meetings(updated_at DESC);
            INSERT INTO meetings VALUES ('\(id)', 'Старая встреча', '', '', '{"version":1,"rows":[]}', 1234, 5678);
            PRAGMA user_version = 1;
            """)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: db.path)
        check(await send("historyLoad", ["id": id]) as? String == first["payload"], "Version 1 protocol")
        let list = await send("historyList") as! [Record]
        check(list.first?["updatedAt"] as? Int64 == 5678, "Migration preserves timestamps")
        store.stageAudio(id: clip.uppercased(), data: bytes)
        store.stageAudio(id: another, data: otherBytes)
        store.discardAudio(keeping: [clip])
        check(await audio(clip) == bytes, "Staged bytes available before saving")
        check(await audio(another) == nil, "Discard only unneeded staging")
        store.stageAudio(id: another, data: Data(count: 100 * 1024 * 1024 + 1))
        check(await audio(another) == nil, "Oversize staging is refused")
        store.stageAudio(id: another, data: otherBytes)
        let saved = await send("historySave", recording(first, [nil, clip])) as! Record
        check(saved["createdAt"] as? Int64 == 1234, "Add recording to old meeting")
        _ = await send("historySave", recording(second, [another]))
        store.discardAudio(keeping: [])
        check(await audio(clip) == bytes, "Committed bytes survive discard")
        check(await audio(another) == otherBytes, "Second meeting stored independently")

        execute(db, sql: """
            CREATE TRIGGER block_insert BEFORE INSERT ON meeting_audio BEGIN SELECT RAISE(ABORT,'insert'); END;
            CREATE TRIGGER block_update BEFORE UPDATE ON meeting_audio BEGIN SELECT RAISE(ABORT,'update'); END;
            CREATE TRIGGER block_delete BEFORE DELETE ON meeting_audio BEGIN SELECT RAISE(ABORT,'delete'); END;
            """)
        _ = await send("historySave", recording(edited, [nil, clip]))
        execute(db, sql: "DROP TRIGGER block_delete; DROP TRIGGER block_update;")
        store.stageAudio(id: replacement, data: Data([1, 2, 3]))
        let proposed = recording(first, [replacement])
        _ = await send("historySave", proposed, error: "storage")
        check(await audio(replacement) == Data([1, 2, 3]), "Failed save retains staging for retry")
        execute(db, sql: "DROP TRIGGER block_insert;")
        check(await audio(clip) == bytes, "Failed replacement preserves original audio")
        print("PASS version 1 migration, staging, \(bytes.count) bytes, text-only edits and atomic rollback")
    }

    static func reopenAudio() async {
        let previous = recording(edited, [nil, clip])
        check(await send("historyLoad", ["id": id]) as? String == previous["payload"], "Preserve meeting after failure")
        check(await audio(clip.uppercased()) == bytes, "Audio survives restart")
        check(await audio(replacement) == nil, "Uncommitted bytes stay off disk")
        _ = await send("historySave", recording(first, [another.uppercased()]), error: "invalid")
        _ = await send("historySave", recording(first, [replacement]), error: "missing")
        _ = await send("historySave", recording(first, [clip, clip]), error: "invalid")
        _ = await send("historySave", recording(first, [clip], seconds: 0), error: "invalid")
        _ = await send("historySave", recording(first, ["../file"]), error: "invalid")
        check(await send("historyLoad", ["id": id]) as? String == previous["payload"], "Rejected saves leave text intact")
        store.stageAudio(id: replacement, data: Data([1, 2, 3]))
        _ = await send("historySave", recording(first, [clip, replacement]))
        check(await audio(clip) == bytes, "Keep existing clip when adding a second")
        _ = await send("historySave", recording(first, [replacement]))
        check(await audio(clip) == nil, "Remove only displaced clip")
        check(await audio(replacement) == Data([1, 2, 3]), "Keep replacement")
        _ = await send("historyDelete", ["id": id])
        check(await audio(replacement) == nil, "Cascade meeting deletion")
        check(await audio(another) == otherBytes, "Other meeting unaffected by deletion")
        _ = await send("historySave", second)
        check(await audio(another) == nil, "Text-only replacement removes the recording")
        print("PASS audio restart, owner isolation, rejection, replacement, two clips and cascade deletion")
    }

    static func main() async throws {
        let files = FileManager.default
        let build = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
        let root = build.appendingPathComponent("Встречи для теста")
        precondition(build.lastPathComponent.hasPrefix("itog-history.") &&
                     ProcessInfo.processInfo.environment["ITOG_HISTORY_DIR"] == root.path)
        let db = root.appendingPathComponent("history.sqlite3")
        if CommandLine.arguments.last == "save-audio" {
            try await saveAudio(db)
            return
        }
        if CommandLine.arguments.last == "reopen-audio" {
            defer { try? files.removeItem(at: root) }
            await reopenAudio()
            return
        }
        if CommandLine.arguments.last == "save" {
            check(!files.fileExists(atPath: root.path), "Fresh test directory expected")
            check((await send("historyList") as? [Record])?.isEmpty == true, "Empty history")
            let directoryMode = try files.attributesOfItem(atPath: root.path)[.posixPermissions] as? Int
            let fileMode = try files.attributesOfItem(atPath: db.path)[.posixPermissions] as? Int
            check(directoryMode == 0o700 && fileMode == 0o600, "Private storage")
            let saved = await send("historySave", first) as! Record
            check(saved["id"] as? String == id && saved["date"] as? String == first["date"], "Save")
            let duplicate = await send("historySave", second) as! Record
            check(duplicate["preview"] as? String == second["preview"], "Unicode and NUL")
            let changed = await send("historySave", edited) as! Record
            check(changed["createdAt"] as? Int64 == saved["createdAt"] as? Int64, "Preserve creation date")
            check((changed["updatedAt"] as! Int64) > (duplicate["updatedAt"] as! Int64), "Update time")
            for (key, value) in [("date", "2026-02-29"), ("date", "12.03.2026"), ("id", "../sample"),
                                 ("id", id + "\u{0}suffix"), ("payload", "{"), ("payload", #"{"version":2}"#)] {
                var invalid = first
                invalid[key] = value
                _ = await send("historySave", invalid, error: "invalid")
            }
            var large = first
            large["payload"] = String(repeating: "a", count: 64 * 1024 * 1024 + 1)
            _ = await send("historySave", large, error: "large")
            print("PASS save, update, permissions, validation and size limit")
            return
        }

        precondition(CommandLine.arguments.last == "reopen")
        defer { try? files.removeItem(at: root) }
        let list = await send("historyList") as! [Record]
        check(list.map { $0["id"] as? String } == [id, other], "Newest first, one record per meeting")
        check(list[0]["title"] as? String == edited["title"] && list[1]["title"] as? String == second["title"],
              "Summary text")
        check(list.allSatisfy { $0["payload"] == nil && $0.count == 6 }, "Summaries only")
        check(await send("historyLoad", ["id": id]) as? String == edited["payload"], "Last valid revision")
        check(await send("historyLoad", ["id": other.uppercased()]) as? String == second["payload"], "UUID lookup")
        for _ in 1...2 {
            check(await send("historyDelete", ["id": id]) as? Bool == true, "Idempotent deletion")
        }
        _ = await send("historyLoad", ["id": id], error: "missing")
        check((await send("historyList") as? [Record])?.count == 1, "Other meetings preserved")
        await withCheckedContinuation { done in
            let store = HistoryStore()
            var replies = 0
            for record in [first, edited] {
                store.request("historySave", record) { _, error in
                    precondition(error == nil)
                    replies += 1
                }
            }
            store.request("historyLoad", ["id": id]) { value, error in
                check(replies == 2 && error == nil && value as? String == edited["payload"], "Serial requests")
                done.resume()
            }
        }
        print("PASS process restart, ordered summaries, 100000 characters with quotes, deletion and queued edits")

        let broken = Data("corrupt test database".utf8)
        try broken.write(to: db)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: db.path)
        _ = await send("historyList", error: "storage")
        _ = await send("historySave", first, error: "storage")
        check(try Data(contentsOf: db) == broken, "Never overwrite damaged history")
        let target = root.appendingPathComponent("other-file")
        try files.moveItem(at: db, to: target)
        try files.createSymbolicLink(at: db, withDestinationURL: target)
        _ = await send("historySave", first, error: "storage")
        check(try Data(contentsOf: target) == broken, "Do not follow symlinks")
        print("PASS storage failures leave existing data intact")
    }
}
