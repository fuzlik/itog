import Foundation
import QuartzCore
import os

// This standalone target shadows AVFoundation's player. It never opens a file or an audio device.
private struct Trace {
    var prepared = 0
    var preparedAt = 0.0
    var starts: [Double] = []
    var ordinaryStart: Double?
    var gains: [Float] = []
    var blocked = false
    var stopped = 0
}
private let traces = OSAllocatedUnfairLock(initialState: [String: Trace]())
private let resumeDriver = DispatchSemaphore(value: 0)
private let deviceOffset = 1234.0

private func trace(_ name: String, _ update: @Sendable (inout Trace) -> Void = { _ in }) -> Trace {
    traces.withLock {
        update(&$0[name, default: Trace()])
        return $0[name]!
    }
}

final class AVAudioPlayer {
    private let name: String

    init(contentsOf url: URL) throws {
        dispatchPrecondition(condition: .notOnQueue(.main))
        name = url.lastPathComponent
        if name == "missing" { throw CocoaError(.fileNoSuchFile) }
    }

    var currentTime = -1.0
    var deviceCurrentTime: Double { CACurrentMediaTime() + deviceOffset }
    var volume: Float = 1 {
        didSet {
            if volume > 0 { _ = trace(name) { [volume] in $0.gains.append(volume) } }
        }
    }

    private func blockDriver() {
        _ = trace(name) { $0.blocked = true }
        precondition(resumeDriver.wait(timeout: .now() + 3) == .success, "Cancellation waited for the driver")
    }

    func prepareToPlay() -> Bool {
        dispatchPrecondition(condition: .notOnQueue(.main))
        precondition(volume == 0)
        if name == "delay250" { Thread.sleep(forTimeInterval: 0.25) }
        if name == "delay750" { Thread.sleep(forTimeInterval: 0.75) }
        if name == "stopPreparing" || name == "cancelPreparing" { blockDriver() }
        let count = trace(name) { $0.prepared += 1; $0.preparedAt = CACurrentMediaTime() }.prepared
        return name != "unavailable" && !(name == "retryPrepare" && count == 1)
    }

    func play(atTime instant: Double) -> Bool {
        dispatchPrecondition(condition: .notOnQueue(.main))
        precondition(currentTime == 0 && volume == 0, "Start at sample zero with the output muted")
        let count = trace(name) { $0.starts.append(instant) }.starts.count
        if name == "stopPlaying" || name == "cancelPlaying" { blockDriver() }
        if name == "slowPlay" && count == 1 { Thread.sleep(forTimeInterval: 0.1) }
        if name == "lateTwice" || name == "cancelFallback" {
            Thread.sleep(forTimeInterval: count == 1 ? 0.1 : 0.25)
            currentTime = 0.08
        }
        return name != "failed" && !(name == "retryPlay" && count == 1)
    }

    func pause() {
        dispatchPrecondition(condition: .notOnQueue(.main))
        precondition(volume == 0)
        if name == "cancelFallback" { blockDriver() }
    }

    func play() -> Bool {
        dispatchPrecondition(condition: .notOnQueue(.main))
        precondition(volume == 0.9 && currentTime == 0, "Immediate playback must preserve the attack")
        currentTime = 0.035
        _ = trace(name) { [currentTime] in $0.ordinaryStart = CACurrentMediaTime() - currentTime }
        return true
    }

    func stop() {
        dispatchPrecondition(condition: .notOnQueue(.main))
        _ = trace(name) { $0.stopped += 1 }
    }
}

@main @MainActor
struct LaunchSoundTests {
    static func sound(_ name: String) -> LaunchSound {
        LaunchSound(url: URL(fileURLWithPath: "/synthetic/" + name))
    }

    static func check(_ condition: Bool, _ message: String) {
        precondition(condition, message)
    }

    private static func wait(for name: String, until done: (Trace) -> Bool) async throws {
        let deadline = CACurrentMediaTime() + 2
        while !done(trace(name)) {
            precondition(CACurrentMediaTime() < deadline, name)
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    static func testStart(_ name: String, preparations: Int = 1, plays: Int = 1) async throws {
        let cue = sound(name)
        cue.prepare()
        cue.prepare()
        guard let start = await cue.schedule() else { fatalError("No start for " + name) }
        let log = trace(name)
        check(log.prepared == preparations && log.starts.count == plays, name)
        check(log.gains == [0.9], "Expected exactly one audible start")
        if name == "lateTwice" {
            check(abs(start - log.ordinaryStart!) < 0.010, "Align animation with the immediate start")
        } else {
            check(start >= log.preparedAt + 0.055, "Lead begins after preparation")
            check(abs(start + deviceOffset - log.starts.last!) < 0.010, "Host and device clocks disagree")
        }
        check(await cue.schedule() == nil, "A second schedule must not restart the sound")
        cue.stop()
        cue.stop()
        try await wait(for: name) { $0.stopped == plays }
        check(await cue.schedule() == nil && trace(name).gains.count == 1, "A stopped sound cannot restart")
    }

    static func testCancel(_ name: String) async throws {
        let cue = sound(name)
        let pending = Task { await cue.schedule() }
        try await wait(for: name) { $0.blocked }
        check(await cue.schedule() == nil, "No concurrent starts")
        if name.hasPrefix("cancel") { pending.cancel() } else { cue.stop() }
        check(await pending.value == nil, "Skip must finish before the blocked driver returns")
        resumeDriver.signal()
        try await wait(for: name) { $0.stopped == (name == "cancelFallback" ? 2 : 1) }
        check(trace(name).gains.isEmpty, "Do not unmute after cancellation")
        check(await cue.schedule() == nil, "No replay after cancellation")
    }

    static func main() async throws {
        try await testStart("normal")
        try await testStart("delay250")
        try await testStart("delay750")
        try await testStart("retryPrepare", preparations: 2)
        try await testStart("retryPlay", preparations: 2, plays: 2)
        try await testStart("slowPlay", preparations: 2, plays: 2)
        try await testStart("lateTwice", preparations: 2, plays: 2)
        print("PASS start at zero, host timing, 250/750 ms preparation, single retry, fallback and no replay")

        for name in ["missing", "unavailable", "failed"] {
            let cue = sound(name)
            check(await cue.schedule() == nil && trace(name).gains.isEmpty, "Unavailable sound must stay silent")
            check(trace(name).prepared <= 2 && trace(name).starts.count <= 2, "Bounded retries")
        }
        let skipped = sound("skipped")
        skipped.stop()
        skipped.prepare()
        check(await skipped.schedule() == nil && trace("skipped").prepared == 0, "Skip before start")
        for name in ["stopPreparing", "cancelPreparing", "stopPlaying", "cancelPlaying", "cancelFallback"] {
            try await testCancel(name)
        }
        print("PASS missing file, unavailable device, skip and task cancellation during preparation or play")
    }
}
