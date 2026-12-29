import Foundation
import AVFoundation

// The archive uses the whole first audio stream on the same decoded sample
// timeline as GigaAM. No VAD cuts, video, cover pictures or source metadata.
@MainActor
enum AudioArchive {
    static func encode(_ source: FileHandle, encoder: URL, task: LocalTask,
                       completion: @escaping (Data?, Double, String?) -> Void) throws {
        guard let output = MediaInput(id: UUID().uuidString, size: 0) else {
            throw CocoaError(.fileWriteUnknown)
        }
        try source.seek(toOffset: 0)
        let args = [
            "-v", "error", "-protocol_whitelist", "fd",
            "-format_whitelist", "wav,mp3,mov,aac,ogg,flac,matroska", "-i", "fd:",
            "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
            "-af", "asetpts=N/SR/TB", "-t", "7202", "-ar", "32000", "-ac", "1",
            "-c:a", "aac", "-b:a", "64k", "-f", "ipod", "-fd", "1", "fd:"
        ]
        try task.start(executable: encoder, arguments: args, input: source, limit: 1800,
                       fileOutput: output.handle) { bytes, error in
            guard let bytes, let player = try? AVAudioPlayer(data: bytes),
                  player.duration.isFinite, player.duration > 0 else {
                return completion(nil, 0, error ?? "invalid")
            }
            guard player.duration <= 7200.1 else { return completion(nil, 0, "long") }
            completion(bytes, player.duration, nil)
        }
    }
}

@MainActor
final class MeetingPlayer: NSObject, AVAudioPlayerDelegate {
    private let history: HistoryStore
    private let volume: Float
    private let emit: ([String: Any]) -> Void
    private var currentID: String?
    private var player: AVAudioPlayer?
    private var timer: Timer?
    private var generation = 0
    private var reachedEnd = false

    init(history: HistoryStore, volume: Float = 1, emit: @escaping ([String: Any]) -> Void) {
        self.history = history
        self.volume = volume
        self.emit = emit
    }

    private func notify(error: Bool = false) {
        guard let id = currentID else { return }
        let duration = player?.duration ?? 0
        emit(["id": id, "duration": duration,
              "position": reachedEnd ? duration : (player?.currentTime ?? 0),
              "playing": player?.isPlaying ?? false, "ended": reachedEnd, "error": error])
    }

    func close() {
        // Emit the last position before releasing a track when switching sources.
        pause()
        player?.delegate = nil
        player?.stop()
        player = nil
        reachedEnd = false
        currentID = nil
    }

    func pause() {
        generation += 1
        timer?.invalidate()
        timer = nil
        player?.pause()
        notify()
    }

    func command(id: String, op: String, seconds: Double?, reply: @escaping @MainActor (Bool) -> Void) {
        guard id.utf8.count == 36, UUID(uuidString: id) != nil,
              seconds.map({ $0.isFinite && $0 >= 0 }) ?? true else { return reply(false) }
        if op == "stop" || op == "pause" {
            if currentID == id { op == "stop" ? close() : pause() }
            return reply(true)
        }
        guard op == "play" || (op == "seek" && seconds != nil) else { return reply(false) }
        if currentID != id { close() }
        currentID = id
        generation += 1
        let request = generation
        if let player { return reply(apply(op, seconds, player)) }
        history.loadAudio(id: id) { [weak self] data in
            // Do not start a slow read after a pause, switch or window close.
            guard let self, self.generation == request else { return reply(true) }
            guard let data, let player = try? AVAudioPlayer(data: data), player.duration > 0 else {
                self.notify(error: true)
                return reply(false)
            }
            self.player = player
            player.volume = self.volume
            player.delegate = self
            reply(self.apply(op, seconds, player))
        }
    }

    private func apply(_ op: String, _ seconds: Double?, _ player: AVAudioPlayer) -> Bool {
        if let seconds {
            player.currentTime = min(seconds, max(0, player.duration - 0.01))
            reachedEnd = false
        } else if reachedEnd {
            player.currentTime = 0
            reachedEnd = false
        }
        if op == "play" {
            guard player.play() else { notify(error: true); return false }
            timer?.invalidate()
            let update = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.notify() }
            }
            RunLoop.main.add(update, forMode: .common)
            timer = update
        }
        notify()
        return true
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            guard let self, self.player === player, !player.isPlaying else { return }
            self.timer?.invalidate()
            self.timer = nil
            self.reachedEnd = flag
            self.notify(error: !flag)
        }
    }
}
