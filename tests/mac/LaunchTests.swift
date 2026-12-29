import AppKit
import AVFoundation

// Inspect the committed tracks and the model layer without displaying a window,
// changing the user's settings, playing audio or depending on display refresh rate.
@main @MainActor
struct LaunchTests {
    static func main() throws {
        let sound = try AVAudioPlayer(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        precondition(PrismLaunchView.duration == 1.6)
        precondition(abs(sound.duration - PrismLaunchView.duration) < 0.001)
        precondition(sound.numberOfChannels == 2)
        NSApplication.shared.setActivationPolicy(.prohibited)
        for dark in [true, false] {
            for frame in [NSRect(x: 0, y: 0, width: 540, height: 500),
                          NSRect(x: 0, y: 0, width: 1120, height: 780)] {
                let view = PrismLaunchView(frame: frame, dark: dark)
                let container = NSView(frame: frame)
                container.wantsLayer = true
                container.addSubview(view)
                precondition(view.hitTest(NSPoint(x: 10, y: 10)) == nil)
                if dark {
                    view.warmUp()
                    view.warmUp()
                    precondition(animations(view.layer!).count == 1)
                }
                precondition(view.coversWindow)
                let start = CACurrentMediaTime() + 0.035
                view.start(at: start) {}
                let root = view.layer!
                let tracks = animations(root)
                precondition(!tracks.isEmpty)
                for track in tracks {
                    precondition(abs(track.beginTime - start) < 0.001)
                    precondition(abs(track.duration - sound.duration) < 0.001)
                    // The logo is composed by moving fixed layers only.
                    let key = (track as? CAPropertyAnimation)?.keyPath
                    precondition(["position", "position.x", "opacity", "transform.scale"].contains(key))
                }
                // A second call on the same view must not restart the intro.
                view.warmUp()
                view.start(at: start + 1) {}
                precondition(animations(root).allSatisfy { abs($0.beginTime - start) < 0.001 })
                // Even if cleanup runs late, the final frame must be transparent.
                let bitmap = CGContext(data: nil, width: 200, height: 140, bitsPerComponent: 8,
                                       bytesPerRow: 800, space: CGColorSpaceCreateDeviceRGB(),
                                       bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                bitmap.scaleBy(x: 200 / frame.width, y: 140 / frame.height)
                root.render(in: bitmap)
                let pixels = UnsafeRawBufferPointer(start: bitmap.data!, count: 800 * 140)
                precondition(pixels.allSatisfy { $0 == 0 }, "Intro obscures part of the window")
            }
        }
        print("Prism passed: shared audio timeline, single start, clear final frame in both themes and sizes.")
    }

    static func animations(_ layer: CALayer) -> [CAAnimation] {
        (layer.animationKeys() ?? []).compactMap { layer.animation(forKey: $0) }
            + (layer.sublayers ?? []).flatMap { animations($0) }
    }
}
