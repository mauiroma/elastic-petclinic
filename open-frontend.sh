#!/usr/bin/env bash
# Opens the PetClinic frontend in the browser through a kubectl port-forward.
# Usage: ./open-frontend.sh [local-port]   (default 8080)
# Env:   NAMESPACE (default petclinic)
set -euo pipefail

PORT="${1:-8080}"
NS="${NAMESPACE:-petclinic}"
URL="http://localhost:${PORT}/petclinic/"

command -v kubectl >/dev/null || { echo "kubectl not found" >&2; exit 1; }

if lsof -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port ${PORT} is already in use. Pick another one: $0 <port>" >&2
  exit 1
fi

kubectl get svc frontend -n "${NS}" >/dev/null

kubectl port-forward svc/frontend "${PORT}:80" -n "${NS}" &
PF=$!
trap 'kill ${PF} 2>/dev/null || true' EXIT INT TERM

# Wait until the app answers
for _ in $(seq 1 30); do
  if curl -fs -o /dev/null -m 2 "${URL}"; then break; fi
  kill -0 "${PF}" 2>/dev/null || { echo "port-forward failed" >&2; exit 1; }
  sleep 1
done

echo "Frontend ready: ${URL}   (Ctrl+C to stop)"
case "$(uname)" in
  Darwin) open "${URL}" ;;
  Linux)  xdg-open "${URL}" >/dev/null 2>&1 || true ;;
esac

wait "${PF}"
