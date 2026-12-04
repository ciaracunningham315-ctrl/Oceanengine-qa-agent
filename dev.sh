#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ "${1:-}" == "--install" ]]; then
  if [[ ! -x .venv/bin/python ]]; then
    candidates=("${PYTHON:-python3}" python3.13 python3.12 python3.11 /opt/anaconda3/bin/python)
    for candidate in "${candidates[@]}"; do
      if "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
        "$candidate" -m venv .venv
        break
      fi
    done
    [[ -x .venv/bin/python ]] || { echo "请安装 Python 3.11+ 或设置 PYTHON 后重试。" >&2; exit 1; }
  fi
  .venv/bin/python -m pip install -r rag-service/requirements.txt -r scripts/requirements-test.txt
  npm ci --prefix harness-server
  npm ci --prefix web-ui
  shift
fi
if [[ ! -x .venv/bin/python || ! -x web-ui/node_modules/.bin/vite || ! -x harness-server/node_modules/.bin/tsx ]]; then
  echo "请先运行 ./dev.sh --install 安装依赖。" >&2
  exit 1
fi
exec .venv/bin/python scripts/serve.py "$@"
