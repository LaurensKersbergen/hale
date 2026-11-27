#!/bin/bash
# Checks that the app compiles: generates the Xcode project and builds it for the
# iOS Simulator without signing. Needs a Mac with Xcode 16 or newer and XcodeGen.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v xcodegen >/dev/null; then
  echo "XcodeGen is missing. Install it with: brew install xcodegen" >&2
  exit 1
fi

xcodegen --quiet
xcodebuild build -project Vitals.xcodeproj -target Vitals -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO -quiet
echo "The app builds."
