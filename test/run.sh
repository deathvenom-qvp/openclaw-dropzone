#!/bin/bash
# Unit tests with coverage, then end-to-end: a throwaway Gateway on port 18998 and headless Brave.
# Usage: test/run.sh [workspace parent dir]   (pass a network share to test saving there)
set -u
# The login shell may default to an older Node than the Gateway needs.
PATH="$(dirname "$(systemctl --user show openclaw-gateway -p ExecStart --value | grep -oE '/[^ ;]*/bin/node' | head -1)"):$PATH"
here=$(cd "$(dirname "$0")/.." && pwd)
oc=$(readlink -f ~/.openclaw/git-install/openclaw)
code=0
node --test --experimental-test-coverage "$here/test/unit.mjs" || code=1
w=$(mktemp -d ~/dropzone-test.XXXX)
ws=$(mktemp -d "${1:-$w}/dropzone-ws.XXXX")
gw() { ss -ltnp | grep "127.0.0.1:18998 " | grep -oE "pid=[0-9]+" | cut -d= -f2 | head -1; }
cleanup() {
  local p; p=$(gw); [ -n "$p" ] && kill "$p"
  for _ in $(seq 40); do [ -z "$(gw)" ] && break; sleep 1; done
  rm -rf -- "$w" "$ws"
}
[ -n "$(gw)" ] && { echo "port 18998 is in use"; rm -rf -- "$w" "$ws"; exit 1; }
trap cleanup EXIT
mkdir "$w/home" "$w/state" "$w/files" "$w/tmp"; chmod -R go-w "$w"
# Chromium's singleton socket lives in TMPDIR; the workspace path is too long for it.
export TMPDIR="$w/tmp"
cat > "$w/state/openclaw.json" <<J
{"gateway":{"mode":"local","port":18998,"bind":"loopback","auth":{"mode":"token","token":"testtoken-local-only"}},
 "agents":{"defaults":{"workspace":"$ws","model":{"primary":"mock/mock"}}},
 "plugins":{"entries":{"dropzone":{"config":{"maxMb":250}}}},
 "models":{"providers":{"mock":{"baseUrl":"http://127.0.0.1:9/v1","apiKey":"x","api":"openai-completions","models":[{"id":"mock","name":"mock","contextWindow":128000,"maxTokens":1000,"input":["text"],"reasoning":false,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}}]}}}}
J
run() { env -i HOME="$w/home" PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" OPENCLAW_STATE_DIR="$w/state" OPENCLAW_CONFIG_PATH="$w/state/openclaw.json" OPENCLAW_SKIP_CHANNELS=1 OPENCLAW_SKIP_CRON=1 OPENCLAW_DISABLE_BONJOUR=1 "$@"; }
run node "$oc/openclaw.mjs" plugins install --force --accept-capabilities "$here/package" 2>&1 | tail -2
(cd "$w" && run setsid node "$oc/dist/index.js" gateway --port 18998 > "$w/gw.log" 2>&1 &)
for _ in $(seq 60); do curl -sf -o /dev/null http://127.0.0.1:18998/ && break; sleep 1; done; sleep 6
python3 -I "$here/test/fixtures.py" "$w/files"
node "$here/test/new-chat.mjs" "$w" "$ws" "$oc"; c=$?; [ $c -ne 0 ] && code=1
node "$here/test/e2e.mjs" "$w" "$ws" "$oc" || code=1
[ -n "${KEEP_SHOTS:-}" ] && cp "$w"/*.png "$KEEP_SHOTS"/
grep -E "FATAL|dropzone.*(rror|fail)" "$w/gw.log" | grep -v "FailedCount=0" | head
exit $code
