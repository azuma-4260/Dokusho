enum Failure: Error { case save }

var events: [Int] = []
func check(_ count: Int, cancel: Int? = nil, expected: [Int]) {
    events = []
    let saved = series(count: count, capture: {
        events.append($0)
        return $0 != cancel
    }, advance: { events.append(0) })
    precondition(events == expected && saved == (cancel.map { $0 - 1 } ?? count), "unexpected sequence \(events)")
}
check(3, expected: [1,0,2,0,3])
check(1, expected: [1])
check(4, cancel: 2, expected: [1,0,2])
check(2, cancel: 1, expected: [1])
do {
    _ = try series(count: 2, capture: { _ in throw Failure.save }, advance: { fatalError() })
    fatalError()
} catch Failure.save {}
print("OK")

import AppKit

let files = FileManager.default
let folder = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try files.createDirectory(at: folder, withIntermediateDirectories: false)
defer { try? files.removeItem(at: folder) }
let png = folder.appendingPathComponent("テスト 1.png")
let stub = folder.appendingPathComponent("camera")
let source = folder.appendingPathComponent("source.png")
let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2, bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
let data = bitmap.representation(using: .png, properties: [:])!
try data.write(to: source)
try "#!/bin/sh\n[ \"$1\" = -R ] && [ \"$2\" = -200,50,120,80 ] || exit 2\ncase \"$6\" in */.*) exit 1 ;; esac\ncp \"$(dirname \"$0\")/source.png\" \"$6\"\n".write(to: stub, atomically: true, encoding: .utf8)
try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: stub.path)
let bounds = CGRect(x: -200, y: 0, width: 200, height: 300)
let fixed = region(from: CGPoint(x: -80, y: 130), to: CGPoint(x: -210, y: 50), within: bounds)
precondition(fixed == CGRect(x: -200, y: 50, width: 120, height: 80))
precondition(region(from: .zero, to: .zero, within: bounds).isEmpty)
let result = try capture(png, region: fixed, executable: stub.path)
precondition(result && files.contents(atPath: png.path) == data)
let existing = Data("original".utf8)
try existing.write(to: png)
do {
    _ = try capture(png, region: fixed, executable: stub.path)
    fatalError("overwritten")
} catch CocoaError.fileWriteFileExists {}
let cancelled = try capture(png, region: fixed, executable: "/usr/bin/false")
let remaining = try files.contentsOfDirectory(atPath: folder.path)
precondition(!cancelled && remaining.count == 3 && files.contents(atPath: png.path) == existing)
print("PNG OK")

var clicks = 0
let saved = try series(count: 3, capture: { index in
    try capture(folder.appendingPathComponent("frame-\(index).png"), region: fixed, executable: stub.path)
}, advance: { clicks += 1 })
precondition(saved == 3 && clicks == 2)
print("Fixed region OK")
