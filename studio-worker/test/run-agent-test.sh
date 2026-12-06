#!/bin/sh
# Local only: fresh state, fake Access + fake mail + fake CAD, wrangler dev on 127.0.0.1:18798, then agent_e2e.py and email_e2e.py. Never deploys, never sends mail.
set -e
cd "$(dirname "$0")"
pkill -f "wrangler.agent.jsonc" 2>/dev/null || true; pkill -f "agent-fakes.mjs" 2>/dev/null || true; sleep 1
rm -rf /tmp/cadsi-agenttest-state
node agent-fakes.mjs > /tmp/cadsi-agenttest-fakes.log 2>&1 &
npx wrangler dev -c wrangler.agent.jsonc --ip 127.0.0.1 --port 18798 --inspector-port 19798 --persist-to /tmp/cadsi-agenttest-state > /tmp/cadsi-agenttest-dev.log 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18798/ && break; sleep 1; done
python3 agent_e2e.py; rc=$?
[ $rc -eq 0 ] && { python3 email_e2e.py; rc=$?; }
pkill -f "wrangler.agent.jsonc" 2>/dev/null || true; pkill -f "agent-fakes.mjs" 2>/dev/null || true
exit $rc
