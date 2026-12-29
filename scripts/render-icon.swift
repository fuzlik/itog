import AppKit

// Draw a large master once, then downsample every scale in the macOS iconset.
let input = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
let space = CGColorSpace(name: CGColorSpace.sRGB)!
let canvas = CGRect(x: 0, y: 0, width: 1024, height: 1024)

func bitmap(_ size: Int) -> CGContext {
    CGContext(data: nil, width: size, height: size, bitsPerComponent: 8,
              bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
}

func color(_ rgb: Int, _ alpha: CGFloat = 1) -> CGColor {
    let channels = [16, 8, 0].map { CGFloat((rgb >> $0) & 255) / 255 }
    return CGColor(colorSpace: space, components: channels + [alpha])!
}

func gradient(_ stops: [(CGFloat, CGColor)]) -> CGGradient {
    CGGradient(colorsSpace: space, colors: stops.map { $0.1 } as CFArray,
               locations: stops.map { $0.0 })!
}

// Smooth corners and a 100-point clear margin on the 1024-point grid.
let outline = CGMutablePath()
for i in 0...720 {
    let theta = CGFloat(i) * .pi / 360
    func coord(_ value: CGFloat) -> CGFloat {
        512 + 412 * copysign(pow(abs(value), 0.40), value)
    }
    let point = CGPoint(x: coord(cos(theta)), y: coord(sin(theta)))
    if i == 0 { outline.move(to: point) } else { outline.addLine(to: point) }
}
outline.closeSubpath()

let ctx = bitmap(2048)
ctx.scaleBy(x: 2, y: 2)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -19), blur: 29, color: color(0x140b32, 0.30))
ctx.setFillColor(color(0x17134c))
ctx.addPath(outline)
ctx.fillPath()
ctx.restoreGState()
ctx.addPath(outline)
ctx.clip()

// Elliptical bands echo the prism on the home screen.
ctx.saveGState()
ctx.translateBy(x: 1260, y: -110)
ctx.scaleBy(x: 1.24, y: 1)
ctx.drawRadialGradient(gradient([
    (0, color(0xff9f64)), (0.22, color(0xffc690)), (0.33, color(0xff7c75)),
    (0.39, color(0xff575e)), (0.43, color(0xff976d)), (0.46, color(0xffedc4)),
    (0.485, color(0xfbaabf)), (0.53, color(0xa160ff)), (0.60, color(0x5c37ff)),
    (0.70, color(0x4233ce)), (0.84, color(0x251969)), (1, color(0x100d2b))
]), startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: 1400,
   options: .drawsAfterEndLocation)
ctx.restoreGState()
ctx.drawRadialGradient(gradient([(0, color(0x726aff, 0.64)), (1, color(0x4243ff, 0))]),
                       startCenter: CGPoint(x: 115, y: 980), startRadius: 0,
                       endCenter: CGPoint(x: 115, y: 980), endRadius: 610, options: [])
ctx.saveGState()
ctx.addPath(outline)
ctx.setLineWidth(7)
ctx.replacePathWithStrokedPath()
ctx.clip()
ctx.drawLinearGradient(gradient([(0, color(0x140b32, 0.18)), (0.38, color(0xffffff, 0.10)),
                                 (1, color(0xffffff, 0.42))]),
                       start: CGPoint(x: 512, y: 100), end: CGPoint(x: 512, y: 924), options: [])
ctx.restoreGState()

// Reuse the product's actual vector outline independently of system appearance.
let mark = NSImage(contentsOf: input)!
let box = CGRect(x: 229, y: 244, width: 561, height: 510)
ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 19, color: color(0x230965, 0.32))
ctx.beginTransparencyLayer(auxiliaryInfo: nil)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
mark.draw(in: box, from: .zero, operation: .copy, fraction: 1)
NSGraphicsContext.restoreGraphicsState()
ctx.setBlendMode(.sourceIn)
ctx.setFillColor(color(0xffffff))
ctx.fill(canvas)
ctx.endTransparencyLayer()

let master = ctx.makeImage()!
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let px = size * scale
        let dest = bitmap(px)
        dest.interpolationQuality = .high
        dest.draw(master, in: CGRect(x: 0, y: 0, width: px, height: px))
        let image = NSBitmapImageRep(cgImage: dest.makeImage()!)
        let file = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
        try image.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(file))
    }
}
