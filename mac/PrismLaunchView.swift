import Cocoa
import QuartzCore

/// One composition over the live window. The render server drives the whole
/// timeline, including the reveal, without snapshots or a per-frame callback.
@MainActor
final class PrismLaunchView: NSView {
    static let duration: CFTimeInterval = 1.60
    private static let revealPhase = 0.55
    private let dark: Bool
    private var startTime: CFTimeInterval?
    private var waitingGlow: CALayer?
    private let tilt: CGFloat = 0.5274
    private let ease = CAMediaTimingFunction(controlPoints: 1/3, 0, 2/3, 1)
    private let settle = CAMediaTimingFunction(controlPoints: 1/3, 1, 2/3, 1)

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    init(frame: NSRect, dark: Bool) {
        self.dark = dark
        super.init(frame: frame)
        wantsLayer = true
        layer?.masksToBounds = true
        layer?.backgroundColor = paper
        setAccessibilityElement(false)
    }

    required init?(coder: NSCoder) { nil }

    private func color(_ rgb: Int, _ alpha: CGFloat = 1) -> CGColor {
        NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                blue: CGFloat(rgb & 255) / 255, alpha: alpha).cgColor
    }
    static func background(dark: Bool) -> NSColor {
        dark ? NSColor(srgbRed: 16/255, green: 16/255, blue: 19/255, alpha: 1)
             : NSColor(srgbRed: 248/255, green: 248/255, blue: 250/255, alpha: 1)
    }

    private var paper: CGColor { Self.background(dark: dark).cgColor }
    private var spectrum: [CGColor] {
        (dark ? [0x8063ff, 0xc995ff, 0xff8395, 0xffc089] : [0x5230df, 0x9860ed, 0xfa6980, 0xff9456])
            .map { color($0) }
    }

    // Audio hardware may still be waking up. Begin with a soft light on the
    // paper, without advancing any of the three sound-synchronised facets.
    func warmUp() {
        guard startTime == nil, waitingGlow == nil, let host = layer else { return }
        let glow = CAGradientLayer()
        let width = min(550, bounds.width * 0.62)
        glow.bounds.size = CGSize(width: width, height: width * 0.8)
        glow.position = CGPoint(x: bounds.midX, y: bounds.midY)
        glow.type = .radial
        glow.startPoint = CGPoint(x: 0.5, y: 0.5)
        glow.endPoint = CGPoint(x: 1, y: 1)
        let hue = spectrum[1]
        glow.colors = [hue, hue.copy(alpha: 0)!]
        glow.opacity = dark ? 0.18 : 0.12
        host.addSublayer(glow)
        let pulse = CABasicAnimation(keyPath: "opacity")
        pulse.fromValue = 0.015
        pulse.toValue = glow.opacity
        pulse.duration = 0.75
        pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        pulse.autoreverses = true
        pulse.repeatCount = .infinity
        glow.add(pulse, forKey: "opacity")
        waitingGlow = glow
    }

    var coversWindow: Bool {
        guard let startTime else { return true }
        return CACurrentMediaTime() < startTime + Self.duration * Self.revealPhase
    }

    func start(at time: CFTimeInterval, completion: @escaping () -> Void) {
        guard startTime == nil, let host = layer else { return }
        startTime = time
        let w = bounds.width, h = bounds.height
        let center = CGPoint(x: w/2, y: h/2)
        let side = min(153, max(86, w * 0.144))
        let unit = side / 33
        let shades = spectrum
        let skew = CGAffineTransform(a: 1, b: 0, c: -tilt, d: 1, tx: 0, ty: 0)
        let refresh = Float(max(1, window?.screen?.maximumFramesPerSecond ?? 60))
        let rate = CAFrameRateRange(minimum: min(refresh, 60), maximum: refresh, preferred: refresh)

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock(completion)
        host.backgroundColor = nil

        // Use the same absolute origin for every track and the native sound.
        // Leave the model layer in its final state even after a dropped frame.
        func track(_ layer: CALayer, _ key: String, _ times: [Double], _ values: [Any],
                   timing: CAMediaTimingFunction? = nil) {
            let animation = CAKeyframeAnimation(keyPath: key)
            animation.preferredFrameRateRange = rate
            animation.beginTime = layer.convertTime(time, from: nil)
            animation.duration = Self.duration
            animation.fillMode = .backwards
            animation.keyTimes = times.map { NSNumber(value: $0) }
            animation.values = values
            // Both the sweep and the facets hold the first pose until times[1].
            // Use the custom curve only on entry. The exit begins from rest.
            var curves = Array(repeating: ease, count: times.count - 1)
            if let timing { curves[1] = timing }
            animation.timingFunctions = curves
            layer.setValue(values.last, forKeyPath: key)
            layer.add(animation, forKey: key)
        }

        // Two opaque, skewed planes open around the middle slash. The overlap
        // covers subpixel rounding at any backing scale. No window-sized mask.
        let extent = w/2 + tilt*h/2 + 3
        for sign: CGFloat in [-1, 1] {
            let panel = CALayer()
            panel.bounds.size = CGSize(width: extent+2, height: h+2)
            panel.position = CGPoint(x: center.x + sign*extent/2, y: center.y)
            panel.backgroundColor = paper
            panel.setAffineTransform(skew)
            host.addSublayer(panel)
            let x = panel.position.x
            track(panel, "position.x", [0, Self.revealPhase, 0.945, 1], [x, x, x+sign*extent, x+sign*extent])
        }

        if let glow = waitingGlow {
            let level = glow.presentation()?.opacity ?? 0.015
            glow.removeAllAnimations()
            host.addSublayer(glow)
            track(glow, "opacity", [0, 0.25, 1], [level, Float(0), Float(0)])
            waitingGlow = nil
        }

        for sign: CGFloat in [-1, 1] {
            let halo = CAGradientLayer()
            let hue = sign < 0 ? shades[0] : shades[2]
            halo.type = .radial
            halo.bounds.size = CGSize(width: side*3.1, height: side*2.9)
            halo.position = CGPoint(x: center.x + sign*side*0.36, y: center.y)
            halo.colors = [hue, hue.copy(alpha: 0)!]
            halo.startPoint = CGPoint(x: 0.5, y: 0.5)
            halo.endPoint = CGPoint(x: 1, y: 1)
            host.addSublayer(halo)
            track(halo, "opacity", [0, 0.26, 0.42, 0.62, 1], [0.025, dark ? 0.23 : 0.13, 0.1, 0, 0])
        }

        // Narrow, stationary gradients behind each moving piece leave a soft
        // light trail. Their edges fade before the two planes separate.
        for i in 0..<3 {
            let sign: CGFloat = i == 1 ? 1 : -1
            let beam = CAGradientLayer()
            let length = min(h*0.58, side*2.25)
            beam.bounds.size = CGSize(width: side*0.22, height: length)
            let y = sign*(length/2 - unit*4)
            beam.position = CGPoint(x: center.x + CGFloat(i-1)*unit*7.7 - y*tilt, y: center.y + y)
            beam.setAffineTransform(skew)
            beam.startPoint = CGPoint(x: 0.5, y: i == 1 ? 0 : 1)
            beam.endPoint = CGPoint(x: 0.5, y: i == 1 ? 1 : 0)
            beam.colors = [shades[i].copy(alpha: 0)!, shades[i], shades[i+1].copy(alpha: 0)!]
            beam.locations = [0, 0.26, 1]
            let feather = CAGradientLayer()
            feather.frame = beam.bounds
            feather.startPoint = CGPoint(x: 0, y: 0.5)
            feather.endPoint = CGPoint(x: 1, y: 0.5)
            feather.colors = [color(0, 0), color(0), color(0, 0)]
            beam.mask = feather
            host.addSublayer(beam)
            track(beam, "opacity", [0, 0.055+Double(i)*0.064, 0.27, 0.36, 0.56, 1], [0, 0, 0.52, 0.46, 0, 0])
        }

        let light = CAGradientLayer()
        light.bounds.size = CGSize(width: side*3.4, height: h+2)
        light.position = center
        light.setAffineTransform(skew)
        light.startPoint = CGPoint(x: 0, y: 0.5)
        light.endPoint = CGPoint(x: 1, y: 0.5)
        light.colors = [color(0x8263ff, 0), shades[0], shades[1], color(0xfff3cf), shades[3],
                        shades[2], color(0xff8395, 0)]
        light.locations = [0, 0.36, 0.44, 0.5, 0.55, 0.63, 1]
        host.addSublayer(light)
        let distance = w*0.54
        track(light, "position.x", [0, 0.38, 0.65, 1], [center.x-distance, center.x-distance,
              center.x+distance, center.x+distance], timing: CAMediaTimingFunction(name: .linear))
        track(light, "opacity", [0, 0.38, 0.515, 0.65, 1], [0, 0, 0.23, 0, 0])

        let logo = CALayer()
        logo.bounds.size = CGSize(width: side, height: unit*30)
        logo.position = center
        host.addSublayer(logo)
        track(logo, "transform.scale", [0, 0.39, 0.59, 0.75, 1], [1, 1, 1.07, 1.5, 1.5])
        for (i, path) in Self.facets().enumerated() {
            let stripe = CALayer()
            stripe.frame = logo.bounds
            // Slide a fixed colour ramp behind the cutout. The renderer only
            // needs to composite layers; no gradient stops change per frame.
            let ramp = CAGradientLayer()
            let travel: CGFloat = 1.45
            ramp.bounds.size = CGSize(width: side * (1 + travel), height: stripe.bounds.height)
            ramp.position.y = stripe.bounds.midY
            ramp.startPoint = CGPoint(x: (travel - 0.24) / (1 + travel), y: 0.37)
            ramp.endPoint = CGPoint(x: (travel + 0.94) / (1 + travel), y: 0.63)
            ramp.locations = [0, 0.35, 0.7, 1]
            ramp.colors = shades
            stripe.addSublayer(ramp)
            let mask = CAShapeLayer()
            var scale = CGAffineTransform(scaleX: unit, y: unit)
            mask.frame = stripe.bounds
            mask.path = path.copy(using: &scale)
            mask.contentsScale = window?.backingScaleFactor ?? 2
            stripe.mask = mask
            logo.addSublayer(stripe)
            let t = 0.025 + Double(i)*0.064
            let dy = (i == 1 ? 2 : -2)*side
            let place = stripe.position
            let entry = CGPoint(x: place.x-dy*tilt, y: place.y+dy)
            let exit = CGPoint(x: place.x+CGFloat(i-1)*unit*31, y: place.y)
            track(stripe, "position", [0, t, t+0.315, 0.535, 0.731, 1],
                  [entry, entry, place, place, exit, exit].map { NSValue(point: $0) }, timing: settle)
            track(stripe, "opacity", [0, t, t+0.164, 0.535, 0.731, 1], [0, 0, 1, 1, 0, 0])
            let x = ramp.bounds.midX
            track(ramp, "position.x", [0, 0.38, 0.65, 1], [x-side*travel, x-side*travel, x, x])
        }
        CATransaction.commit()
    }

    // The three paths in public/itog.svg, in its original 33 × 30 viewBox.
    private static func facets() -> [CGPath] {
        let left = CGMutablePath()
        left.move(to: CGPoint(x: 1, y: 22.5))
        left.addLine(to: CGPoint(x: 9.6, y: 6.2))
        left.addCurve(to: CGPoint(x: 15.7, y: 2.6), control1: CGPoint(x: 10.8, y: 4), control2: CGPoint(x: 13.2, y: 2.6))
        left.addLines(between: [CGPoint(x: 15.7, y: 2.6), CGPoint(x: 19, y: 2.6),
                                CGPoint(x: 6.5, y: 26.3), CGPoint(x: 3.3, y: 26.3)])
        left.addCurve(to: CGPoint(x: 1, y: 22.5), control1: CGPoint(x: 1.35, y: 26.3), control2: CGPoint(x: 0.09, y: 24.23))
        left.closeSubpath()
        let middle = CGMutablePath()
        middle.addLines(between: [CGPoint(x: 10.1, y: 26.3), CGPoint(x: 22.6, y: 2.6),
                                  CGPoint(x: 27, y: 2.6), CGPoint(x: 14.5, y: 26.3)])
        middle.closeSubpath()
        let right = CGMutablePath()
        right.move(to: CGPoint(x: 18, y: 26.3))
        right.addLine(to: CGPoint(x: 29.4, y: 4.7))
        right.addCurve(to: CGPoint(x: 31.9, y: 5.02), control1: CGPoint(x: 30.23, y: 4.23), control2: CGPoint(x: 31.25, y: 4.36))
        right.addCurve(to: CGPoint(x: 32.3, y: 7.5), control1: CGPoint(x: 32.62, y: 5.69), control2: CGPoint(x: 32.72, y: 6.7))
        right.addLine(to: CGPoint(x: 24.3, y: 22.7))
        right.addCurve(to: CGPoint(x: 18, y: 26.3), control1: CGPoint(x: 23.1, y: 25.07), control2: CGPoint(x: 20.7, y: 26.4))
        right.closeSubpath()
        return [left, middle, right]
    }
}
