import AppKit

// 以标准 iconset 的每档像素密度重新绘制 π，不从其他桌面客户端复制图标或资源。
let directory = URL(fileURLWithPath: CommandLine.arguments[1])
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
for points in [16, 32, 128, 256, 512] {
    for scale in 1...2 {
        let side = points * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        NSGraphicsContext.current!.cgContext.scaleBy(x: CGFloat(side)/100, y: CGFloat(side)/100)
        let plate = NSBezierPath(roundedRect: NSRect(x: 8, y: 8, width: 84, height: 84), xRadius: 20, yRadius: 20)
        NSGradient(starting: NSColor(white: 0.23, alpha: 1), ending: NSColor(white: 0.045, alpha: 1))!.draw(in: plate, angle: -68)
        let path = NSBezierPath()
        path.move(to: NSPoint(x: 26, y: 60))
        path.curve(to: NSPoint(x: 36, y: 67), controlPoint1: NSPoint(x: 28, y: 66), controlPoint2: NSPoint(x: 31, y: 67))
        path.line(to: NSPoint(x: 73, y: 67))
        path.move(to: NSPoint(x: 41, y: 66)); path.line(to: NSPoint(x: 35, y: 31))
        path.move(to: NSPoint(x: 61, y: 66)); path.line(to: NSPoint(x: 59, y: 41))
        path.curve(to: NSPoint(x: 72, y: 33), controlPoint1: NSPoint(x: 58, y: 30), controlPoint2: NSPoint(x: 66, y: 28))
        path.lineWidth = 7; path.lineCapStyle = .round
        NSColor.white.setStroke(); path.stroke()
        NSGraphicsContext.restoreGraphicsState()
        let filename = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(filename))
    }
}
