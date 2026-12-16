import AppKit

func inform(_ title: String, _ detail: String) {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = detail
    alert.addButton(withTitle: "閉じる")
    alert.runModal()
}

func setup() -> (folder: URL, count: Int)? {
    NSApp.activate(ignoringOtherApps: true)
    let panel = NSOpenPanel()
    panel.message = "スクリーンショットを保存するフォルダを選んでください。"
    panel.prompt = "選択"
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = true
    guard panel.runModal() == .OK, let folder = panel.url else { return nil }

    let alert = NSAlert()
    alert.messageText = "何枚撮影しますか？"
    alert.informativeText = "範囲は最初に一度だけドラッグで指定します。以降は自動で撮影します。Escで停止できます。"
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
    field.placeholderString = "例：10"
    alert.accessoryView = field
    alert.addButton(withTitle: "次へ")
    alert.addButton(withTitle: "キャンセル").keyEquivalent = "\u{1b}"
    alert.window.initialFirstResponder = field
    while alert.runModal() == .alertFirstButtonReturn {
        let input = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if let count = Int(input), count > 0 {
            return (folder, count)
        }
        alert.informativeText = "1以上の整数を半角で入力してください。"
        field.selectText(nil)
    }
    return nil
}
