#!/bin/sh
set -e

# Runtime settings for the EDOT Browser SDK (injected by Helm as env vars)
DEPLOYMENT_ENVIRONMENT="${DEPLOYMENT_ENVIRONMENT:-production}"
FRONTEND_SERVICE_NAME="${FRONTEND_SERVICE_NAME:-frontend}"
# service the browser calls (the Envoy proxy), used as peer.service on fetch/XHR spans
PEER_SERVICE_NAME="${PEER_SERVICE_NAME:-frontend-proxy}"

cat > /usr/share/nginx/html/petclinic/env.js << EOF
window.__elasticEnv = {
  deploymentEnvironment: "${DEPLOYMENT_ENVIRONMENT}",
  serviceName: "${FRONTEND_SERVICE_NAME}",
  peerService: "${PEER_SERVICE_NAME}"
};
EOF
echo "[10-set-env] Generated env.js (env=${DEPLOYMENT_ENVIRONMENT}, service=${FRONTEND_SERVICE_NAME}, peer=${PEER_SERVICE_NAME})"
