#!/bin/sh
# Local only: fresh state, fake CAD (share-fakes.mjs), fake mail, wrangler dev on 127.0.0.1:18810, then share_e2e.py.
# Never deploys, never sends mail, never talks to the live site.
set -e
cd "$(dirname "$0")"
pkill -f "wrangler.share.jsonc" 2>/dev/null || true; pkill -f "share-fakes.mjs" 2>/dev/null || true; sleep 1
rm -rf /tmp/cadsi-sharetest-state
node share-fakes.mjs > /tmp/cadsi-sharetest-fakes.log 2>&1 &
npx wrangler dev -c wrangler.share.jsonc --ip 127.0.0.1 --port 18810 --inspector-port 19810 --persist-to /tmp/cadsi-sharetest-state > /tmp/cadsi-sharetest-dev.log 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18810/ && break; sleep 1; done
set +e
python3 share_e2e.py; rc=$?
pkill -f "wrangler.share.jsonc" 2>/dev/null || true; pkill -f "share-fakes.mjs" 2>/dev/null || true
exit $rc
