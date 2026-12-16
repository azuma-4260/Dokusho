#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p ../../work
swiftc -module-cache-path ../../work/shot-cache Series.swift Capture.swift Selection.swift tests/main.swift -o ../../work/shotcheck
../../work/shotcheck
