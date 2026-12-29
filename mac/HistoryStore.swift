import Foundation
import SQLite3

private enum HistoryFailure: String, Error {
    case invalid, large, missing, storage
}

private let audioLimit = 100 * 1024 * 1024

private func uuidKey(_ id: String) -> String? {
    guard id.utf8.count == 36, UUID(uuidString: id) != nil else { return nil }
    return id.lowercased()
}

private struct HistoryDocument: Decodable {
    struct Input: Decodable { let materials: [String] }
    struct Audio: Decodable { let id: String; let duration: Double }
    let version: Int
    let input: Input?
    let audio: [Audio?]?

    func audioIDs() throws -> Set<String> {
        guard let audio else { return [] } // Protocols created before audio storage.
        guard (1...2).contains(audio.count), audio.count == input?.materials.count
        else { throw HistoryFailure.invalid }
        var ids = Set<String>()
        for case let track? in audio {
            guard let key = uuidKey(track.id), track.duration.isFinite, track.duration > 0,
                  ids.insert(key).inserted else { throw HistoryFailure.invalid }
        }
        return ids
    }
}

// All access to staged bytes, including removal after COMMIT, is confined to the serial queue.
final class HistoryStore: @unchecked Sendable {
    // All WebKit requests, including reads immediately after a save, execute in submission order.
    private static let queue = DispatchQueue(label: "itog.history", qos: .userInitiated)
    private let override = ProcessInfo.processInfo.environment["ITOG_HISTORY_DIR"]
    private var staged: [String: Data] = [:]

    @MainActor
    func stageAudio(id: String, data: Data) {
        guard let key = uuidKey(id), !data.isEmpty, data.count <= audioLimit else { return }
        Self.queue.async { self.staged[key] = data }
    }

    @MainActor
    func discardAudio(keeping: Set<String>) {
        let keys = Set(keeping.compactMap(uuidKey))
        Self.queue.async { self.staged = self.staged.filter { keys.contains($0.key) } }
    }

    @MainActor
    func loadAudio(id: String, completion: @escaping @MainActor (Data?) -> Void) {
        guard let key = uuidKey(id) else { return completion(nil) }
        Self.queue.async {
            let data = self.staged[key] ?? (try? HistoryDatabase(at: self.databasePath()).audio(key))
            DispatchQueue.main.async { completion(data) }
        }
    }

    @MainActor
    func request(_ action: String, _ args: [String: Any], _ reply: @escaping @MainActor (Any?, String?) -> Void) {
        guard let args = args as? [String: String] else { return reply(nil, "invalid") }
        Self.queue.async {
            do {
                let result = try self.perform(action, args)
                DispatchQueue.main.async { reply(result, nil) }
            } catch {
                let code = (error as? HistoryFailure ?? .storage).rawValue
                DispatchQueue.main.async { reply(nil, code) }
            }
        }
    }

    private func perform(_ action: String, _ args: [String: String]) throws -> any Sendable {
        if action == "historyList" {
            return try HistoryDatabase(at: databasePath()).list()
        }
        guard let id = args["id"], uuidKey(id) != nil
        else { throw HistoryFailure.invalid }
        switch action {
        case "historySave":
            guard let title = args["title"], let date = args["date"],
                  let preview = args["preview"], let payload = args["payload"]
            else { throw HistoryFailure.invalid }
            guard title.utf8.count <= 8192, preview.utf8.count <= 32768, payload.utf8.count <= 64 * 1024 * 1024
            else { throw HistoryFailure.large }
            guard validDate(date),
                  let document = try? JSONDecoder().decode(HistoryDocument.self, from: Data(payload.utf8)),
                  document.version == 1
            else { throw HistoryFailure.invalid }
            let audio = try document.audioIDs()
            let saved = try HistoryDatabase(at: databasePath()).save(
                id, title, date, preview, payload, audio: audio, staged: staged)
            for key in audio { staged.removeValue(forKey: key) }
            return saved
        case "historyLoad":
            return try HistoryDatabase(at: databasePath()).load(id)
        case "historyDelete":
            try HistoryDatabase(at: databasePath()).delete(id)
            return true
        default:
            throw HistoryFailure.invalid
        }
    }

    private func validDate(_ value: String) -> Bool {
        if value.isEmpty { return true }
        guard value.utf8.count == 10 else { return false }
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(secondsFromGMT: 0)
        format.dateFormat = "yyyy-MM-dd"
        guard let date = format.date(from: value) else { return false }
        return format.string(from: date) == value
    }

    private func databasePath() throws -> String {
        let files = FileManager.default
        let directory: URL
        if let override {
            // Invalid test locations must never redirect writes into the user's history.
            guard override.hasPrefix("/"), override != "/" else { throw HistoryFailure.storage }
            directory = URL(fileURLWithPath: override, isDirectory: true)
        } else {
            guard let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            else { throw HistoryFailure.storage }
            directory = support.appendingPathComponent("Итог", isDirectory: true)
        }
        try files.createDirectory(at: directory, withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        let folder = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard folder >= 0 else { throw HistoryFailure.storage }
        defer { close(folder) }
        var info = stat()
        guard fstat(folder, &info) == 0, info.st_uid == geteuid(), info.st_mode & 0o077 == 0
        else { throw HistoryFailure.storage }
        let name = "history.sqlite3"
        let file = openat(folder, name, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0o600)
        guard file >= 0 else { throw HistoryFailure.storage }
        defer { close(file) }
        guard fstat(file, &info) == 0, info.st_uid == geteuid(), info.st_nlink == 1,
              info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o077 == 0
        else { throw HistoryFailure.storage }
        // URL.resolvingSymlinksInPath() can reintroduce /var, which is a symlink on macOS.
        // Use the canonical path of the open file so SQLite can enforce NOFOLLOW.
        var path = [UInt8](repeating: 0, count: Int(MAXPATHLEN))
        guard fcntl(file, F_GETPATH, &path) == 0,
              let canonical = String(bytes: path.prefix { $0 != 0 }, encoding: .utf8)
        else { throw HistoryFailure.storage }
        return canonical
    }
}

private final class HistoryDatabase {
    private let db: OpaquePointer
    private let summary = "id, title, meeting_date, preview, created_at, updated_at"

    init(at path: String) throws {
        var handle: OpaquePointer?
        guard sqlite3_open_v2(path, &handle, SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW, nil) == SQLITE_OK,
              let handle else {
            sqlite3_close(handle)
            throw HistoryFailure.storage
        }
        db = handle
        sqlite3_busy_timeout(db, 2500)
        try execute("""
            PRAGMA trusted_schema = OFF;
            PRAGMA temp_store = MEMORY;
            PRAGMA secure_delete = ON;
            PRAGMA foreign_keys = ON;
            """)
        let versions = try query("PRAGMA user_version") { sqlite3_column_int($0, 0) }
        switch versions.first {
        case 0:
            try execute("""
                BEGIN IMMEDIATE;
                CREATE TABLE meetings (
                    id TEXT NOT NULL PRIMARY KEY COLLATE NOCASE,
                    title TEXT NOT NULL, meeting_date TEXT NOT NULL, preview TEXT NOT NULL,
                    payload TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE INDEX recent ON meetings(updated_at DESC);
                PRAGMA user_version = 1;
                COMMIT;
                """)
            fallthrough
        case 1:
            try execute("""
                BEGIN IMMEDIATE;
                CREATE TABLE meeting_audio (
                    id TEXT NOT NULL PRIMARY KEY COLLATE NOCASE,
                    meeting_id TEXT NOT NULL COLLATE NOCASE REFERENCES meetings(id) ON DELETE CASCADE,
                    data BLOB NOT NULL CHECK(length(data) BETWEEN 1 AND \(audioLimit))
                );
                CREATE INDEX audio_owner ON meeting_audio(meeting_id);
                PRAGMA user_version = 2;
                COMMIT;
                """)
        case 2: break
        default: throw HistoryFailure.storage
        }
    }

    deinit { sqlite3_close(db) }

    func list() throws -> [[String: any Sendable]] {
        try query("SELECT \(summary) FROM meetings ORDER BY updated_at DESC, id", row: readSummary)
    }

    func save(_ id: String, _ title: String, _ date: String, _ preview: String, _ payload: String,
              audio: Set<String>, staged: [String: Data]) throws -> [String: any Sendable] {
        try execute("BEGIN IMMEDIATE")
        do {
            let saved = try writeMeeting(id, title, date, preview, payload)
            let existing = Set(try query("SELECT id FROM meeting_audio WHERE meeting_id = ?", [id]) {
                try text($0, 0)
            })
            for key in existing.subtracting(audio) {
                _ = try query("DELETE FROM meeting_audio WHERE meeting_id = ? AND id = ?", [id, key]) { _ in () }
            }
            for key in audio.subtracting(existing) {
                let owners = try query("SELECT 1 FROM meeting_audio WHERE id = ?", [key]) { _ in true }
                guard owners.isEmpty else { throw HistoryFailure.invalid }
                guard let data = staged[key] else { throw HistoryFailure.missing }
                try writeAudio(key, meeting: id, data: data)
            }
            try execute("COMMIT")
            return saved
        } catch {
            try? execute("ROLLBACK")
            throw error
        }
    }

    private func writeMeeting(_ id: String, _ title: String, _ date: String,
                              _ preview: String, _ payload: String) throws -> [String: any Sendable] {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        // Keep even two saves in one millisecond in order, and return the committed metadata.
        let saved = try query("""
            INSERT INTO meetings (id, title, meeting_date, preview, payload, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, CAST(?6 AS INTEGER),
                MAX(CAST(?6 AS INTEGER), COALESCE((SELECT MAX(updated_at) + 1 FROM meetings), 0)))
            ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, meeting_date=excluded.meeting_date, preview=excluded.preview,
                payload=excluded.payload, updated_at=excluded.updated_at
            RETURNING \(summary)
            """, [id, title, date, preview, payload, String(now)], row: readSummary)
        guard let result = saved.first else { throw HistoryFailure.storage }
        return result
    }

    func load(_ id: String) throws -> String {
        let records = try query("SELECT payload FROM meetings WHERE id = ?", [id]) { try text($0, 0) }
        guard let payload = records.first else { throw HistoryFailure.missing }
        return payload
    }

    func delete(_ id: String) throws {
        _ = try query("DELETE FROM meetings WHERE id = ?", [id]) { _ in () }
    }

    // Incremental BLOB I/O avoids a second full-size copy when transferring a long recording.
    private func writeAudio(_ id: String, meeting: String, data: Data) throws {
        _ = try query("INSERT INTO meeting_audio(id, meeting_id, data) VALUES (?, ?, zeroblob(?))",
                      [id, meeting, String(data.count)]) { _ in () }
        var blob: OpaquePointer?
        guard sqlite3_blob_open(db, "main", "meeting_audio", "data", sqlite3_last_insert_rowid(db), 1, &blob) == SQLITE_OK,
              let blob else { throw HistoryFailure.storage }
        let result = data.withUnsafeBytes { sqlite3_blob_write(blob, $0.baseAddress, Int32($0.count), 0) }
        guard sqlite3_blob_close(blob) == SQLITE_OK, result == SQLITE_OK else { throw HistoryFailure.storage }
    }

    func audio(_ id: String) throws -> Data? {
        try query("SELECT rowid FROM meeting_audio WHERE id = ?", [id]) { row in
            var blob: OpaquePointer?
            guard sqlite3_blob_open(db, "main", "meeting_audio", "data", sqlite3_column_int64(row, 0), 0, &blob) == SQLITE_OK,
                  let blob else { throw HistoryFailure.storage }
            defer { sqlite3_blob_close(blob) }
            let size = Int(sqlite3_blob_bytes(blob))
            guard (1...audioLimit).contains(size) else { throw HistoryFailure.storage }
            var data = Data(count: size)
            let result = data.withUnsafeMutableBytes { sqlite3_blob_read(blob, $0.baseAddress, Int32($0.count), 0) }
            guard result == SQLITE_OK else { throw HistoryFailure.storage }
            return data
        }.first
    }

    private func readSummary(_ statement: OpaquePointer) throws -> [String: any Sendable] {
        ["id": try text(statement, 0), "title": try text(statement, 1),
         "date": try text(statement, 2), "preview": try text(statement, 3),
         "createdAt": sqlite3_column_int64(statement, 4), "updatedAt": sqlite3_column_int64(statement, 5)]
    }

    private func text(_ statement: OpaquePointer, _ column: Int32) throws -> String {
        guard let bytes = sqlite3_column_text(statement, column) else { throw HistoryFailure.storage }
        let count = Int(sqlite3_column_bytes(statement, column))
        guard let value = String(bytes: UnsafeBufferPointer(start: bytes, count: count), encoding: .utf8)
        else { throw HistoryFailure.storage }
        return value
    }

    private func execute(_ sql: String) throws {
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw HistoryFailure.storage }
    }

    private func query<T>(_ sql: String, _ values: [String] = [],
                          row: (OpaquePointer) throws -> T) throws -> [T] {
        var cursor: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &cursor, nil) == SQLITE_OK, let cursor
        else { throw HistoryFailure.storage }
        defer { sqlite3_finalize(cursor) }
        let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (index, value) in values.enumerated() {
            guard sqlite3_bind_text(cursor, Int32(index + 1), value, Int32(value.utf8.count), copy) == SQLITE_OK
            else { throw HistoryFailure.storage }
        }
        var rows: [T] = []
        while true {
            switch sqlite3_step(cursor) {
            case SQLITE_ROW: rows.append(try row(cursor))
            case SQLITE_DONE: return rows
            default: throw HistoryFailure.storage
            }
        }
    }
}
