#!/bin/sh
# Local only: fresh state, fake Access, the real CAD SI CAD server in local Docker (behind a counting proxy),
# wrangler dev on 127.0.0.1:18799, then library_parts_e2e.py. Never deploys. KEEP=1 leaves everything running; SKIP_E2E=1 only starts it (for the browser check).
set -e
cd "$(dirname "$0")"
stop() {
  pkill -f "wrangler.libparts.jsonc" 2>/dev/null || true; pkill -f "agent-fakes.mjs" 2>/dev/null || true; pkill -f "cad-counter.mjs" 2>/dev/null || true
  sudo -n docker rm -f cadsi-libparts-cad >/dev/null 2>&1 || true
}
stop; sleep 1
rm -rf /tmp/cadsi-libparts-state
sudo -n docker run -d --name cadsi-libparts-cad -p 127.0.0.1:18092:8080 cadsi-studio-local:ste34 >/dev/null
node agent-fakes.mjs > /tmp/cadsi-libparts-fakes.log 2>&1 &
node cad-counter.mjs > /tmp/cadsi-libparts-counter.log 2>&1 &
npx wrangler dev -c wrangler.libparts.jsonc --ip 127.0.0.1 --port 18799 --inspector-port 19800 --persist-to /tmp/cadsi-libparts-state > /tmp/cadsi-libparts-dev.log 2>&1 &
for i in $(seq 1 90); do curl -s -o /dev/null http://127.0.0.1:18799/ && curl -s -o /dev/null http://127.0.0.1:18092/health && break; sleep 1; done
set +e
if [ "$SKIP_E2E" = "1" ]; then rc=0; else python3 library_parts_e2e.py; rc=$?; fi
[ "$KEEP" = "1" ] || stop
exit $rc
