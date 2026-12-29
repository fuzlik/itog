import AVFoundation
import QuartzCore

@MainActor
final class LaunchSound {
    private let clip: Clip
    private var preparation: Task<Void, Never>?
    private var playback: Task<Void, Never>?
    private var waiting: CheckedContinuation<CFTimeInterval?, Never>?
    private var stopped = false

    init(url: URL) { clip = Clip(url: url) }

    func prepare() {
        guard !stopped, preparation == nil else { return }
        preparation = Task.detached(priority: .userInitiated) { [clip] in await clip.prepare() }
    }

    func schedule() async -> CFTimeInterval? {
        guard !stopped, playback == nil else { return nil }
        guard !Task.isCancelled else { stop(); return nil }
        prepare()
        let start = await withTaskCancellationHandler {
            await withCheckedContinuation { reply in
                waiting = reply
                playback = Task { [weak self, clip, preparation] in
                    await preparation?.value
                    guard !Task.isCancelled else { return }
                    let time = await clip.schedule()
                    self?.finish(time)
                }
            }
        } onCancel: {
            Task { @MainActor in self.stop() }
        }
        guard !Task.isCancelled, !stopped else { stop(); return nil }
        return start
    }

    // A skip must release the animation even if the driver is still preparing the device.
    private func finish(_ time: CFTimeInterval?) {
        waiting?.resume(returning: time)
        waiting = nil
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        preparation?.cancel()
        playback?.cancel()
        finish(nil)
        Task.detached(priority: .userInitiated) { [clip] in await clip.stop() }
    }

    // AVAudioPlayer can block during preparation, hardware startup and shutdown.
    private actor Clip {
        let url: URL
        var player: AVAudioPlayer?

        init(url: URL) { self.url = url }

        func prepare() {
            guard !Task.isCancelled, url.isFileURL,
                  let player = try? AVAudioPlayer(contentsOf: url) else { return }
            player.volume = 0
            guard !Task.isCancelled, player.prepareToPlay() else { return }
            self.player = player
        }

        func schedule() -> CFTimeInterval? {
            let lead = 0.060
            for attempt in 0...1 {
                if Task.isCancelled { break }
                if attempt == 1 { prepare() }
                guard let player, !Task.isCancelled else { continue }
                player.currentTime = 0
                let deviceNow = player.deviceCurrentTime
                let target = CACurrentMediaTime() + lead
                guard deviceNow.isFinite, !Task.isCancelled, player.play(atTime: deviceNow + lead) else {
                    stop()
                    continue
                }
                if Task.isCancelled { break }
                let late = CACurrentMediaTime() >= target
                if late {
                    if attempt == 0 { stop(); continue }
                    // A second late scheduling call leaves a warm, muted device.
                    // Rewind before unmuting and anchor the animation to actual playback.
                    player.pause()
                    player.currentTime = 0
                }
                guard !Task.isCancelled else { break }
                player.volume = 0.9
                if !late { return target }
                guard !Task.isCancelled, player.play(), !Task.isCancelled else { break }
                let position = player.currentTime
                return CACurrentMediaTime() - position
            }
            stop()
            return nil
        }

        func stop() {
            player?.volume = 0
            player?.stop()
            player = nil
        }
    }
}
