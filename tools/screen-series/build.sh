#!/bin/sh
set -eu
cd "$(dirname "$0")"
app="../../work/連続スクショ.app"
mkdir -p "$app/Contents/MacOS"
swiftc -module-cache-path ../../work/shot-cache Series.swift Capture.swift Setup.swift Selection.swift main.swift -o "$app/Contents/MacOS/ScreenSeries"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.dokusho.ScreenSeries</string>
<key>CFBundleName</key><string>連続スクショ</string>
<key>CFBundleExecutable</key><string>ScreenSeries</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force -s - "$app"
codesign --verify --strict "$app"
