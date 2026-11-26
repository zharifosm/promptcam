#!/usr/bin/env bash
# Usage: scripts/bump-version.sh 1.0.1
# Every deployment MUST bump the version: the service worker serves the app shell
# cache-first, and a new VERSION is what makes phones download the update.
set -euo pipefail
v="${1:?usage: $0 <version>}"
cd "$(dirname "$0")/.."
sed -i.bak "s/^const VERSION = '[^']*'/const VERSION = '$v'/" sw.js && rm sw.js.bak
sed -i.bak "s/^export const APP_VERSION = '[^']*'/export const APP_VERSION = '$v'/" js/version.js && rm js/version.js.bak
grep -n "VERSION = " sw.js js/version.js
