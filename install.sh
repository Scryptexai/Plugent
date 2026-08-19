#!/usr/bin/env bash
#
# One-click installer for the Plugent Agent Orchestration Platform.
#
#   ./install.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

echo "==> [1/4] Memasang dependencies (npm workspaces)…"
npm install --no-audit --no-fund

echo "==> [2/4] Membangun packages (kernel, forge, runtime, telegram, server)…"
npm run build

echo "==> [3/4] Bootstrap project contoh…"
if [ ! -d "projects/demo" ]; then
  node bin/agent-platform-bootstrap.js projects/demo --project-name "My Agent Team (Demo)"
fi

echo "==> [4/4] Menautkan CLI (agent-platform-*)…"
mkdir -p "$HOME/.local/bin" 2>/dev/null || true
if command -v npm >/dev/null 2>&1; then
  npm link 2>/dev/null >/dev/null && echo "    CLI tersedia: agent-platform-bootstrap, agent-platform-start" || echo "    (npm link dilewati — pakai: node bin/agent-platform-start.js)"
fi

cat <<'EOF'

✅ Plugent terinstall!

Mulai:
  agent-platform-start --project projects/demo
  # atau
  npm run demo

Dashboard:  http://localhost:3001
Bootstrap project baru:
  agent-platform-bootstrap /path/to/project --project-name "My Agent Team"

EOF
