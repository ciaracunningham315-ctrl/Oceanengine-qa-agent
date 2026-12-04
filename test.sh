#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PYTHONDONTWRITEBYTECODE=1
.venv/bin/python 'data/suite/评测与配置/validate_eval_suite.py'
(cd rag-service && ../.venv/bin/python -m pytest -q tests)
(cd eval && ../.venv/bin/python -m unittest discover -s tests -p 'test_*.py')
npm run check --prefix harness-server
npm test --prefix harness-server
(cd web-ui && node --test tests/businessText.test.mjs)
npm run build --prefix web-ui
if [[ "${1:-}" == "--browser" ]]; then
  npm run test:browser --prefix web-ui
fi
