#!/usr/bin/env bash
# Copies only the files a static host needs into dist/site and zips them.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist/site
cp -r index.html manifest.webmanifest sw.js css js icons dist/site/
touch dist/site/.nojekyll   # GitHub Pages: serve files as-is
(cd dist/site && zip -qr ../promptcam-site.zip .)
echo "dist/site ready ($(du -sh dist/site | cut -f1)), dist/promptcam-site.zip"
