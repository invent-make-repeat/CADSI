#!/bin/sh
# Rebuild viewer/viewer.js (committed) from viewer/src/main.js and three.js (MIT, https://threejs.org).
#   npm i three esbuild   (in any scratch folder)  then:  THREE_DIR=<that>/node_modules/three ./build-viewer.sh
set -e
cd "$(dirname "$0")"
: "${THREE_DIR:?set THREE_DIR to the three package folder}"
esbuild viewer/src/main.js --bundle --minify --format=iife --legal-comments=eof --outfile=viewer/viewer.js --alias:three="$THREE_DIR"
