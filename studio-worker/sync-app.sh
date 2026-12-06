#!/bin/sh
# Copy the CAD engine files from this repo into the Docker build context (container/app) and build cad-web into public/, keeping the fork's layout
# (RESOURCE_ROOT = /opt/cadsi). Read-only use of the fork; nothing in it is changed.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
R=$(cd "$HERE/.." && pwd)
D=$HERE/container/app
rm -rf "$D" && mkdir -p "$D/src"
rsync -a --exclude __pycache__ "$R/src/steve_desktop" "$D/src/"
rsync -a --exclude __pycache__ "$R/vendor" "$R/pdf-fonts" "$D/"
# The /docs tree (steve-docs package only: no samples, tests or scripts), read by steve_desktop/cad_docs.py.
mkdir -p "$D/tools/steve-docs"
rsync -a --exclude __pycache__ "$R/tools/steve-docs/steve_docs" "$D/tools/steve-docs/"
# The CAD SI web app (cad-web), built in the fork, served as static assets by the Worker.
( cd "$R/cad-web" && npm run build >/dev/null )
P=$HERE/public
rm -rf "$P" && cp -r "$R/cad-web/dist" "$P"
