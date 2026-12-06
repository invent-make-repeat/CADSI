#!/bin/sh
# Local only: fresh state, fake CAD (share-fakes.mjs), fake mail, wrangler dev on 127.0.0.1:18820, then product_e2e.py
# (routes and rules) and product_browser.mjs (headless Chrome: the Product view in the real app). Never deploys, never
# sends mail, never talks to the live site, never uses a live token.
set -e
cd "$(dirname "$0")"
pkill -f "wrangler.pages.jsonc" 2>/dev/null || true; pkill -f "share-fakes.mjs" 2>/dev/null || true; sleep 1
rm -rf /tmp/cadsi-producttest-state
node share-fakes.mjs > /tmp/cadsi-producttest-fakes.log 2>&1 &
npx wrangler dev -c wrangler.pages.jsonc --ip 127.0.0.1 --port 18820 --inspector-port 19820 --persist-to /tmp/cadsi-producttest-state > /tmp/cadsi-producttest-dev.log 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18820/ && break; sleep 1; done
set +e
python3 product_e2e.py; rc=$?
[ $rc -eq 0 ] && [ "${SKIP_BROWSER:-}" = "" ] && { node product_browser.mjs; rc=$?; }
pkill -f "wrangler.pages.jsonc" 2>/dev/null || true; pkill -f "share-fakes.mjs" 2>/dev/null || true
exit $rc
