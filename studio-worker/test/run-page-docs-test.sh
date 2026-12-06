#!/bin/sh
# Local only: fresh state, fake CAD (share-fakes.mjs), fake mail, wrangler dev on 127.0.0.1:18820, then page_docs_e2e.py
# (agent API + web app routes + serving) and page_docs_browser.mjs (headless Chrome: sandbox, menu, Studies dropdown).
# Never deploys, never sends mail, never talks to the live site, never uses a live token.
set -e
cd "$(dirname "$0")"
pkill -f "wrangler.pages.jsonc" 2>/dev/null || true; pkill -f "share-fakes.mjs" 2>/dev/null || true; sleep 1
rm -rf /tmp/cadsi-pagestest-state
node share-fakes.mjs > /tmp/cadsi-pagestest-fakes.log 2>&1 &
npx wrangler dev -c wrangler.pages.jsonc --ip 127.0.0.1 --port 18820 --inspector-port 19820 --persist-to /tmp/cadsi-pagestest-state > /tmp/cadsi-pagestest-dev.log 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18820/ && break; sleep 1; done
set +e
python3 page_docs_e2e.py; rc=$?
[ $rc -eq 0 ] && { node page_docs_browser.mjs; rc=$?; }
pkill -f "wrangler.pages.jsonc" 2>/dev/null || true; pkill -f "share-fakes.mjs" 2>/dev/null || true
exit $rc
