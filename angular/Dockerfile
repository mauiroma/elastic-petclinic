# Static-only frontend image: serves the Angular SPA behind Envoy (see helm chart).
# Serves the Angular SPA on :8081; routing, REST proxying and tracing are done by Envoy.
ARG DOCKER_HUB="docker.io"
ARG NGINX_VERSION="1.27-alpine"
ARG NODE_VERSION="24-alpine"

# The compiled SPA is static: build it once on the build host, no emulation
FROM --platform=$BUILDPLATFORM $DOCKER_HUB/library/node:$NODE_VERSION AS build

COPY . /workspace/

ARG NPM_REGISTRY=" https://registry.npmjs.org"

RUN echo "registry = \"$NPM_REGISTRY\"" > /workspace/.npmrc                              && \
    cd /workspace/                                                                       && \
    npm ci                                                                               && \
    npm run build -- --configuration production

FROM $DOCKER_HUB/nginxinc/nginx-unprivileged:$NGINX_VERSION AS runtime

COPY --from=build /workspace/dist/browser/ /usr/share/nginx/html/petclinic/
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY docker-entrypoint.d/10-set-env.sh /docker-entrypoint.d/10-set-env.sh

USER root
RUN chmod +x /docker-entrypoint.d/10-set-env.sh && \
    chmod a+rwx /usr/share/nginx/html/petclinic
USER nginx

EXPOSE 8081
