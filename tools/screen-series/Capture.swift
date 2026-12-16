import AppKit

func capture(_ destination: URL, region: CGRect, executable: String = "/usr/sbin/screencapture") throws -> Bool {
    let temporary = destination.deletingLastPathComponent().appendingPathComponent("Capture-\(UUID()).png")
    defer { try? FileManager.default.removeItem(at: temporary) }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    let rect = [region.minX, region.minY, region.width, region.height].map { String(Int($0)) }.joined(separator: ",")
    process.arguments = ["-R", rect, "-x", "-t", "png", temporary.path]
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0, NSImage(contentsOf: temporary)?.isValid == true else { return false }
    try FileManager.default.moveItem(at: temporary, to: destination)
    return true
}
