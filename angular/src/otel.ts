import { startBrowserSdk } from '@elastic/opentelemetry-browser';
import { environment } from './environments/environment';

declare global {
  interface Window {
    __elasticEnv?: { deploymentEnvironment?: string; serviceName?: string; peerService?: string };
  }
}

const endpoint = environment.OTEL_EXPORTER_OTLP_ENDPOINT.startsWith('/')
  ? window.location.origin + environment.OTEL_EXPORTER_OTLP_ENDPOINT
  : environment.OTEL_EXPORTER_OTLP_ENDPOINT;

// deploymentEnvironment is injected at runtime by nginx via env.js (window.__elasticEnv).
// This allows changing the environment without rebuilding the image.
const deploymentEnvironment = window.__elasticEnv?.deploymentEnvironment ?? 'production';

// Service names are injected at runtime via env.js (Helm values); build-time values are fallbacks.
const serviceName = window.__elasticEnv?.serviceName || environment.OTEL_SERVICE_NAME;
const peerService = window.__elasticEnv?.peerService || 'frontend-proxy';

startBrowserSdk({
  serviceName,
  exportConfig: { url: endpoint },
  resourceAttributes: {
    'deployment.environment': deploymentEnvironment,
  },
  // document-load creates resourceFetch/documentFetch spans for static assets
  // (JS, CSS) whose destination shows as the LoadBalancer IP instead of
  // the frontend proxy, polluting the service map. Navigation timing is still
  // reported on the logs signal by the navigation-timing instrumentation.
  disableInstrumentations: ['document-load'],
  instrumentations: {
    // Propagate traceparent to all URLs (same-origin works by default; this
    // covers any edge cases where the request is treated as cross-origin, e.g.
    // via an Ingress or LoadBalancer IP). Exclude the OTLP export path to
    // prevent the SDK from creating spans for its own telemetry calls.
    fetch: {
      propagateTraceHeaderCorsUrls: [/.*/],
      ignoreUrls: [/\/otel\//],
      applyCustomAttributesOnSpan: (span) => {
        span.setAttribute('peer.service', peerService);
      },
    },
    xhr: {
      propagateTraceHeaderCorsUrls: [/.*/],
      ignoreUrls: [/\/otel\//],
      applyCustomAttributesOnSpan: (span) => {
        span.setAttribute('peer.service', peerService);
      },
    },
  },
});
