#!/bin/sh
# Local only: fresh state, wrangler dev (fr-dev.ts) on 127.0.0.1:18811, a Docker CAD container on 18091, then fast_restore_test.py.
# Usage: run-fast-restore-test.sh [image] [--files N]. Never deploys, never touches the live site.
set -e
cd "$(dirname "$0")"
pkill -f "wrangler.fr.jsonc" 2>/dev/null || true; sleep 1
rm -rf /tmp/cadsi-frtest-state
npx wrangler dev -c wrangler.fr.jsonc --ip 127.0.0.1 --port 18811 --inspector-port 19811 --persist-to /tmp/cadsi-frtest-state > /tmp/cadsi-frtest-dev.log 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18811/__fr/rows && break; sleep 1; done
set +e
python3 fast_restore_test.py "$@"; rc=$?
pkill -f "wrangler.fr.jsonc" 2>/dev/null || true
exit $rc
