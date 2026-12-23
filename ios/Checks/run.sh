#!/bin/bash
# Compiles the app's pairing and sync code on Linux and runs it against a Hale server.
# Apple Health, the Keychain and UIKit are replaced by the in-memory stand-ins in Fakes/.
# Hale/Wakeups.swift (background tasks, unlock, network) is iOS only and is not part of this check.
#
#   ios/Checks/run.sh <server url> <owner key>
#
# Needs a Swift 6 toolchain. The server must be empty: start one with a fresh DATA_DIR.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

for module in Combine Security HealthKit UIKit; do
  swiftc -suppress-warnings -swift-version 5 -parse-as-library -emit-library -static -emit-module \
    -module-name "$module" -emit-module-path "$out/$module.swiftmodule" -o "$out/lib$module.a" "$here/Fakes/$module.swift"
done

# On an iPhone zlib is part of the SDK. Here it is the system's own, when its header is installed;
# without it the app's code sends everything plain, and the check says so.
if [ -e /usr/include/zlib.h ]; then
  mkdir "$out/zlib"
  printf 'module zlib [system] {\n  header "/usr/include/zlib.h"\n  link "z"\n  export *\n}\n' > "$out/zlib/module.modulemap"
fi

swiftc -swift-version 5 -parse-as-library -module-name Hale -I "$out/zlib" -I "$out" -L "$out" \
  -lHealthKit -lSecurity -lUIKit -lCombine \
  "$here/../Hale/Connection.swift" "$here/../Hale/HealthReader.swift" "$here/../Hale/AppModel.swift" \
  "$here/Check.swift" -o "$out/check"

# The scenario is written for one home time zone: it includes a weigh-in "abroad", in Los Angeles.
TZ=Europe/Amsterdam "$out/check" "$@"
