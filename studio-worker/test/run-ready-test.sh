#!/bin/sh
# Local only: fresh state, fake Access, in-memory CAD start, wrangler dev on 127.0.0.1:18808, then ready_e2e.py.
# Never deploys, never talks to the live site, never starts Docker.
set -e
cd "$(dirname "$0")"
pkill -f "wrangler.ready.jsonc" 2>/dev/null || true
pkill -f "ready-fakes.mjs" 2>/dev/null || true
sleep 1
rm -rf /tmp/cadsi-readytest-state
node ready-fakes.mjs > /tmp/cadsi-readytest-fakes.log 2>&1 &
npx wrangler dev -c wrangler.ready.jsonc --ip 127.0.0.1 --port 18808 --inspector-port 19808 --persist-to /tmp/cadsi-readytest-state > /tmp/cadsi-readytest-dev.log 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18808/ && break; sleep 1; done
python3 ready_e2e.py; rc=$?
pkill -f "wrangler.ready.jsonc" 2>/dev/null || true
pkill -f "ready-fakes.mjs" 2>/dev/null || true
exit $rc
