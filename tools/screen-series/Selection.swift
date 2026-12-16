import AppKit

func region(from a: CGPoint, to b: CGPoint, within bounds: CGRect) -> CGRect {
    guard a.x != b.x, a.y != b.y else { return .zero }
    return CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)
        .standardized.intersection(bounds).integral
}

final class Shield: NSWindow {
    override var canBecomeKey: Bool { true }
}

func makeShields() -> [Shield] {
    NSScreen.screens.map { screen -> Shield in
        let window = Shield(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.level = .screenSaver
        window.isOpaque = false
        window.backgroundColor = NSColor.black.withAlphaComponent(0.22)
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.disableCursorRects()
        window.orderFrontRegardless()
        return window
    }
}

func chooseRegion() -> CGRect? {
    guard let top = NSScreen.screens.first?.frame.maxY else { return nil }
    let overlays = makeShields()
    overlays.first?.makeKey()
    NSCursor.crosshair.push()
    defer {
        NSCursor.pop()
        overlays.forEach { $0.orderOut(nil) }
    }
    let outline = NSView(frame: .zero)
    outline.wantsLayer = true
    outline.layer?.borderWidth = 2
    outline.layer?.borderColor = NSColor.white.cgColor
    outline.layer?.backgroundColor = NSColor.systemBlue.withAlphaComponent(0.2).cgColor
    var drag: (start: CGPoint, bounds: CGRect)?
    while let event = NSApp.nextEvent(matching: .any, until: .distantFuture, inMode: .default, dequeue: true) {
        switch event.type {
        case .keyDown where event.keyCode == 53:
            return nil
        case .leftMouseDown:
            guard let window = event.window as? Shield, let start = event.cgEvent?.location else { continue }
            let frame = window.frame
            drag = (start, CGRect(x: frame.minX, y: top - frame.maxY, width: frame.width, height: frame.height))
            outline.frame = .zero
            window.contentView?.addSubview(outline)
        case .leftMouseDragged, .leftMouseUp:
            guard let (start, bounds) = drag, let point = event.cgEvent?.location else { continue }
            let rect = region(from: start, to: point, within: bounds)
            if event.type == .leftMouseUp {
                if !rect.isEmpty { return rect }
                drag = nil
                outline.removeFromSuperview()
            } else if !rect.isEmpty {
                outline.frame = CGRect(x: rect.minX - bounds.minX, y: bounds.maxY - rect.maxY,
                                       width: rect.width, height: rect.height)
                outline.window?.displayIfNeeded()
            }
        default:
            NSApp.sendEvent(event)
        }
        if !NSApp.isActive { return nil }
    }
    return nil
}
