"""Makes every Locust virtual user look like a different browser user, like the ones of the real Angular app.

For each user:
  * a browser profile (user agent, browser name/version/platform/language/mobile), a public client IP
    (X-Forwarded-For), a session id and a tab id;
  * every API call carries a W3C `traceparent` and a client (browser) span is exported to the OTLP endpoint behind
    Envoy (/otel/v1/traces), with the same resource attributes the EDOT browser SDK (webjs) sends. The trace then
    starts in `petclinic.frontend` (browser) -> `petclinic.frontend-proxy` (Envoy) -> backends, as for a real user;
  * every page load (GET of an SPA page) also exports, to /otel/v1/logs, the `browser.navigation_timing` and
    `browser.web_vital` (fcp, lcp, cls, inp) log events of the EDOT browser SDK. They feed the "[RUM OTel] Page Load &
    WebVitals" dashboard of the RUM OpenTelemetry Assets integration. The values are synthetic (slower on mobile).

Environment:
  BROWSER_TELEMETRY   true (default) / false: export the browser spans and page-load logs (headers are always sent)
  PUBLIC_URL          what the "browser" believes the site address is (url.full), default http://petclinic.test
"""
import os
import random
import threading
import time
import uuid
from urllib.parse import urlsplit

import gevent
import requests
from locust.clients import HttpSession

TELEMETRY = os.getenv("BROWSER_TELEMETRY", "true").lower() == "true"
PUBLIC_URL = os.getenv("PUBLIC_URL", "http://petclinic.test").rstrip("/")
FLUSH_SECONDS = 2

# name, version, platform, mobile, language, user agent
PROFILES = [
    ("Chrome", "159.0.0.0", "macOS", False, "en-GB",
     "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"),
    ("Chrome", "158.0.0.0", "Windows", False, "en-US",
     "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"),
    ("Chrome", "157.0.0.0", "Linux", False, "de-DE",
     "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"),
    ("Firefox", "140.0", "Windows", False, "it-IT",
     "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0"),
    ("Firefox", "139.0", "Linux", False, "fr-FR",
     "Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0"),
    ("Safari", "19.2", "macOS", False, "en-US",
     "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Safari/605.1.15"),
    ("Safari", "19.2", "iOS", True, "es-ES",
     "Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Mobile/15E148 Safari/604.1"),
    ("Chrome", "159.0.0.0", "Android", True, "pt-BR",
     "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36"),
    ("Edge", "159.0.0.0", "Windows", False, "en-GB",
     "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0"),
]
# SPA routes a page load can land on, with their weight
PAGES = [("/petclinic/", 5), ("/petclinic/owners", 3), ("/petclinic/vets", 3), ("/petclinic/invoices", 2),
         ("/petclinic/pettypes", 1)]
# web vitals rating thresholds (good, poor), as in the web-vitals library
VITAL_THRESHOLDS = {"fcp": (1800, 3000), "lcp": (2500, 4000), "cls": (0.1, 0.25), "inp": (200, 500)}
NAV_SCOPE = "@opentelemetry/browser-instrumentation/navigation-timing"
VITALS_SCOPE = "@opentelemetry/browser-instrumentation/web-vitals"
SCOPE_VERSION = "0.12.1"

# first octets of public ranges: never a private / reserved address
PUBLIC_FIRST_OCTETS = [2, 5, 31, 37, 46, 62, 77, 81, 85, 93, 109, 151, 176, 185, 193, 213]


def _attr(key, value):
    if isinstance(value, bool):
        return {"key": key, "value": {"boolValue": value}}
    if isinstance(value, int):
        return {"key": key, "value": {"intValue": str(value)}}
    if isinstance(value, float):
        return {"key": key, "value": {"doubleValue": value}}
    return {"key": key, "value": {"stringValue": str(value)}}


class BrowserIdentity:
    """Who the virtual user is: browser, address, session."""

    def __init__(self):
        self.name, self.version, self.platform, self.mobile, self.language, self.user_agent = random.choice(PROFILES)
        self.ip = ".".join(str(n) for n in (random.choice(PUBLIC_FIRST_OCTETS), random.randint(0, 255),
                                            random.randint(0, 255), random.randint(1, 254)))
        self.session_id = str(uuid.uuid4())
        self.tab_id = str(uuid.uuid4())
        self.sequence = 0

    def headers(self) -> dict:
        return {"User-Agent": self.user_agent, "X-Forwarded-For": self.ip,
                "Accept-Language": f"{self.language},en;q=0.8"}

    def resource(self) -> dict:
        return {"attributes": [
            _attr("service.name", "petclinic.frontend"),
            _attr("deployment.environment", "demo"),
            _attr("telemetry.sdk.language", "webjs"),
            _attr("telemetry.sdk.name", "opentelemetry"),
            _attr("telemetry.sdk.version", "3.1.2"),
            _attr("telemetry.distro.name", "elastic"),
            _attr("telemetry.distro.version", "1.1.0"),
            _attr("process.runtime.name", "browser"),
            _attr("browser.name", self.name),
            _attr("browser.version", self.version),
            _attr("browser.platform", self.platform),
            _attr("browser.mobile", self.mobile),
            _attr("browser.language", self.language),
            _attr("user_agent.original", self.user_agent),
        ]}


class BrowserSession(HttpSession):
    """HttpSession that behaves like the browser of one user (see the module docstring)."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.identity = BrowserIdentity()
        self.headers.update(self.identity.headers())
        self._spans: list[dict] = []
        self._logs: list[tuple[str, dict]] = []  # (scope name, log record)
        self._navigation_id = 0
        self._lock = threading.Lock()
        self._exporter = requests.Session()
        self._flusher = gevent.spawn(self._flush_loop) if TELEMETRY else None

    def request(self, method, url, name=None, **kwargs):
        path = urlsplit(url).path
        if not path.startswith("/petclinic/api"):
            response = super().request(method, url, name=name, **kwargs)
            if TELEMETRY and method.upper() == "GET" and path.startswith("/petclinic/") and "." not in path.rsplit("/", 1)[-1]:
                self._page_load()
            return response
        trace_id, span_id = uuid.uuid4().hex, uuid.uuid4().hex[:16]
        headers = dict(kwargs.pop("headers", None) or {})
        headers["traceparent"] = f"00-{trace_id}-{span_id}-01"
        start = time.time_ns()
        response = super().request(method, url, name=name, headers=headers, **kwargs)
        if TELEMETRY:
            self._record(method, response, trace_id, span_id, start, time.time_ns())
        return response

    def _record(self, method, response, trace_id, span_id, start, end):
        ident = self.identity
        ident.sequence += 1
        full_url = PUBLIC_URL + (response.request.path_url if response.request is not None else "")
        host = urlsplit(PUBLIC_URL)
        status = response.status_code
        span = {
            "traceId": trace_id, "spanId": span_id, "name": method, "kind": 3,  # CLIENT
            "startTimeUnixNano": str(start), "endTimeUnixNano": str(end),
            "attributes": [
                _attr("http.request.method", method),
                _attr("http.response.status_code", status),
                _attr("url.full", full_url),
                _attr("server.address", host.hostname or ""),
                _attr("server.port", host.port or (443 if host.scheme == "https" else 80)),
                _attr("peer.service", "petclinic.frontend-proxy"),
                _attr("session.id", ident.session_id),
                _attr("session.sequence", ident.sequence),
                _attr("browser.tab.id", ident.tab_id),
            ],
            "status": {"code": 2} if status >= 500 else {"code": 0},
        }
        with self._lock:
            self._spans.append(span)

    def _page_load(self):
        """The user opened the app: export the navigation timing and the web vitals of that page load."""
        ident = self.identity
        slow = 2.5 if ident.mobile else 1.0
        route = random.choices([p for p, _ in PAGES], weights=[w for _, w in PAGES])[0]
        full_url = PUBLIC_URL + route
        self._navigation_id += 1
        # milliseconds since the navigation start, increasing like the real PerformanceNavigationTiming entry
        dom_interactive = random.lognormvariate(4.6, 0.5) * slow
        dcl_start = dom_interactive + random.uniform(0.2, 3)
        dcl_end = dcl_start + random.uniform(0.5, 8)
        dom_complete = dcl_end + random.uniform(10, 150) * slow
        load_end = dom_complete + random.uniform(0.2, 2)
        nav_type = random.choices(["navigate", "reload", "back_forward"], weights=[8, 2, 1])[0]
        now = time.time_ns()

        def common():
            ident.sequence += 1
            return [_attr("session.id", ident.session_id), _attr("session.sequence", ident.sequence),
                    _attr("browser.tab.id", ident.tab_id), _attr("url.full", full_url), _attr("url.template", route)]

        records = [(NAV_SCOPE, self._log("browser.navigation_timing", now, common() + [
            _attr("browser.navigation_timing.type", nav_type),
            _attr("browser.navigation_timing.redirect_count", 0),
            _attr("browser.navigation_timing.unload_event_start", 0),
            _attr("browser.navigation_timing.unload_event_end", 0),
            _attr("browser.navigation_timing.dom_interactive", round(dom_interactive, 1)),
            _attr("browser.navigation_timing.dom_content_loaded_event_start", round(dcl_start, 1)),
            _attr("browser.navigation_timing.dom_content_loaded_event_end", round(dcl_end, 1)),
            _attr("browser.navigation_timing.dom_complete", round(dom_complete, 1)),
            _attr("browser.navigation_timing.load_event_start", round(dom_complete, 1)),
            _attr("browser.navigation_timing.load_event_end", round(load_end, 1)),
        ]))]

        fcp = random.lognormvariate(6.3, 0.45) * slow
        vitals = {"fcp": fcp, "lcp": fcp + random.lognormvariate(5.2, 0.8) * slow,
                  "cls": random.choice([0.0, 0.0, 0.0, random.uniform(0.001, 0.4)])}
        if random.random() < 0.6:  # INP only exists once the user interacted with the page
            vitals["inp"] = random.lognormvariate(4.6, 0.7) * slow
        for vital, value in vitals.items():
            good, poor = VITAL_THRESHOLDS[vital]
            rating = "good" if value <= good else "needs-improvement" if value <= poor else "poor"
            value = round(value, 4) if vital == "cls" else int(value)
            records.append((VITALS_SCOPE, self._log("browser.web_vital", now, common() + [
                _attr("browser.web_vital.name", vital),
                _attr("browser.web_vital.value", value),
                _attr("browser.web_vital.delta", value),
                _attr("browser.web_vital.rating", rating),
                _attr("browser.web_vital.id", f"v6-{now // 1_000_000}-{random.getrandbits(44)}"),
                _attr("browser.web_vital.navigation_id", self._navigation_id),
                _attr("browser.web_vital.navigation_type", nav_type),
            ])))
        with self._lock:
            self._logs.extend(records)

    @staticmethod
    def _log(event_name, time_ns, attributes):
        return {"timeUnixNano": str(time_ns), "observedTimeUnixNano": str(time_ns), "severityNumber": 9,
                "eventName": event_name, "attributes": attributes}

    def _flush_loop(self):
        while True:
            gevent.sleep(FLUSH_SECONDS)
            self._flush()

    def _flush(self):
        with self._lock:
            spans, self._spans = self._spans, []
            logs, self._logs = self._logs, []
        self._flush_logs(logs)
        if not spans:
            return
        body = {"resourceSpans": [{
            "resource": self.identity.resource(),
            "scopeSpans": [{"scope": {"name": "@opentelemetry/browser-instrumentation/xhr", "version": "0.12.1"},
                            "spans": spans}],
        }]}
        try:  # like a browser: fire and forget, a lost batch is not an error of the test
            self._exporter.post(f"{self.base_url}/otel/v1/traces", json=body, timeout=5)
        except requests.RequestException:
            pass

    def _flush_logs(self, logs):
        if not logs:
            return
        by_scope: dict[str, list[dict]] = {}
        for scope, record in logs:
            by_scope.setdefault(scope, []).append(record)
        body = {"resourceLogs": [{
            "resource": self.identity.resource(),
            "scopeLogs": [{"scope": {"name": scope, "version": SCOPE_VERSION}, "logRecords": records}
                          for scope, records in by_scope.items()],
        }]}
        try:
            self._exporter.post(f"{self.base_url}/otel/v1/logs", json=body, timeout=5)
        except requests.RequestException:
            pass

    def close(self):
        if self._flusher:
            self._flusher.kill()
            self._flush()
        super().close()
