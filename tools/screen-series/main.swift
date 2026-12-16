import AppKit

func choosePoint() -> CGPoint? {
    inform("「次へ」の位置を指定します", "閉じた後、画面が少し暗くなります。次の画面に進むボタンを一度クリックしてください。位置だけを記録します。\n\n続いて撮影範囲を一度だけドラッグしてください。以降は自動でクリックし、1秒後に同じ範囲を撮影します。Escで停止できます。")
    let windows = makeShields()
    windows.first?.makeKey()
    defer { windows.forEach { $0.orderOut(nil) } }
    while let event = NSApp.nextEvent(matching: .any, until: .distantFuture, inMode: .default, dequeue: true) {
        if event.type == .keyDown && event.keyCode == 53 { return nil }
        if event.type == .leftMouseUp, event.window is Shield {
            return event.cgEvent?.location
        }
        NSApp.sendEvent(event)
        if !NSApp.isActive { return nil }
    }
    return nil
}

func click(_ point: CGPoint) throws {
    guard AXIsProcessTrusted(),
          let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left),
          let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
    else { throw NSError(domain: "ScreenSeries", code: 1, userInfo: [NSLocalizedDescriptionKey: "クリックできません。アクセシビリティの許可を確認してください。"]) }
    down.post(tap: .cghidEventTap)
    up.post(tap: .cghidEventTap)
}

func pumpEvents(for seconds: TimeInterval) {
    let deadline = Date(timeIntervalSinceNow: seconds)
    while let event = NSApp.nextEvent(matching: .any, until: deadline, inMode: .default, dequeue: true) {
        NSApp.sendEvent(event)
        if Date() >= deadline { break }
    }
}

func run() {
    guard let (folder, count) = setup() else { return }
    guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
        inform("画面収録の許可が必要です", "システム設定の「プライバシーとセキュリティ」で画面収録を許可し、このアプリを開き直してください。")
        return
    }
    var target: CGPoint?
    if count > 1 {
        guard AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) else {
            inform("自動クリックの許可が必要です", "システム設定の「プライバシーとセキュリティ」→「アクセシビリティ」でこのアプリを許可し、開き直してください。")
            return
        }
        guard let point = choosePoint() else { return }
        target = point
    }
    guard let region = chooseRegion() else { return }
    var stopped = false
    let monitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { event in
        if event.keyCode == 53 { stopped = true }
    }
    if count > 1 && monitor == nil {
        inform("撮影を開始できません", "Escキーで停止できるように、アクセシビリティの許可を確認してください。")
        return
    }
    defer { if let monitor { NSEvent.removeMonitor(monitor) } }
    NSApp.hide(nil)
    pumpEvents(for: 0.4)
    let prefix = "Capture-" + UUID().uuidString.prefix(8)
    var saved = 0
    do {
        _ = try series(count: count, capture: { number in
            guard !stopped else { return false }
            let name = prefix + String(format: "-%04ld.png", number)
            guard try capture(folder.appendingPathComponent(name), region: region) else { return false }
            saved = number
            return true
        }, advance: {
            pumpEvents(for: 0.05)
            guard !stopped, let target else { return }
            try click(target)
            pumpEvents(for: 1)
        })
        NSApp.unhide(nil)
        let title = saved == count ? "撮影が完了しました" : (stopped ? "撮影を停止しました" : "画像を保存できませんでした")
        inform(title, "\(count)枚中\(saved)枚を保存しました。\n\(folder.path)")
    } catch {
        NSApp.unhide(nil)
        inform("\(saved)枚を保存して停止しました", error.localizedDescription)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
DispatchQueue.main.async {
    run()
    app.terminate(nil)
}
app.run()
