#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

package_browser() {
  local name="$1"
  local manifest="$2"
  local out="$ROOT/packages/$name"

  rm -rf "$out"
  mkdir -p "$out/src"
  cp "$ROOT/src/contentScript.js" "$out/src/contentScript.js"
  cp "$ROOT/src/styles.css" "$out/src/styles.css"
  cp "$ROOT/manifests/$manifest" "$out/manifest.json"
}

package_browser "chrome-edge" "chrome-edge.json"
package_browser "firefox" "firefox.json"
package_browser "safari" "safari.json"

echo "Built browser packages under: $ROOT/packages"
