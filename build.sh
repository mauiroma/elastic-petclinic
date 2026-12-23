#!/usr/bin/env bash
set -euo pipefail

# Every image is multi-arch, so it runs on x86 and arm64 (Apple Silicon minikube, Graviton/Axion) nodes alike.
# Override for a quick single-arch local build, e.g.: PLATFORM=linux/arm64 ./build.sh loadgen
PLATFORM="${PLATFORM:-linux/amd64,linux/arm64}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="${SCRIPT_DIR}"

REST_IMAGE="mauiroma/elastic-petclinic-rest-spring"
ENVOY_IMAGE="mauiroma/elastic-petclinic-angular-envoy"
VISITS_IMAGE="mauiroma/elastic-petclinic-visits-dotnet"
NOTIF_IMAGE="mauiroma/elastic-petclinic-visit-notification-go"
LOADGEN_IMAGE="mauiroma/elastic-petclinic-loadgen-locust"
BILLING_IMAGE="mauiroma/elastic-petclinic-billing-python"
CHAOS_IMAGE="mauiroma/elastic-petclinic-chaos-python"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

next_tag() {
  local image="$1"
  local latest
  latest=$(docker images "${image}" --format "{{.Tag}}" \
    | grep -E '^v[0-9]+$' \
    | sort -t v -k2 -n \
    | tail -1)

  if [[ -z "${latest}" ]]; then
    echo "v1"
  else
    echo "v$(( ${latest#v} + 1 ))"
  fi
}

# The default "docker" buildx driver cannot build several platforms: use a docker-container builder for those.
MULTIARCH_BUILDER="petclinic-multiarch"
ensure_multiarch_builder() {
  docker buildx inspect "${MULTIARCH_BUILDER}" >/dev/null 2>&1 \
    || docker buildx create --name "${MULTIARCH_BUILDER}" --driver docker-container >&2
}

build_and_push() {
  local image="$1"
  local context="$2"
  local platform="${3:-${PLATFORM}}"
  local tag
  tag=$(next_tag "${image}")

  # All progress goes to stderr: stdout is reserved for the tag (captured by $(...))
  {
    set -e   # errexit is not inherited by a command substitution: without it a failed build would go unnoticed
    echo ""
    echo "=== Building ${image}:${tag} for ${platform} ==="
    if [[ "${platform}" == *,* ]]; then
      # Multi-platform images cannot be loaded into the local daemon: they are built and pushed in one step.
      if ! ${PUSH}; then
        echo "ERROR: ${image} is multi-platform (${platform}) and needs --push" >&2
        exit 1
      fi
      ensure_multiarch_builder
      docker buildx build \
        --builder "${MULTIARCH_BUILDER}" \
        --platform "${platform}" \
        --tag "${image}:${tag}" \
        --push \
        "${context}"
      # Pull the variant for this host, so the next tag is computed from the local images
      docker pull "${image}:${tag}"
      echo "Published platforms: $(docker buildx imagetools inspect "${image}:${tag}" | awk '/Platform:/ {print $2}' | grep -v unknown | tr '\n' ' ')"
    else
      docker buildx build \
        --platform "${platform}" \
        --tag "${image}:${tag}" \
        --load \
        "${context}"

      if ${PUSH}; then
        echo "=== Pushing ${image}:${tag} ==="
        docker push "${image}:${tag}"
      else
        echo "=== Skipping push (use --push to publish) ==="
      fi

      local arch
      arch=$(docker inspect "${image}:${tag}" --format '{{.Architecture}}')
      echo "Published architecture: ${arch}"
      if [[ "${arch}" != "${platform#linux/}" ]]; then
        echo "ERROR: expected ${platform#linux/}, got ${arch}" >&2
        exit 1
      fi
    fi
  } >&2

  echo "${tag}"
}

# ---------------------------------------------------------------------------
# Usage: ./build.sh [--push] [frontend|visits|notification|billing|chaos|loadgen|rest]...
#   no image name  -> all images
#   --push         -> also push to Docker Hub (default: build only; required for multi-platform builds,
#                     use PLATFORM=linux/arm64 (or amd64) for a local single-arch build)
# No deploy is performed.
# ---------------------------------------------------------------------------
PUSH=false
BUILD_REST=false
BUILD_ENVOY=false
BUILD_VISITS=false
BUILD_NOTIF=false
BUILD_LOADGEN=false
BUILD_BILLING=false
BUILD_CHAOS=false
for arg in "$@"; do
  case "${arg}" in
    --push)   PUSH=true ;;
    rest)     BUILD_REST=true ;;
    frontend) BUILD_ENVOY=true ;;
    visits)   BUILD_VISITS=true ;;
    notification) BUILD_NOTIF=true ;;
    loadgen)  BUILD_LOADGEN=true ;;
    billing)  BUILD_BILLING=true ;;
    chaos)    BUILD_CHAOS=true ;;
    *) echo "Usage: $0 [--push] [frontend|visits|notification|billing|chaos|loadgen|rest]..." >&2; exit 1 ;;
  esac
done
if ! ${BUILD_REST} && ! ${BUILD_ENVOY} && ! ${BUILD_VISITS} && ! ${BUILD_NOTIF} && ! ${BUILD_LOADGEN} && ! ${BUILD_BILLING} && ! ${BUILD_CHAOS}; then
  BUILD_REST=true
  BUILD_ENVOY=true
  BUILD_VISITS=true
  BUILD_NOTIF=true
  BUILD_LOADGEN=true
  BUILD_BILLING=true
  BUILD_CHAOS=true
fi

REST_TAG=""
ENVOY_TAG=""
VISITS_TAG=""
NOTIF_TAG=""
LOADGEN_TAG=""
BILLING_TAG=""
CHAOS_TAG=""

if ${BUILD_ENVOY}; then
  ENVOY_TAG=$(build_and_push "${ENVOY_IMAGE}" "${ROOT_DIR}/angular")
fi

if ${BUILD_VISITS}; then
  VISITS_TAG=$(build_and_push "${VISITS_IMAGE}" "${ROOT_DIR}/visits-dotnet")
fi

if ${BUILD_NOTIF}; then
  NOTIF_TAG=$(build_and_push "${NOTIF_IMAGE}" "${ROOT_DIR}/visit-notification-go")
fi

if ${BUILD_BILLING}; then
  BILLING_TAG=$(build_and_push "${BILLING_IMAGE}" "${ROOT_DIR}/billing-python")
fi

if ${BUILD_CHAOS}; then
  CHAOS_TAG=$(build_and_push "${CHAOS_IMAGE}" "${ROOT_DIR}/chaos-python")
fi

if ${BUILD_LOADGEN}; then
  LOADGEN_TAG=$(build_and_push "${LOADGEN_IMAGE}" "${ROOT_DIR}/loadgen-locust")
fi

if ${BUILD_REST}; then
  REST_TAG=$(build_and_push "${REST_IMAGE}" "${ROOT_DIR}/rest-spring")
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
echo ""
echo "================================================="
if ${PUSH}; then echo "Built and pushed to Docker Hub:"; else echo "Built locally (NOT pushed):"; fi
[[ -n "${ENVOY_TAG}" ]]    && echo "  Envoy FE : ${ENVOY_IMAGE}:${ENVOY_TAG}"
[[ -n "${VISITS_TAG}" ]]   && echo "  Visits   : ${VISITS_IMAGE}:${VISITS_TAG}"
[[ -n "${NOTIF_TAG}" ]]    && echo "  Notific. : ${NOTIF_IMAGE}:${NOTIF_TAG}"
[[ -n "${BILLING_TAG}" ]]   && echo "  Billing  : ${BILLING_IMAGE}:${BILLING_TAG}"
[[ -n "${CHAOS_TAG}" ]]    && echo "  Chaos    : ${CHAOS_IMAGE}:${CHAOS_TAG}"
[[ -n "${LOADGEN_TAG}" ]]  && echo "  Loadgen  : ${LOADGEN_IMAGE}:${LOADGEN_TAG}"
[[ -n "${REST_TAG}" ]]     && echo "  REST     : ${REST_IMAGE}:${REST_TAG}"
echo ""
echo "To deploy:"
[[ -n "${ENVOY_TAG}" ]]    && echo "  kubectl set image deployment/frontend static=${ENVOY_IMAGE}:${ENVOY_TAG} -n petclinic"
[[ -n "${VISITS_TAG}" ]]   && echo "  kubectl set image deployment/visits   visits=${VISITS_IMAGE}:${VISITS_TAG}       -n petclinic"
[[ -n "${NOTIF_TAG}" ]]    && echo "  kubectl set image deployment/visit-notification visit-notification=${NOTIF_IMAGE}:${NOTIF_TAG} -n petclinic"
[[ -n "${BILLING_TAG}" ]]   && echo "  kubectl set image deployment/billing billing=${BILLING_IMAGE}:${BILLING_TAG} -n petclinic"
[[ -n "${CHAOS_TAG}" ]]    && echo "  kubectl set image deployment/chaos chaos=${CHAOS_IMAGE}:${CHAOS_TAG} -n petclinic"
[[ -n "${LOADGEN_TAG}" ]]  && echo "  kubectl set image deployment/loadgen locust=${LOADGEN_IMAGE}:${LOADGEN_TAG} -n petclinic"
[[ -n "${REST_TAG}" ]]     && echo "  kubectl set image deployment/rest     rest=${REST_IMAGE}:${REST_TAG}             -n petclinic"
exit 0
