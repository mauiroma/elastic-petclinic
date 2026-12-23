"""Catalog and state of the chaos flags and of the runtime log levels.

The state (enabled + parameter of each flag) lives in a Redis hash, so it survives a restart of this service; if Redis is
not reachable it falls back to memory, so the Chaos page keeps working.
"""
import json
import logging
import threading
from datetime import datetime, timezone

import redis

log = logging.getLogger("chaos.flags")
STATE_KEY = "chaos:flags"
LEVELS_KEY = "chaos:loglevels"
# Services whose log level can be changed at runtime, and the levels they accept (None = keep the configured level)
LEVEL_SERVICES = ["rest", "visits", "billing", "notification"]
LEVELS = ["DEBUG", "INFO", "WARN", "ERROR"]

# key, service, title, description, paramName, paramDefault, paramMin, paramMax
_CATALOG = [
    # --- REST (Java)
    ("rest.latency", "rest", "Slow responses", "Adds a delay to every call of the REST service.", "ms", 1500, 10, 30000),
    ("rest.errors", "rest", "Random errors", "A percentage of the REST calls fail with HTTP 500.", "percent", 30, 1, 100),
    ("rest.n-plus-one", "rest", "N+1 queries", "Owner calls run many extra database queries (many DB spans per trace).", "queries", 25, 1, 500),
    ("rest.cpu-spike", "rest", "CPU spike", "Burns CPU with busy-loop threads.", "threads", 2, 1, 8),
    ("rest.memory-leak", "rest", "Memory leak", "Keeps allocating memory (capped at 300 MB, released when turned off).", "MB/5s", 5, 1, 50),
    # --- Visits (.NET)
    ("visits.redis-latency", "visits", "Slow Redis", "Adds a delay to every Redis operation of the visits service.", "ms", 300, 10, 30000),
    ("visits.redis-down", "visits", "Redis unreachable", "Visits operations fail as if Redis were down (HTTP 503).", None, None, None, None),
    ("visits.kafka-fail", "visits", "Kafka publish failure", "The visit is saved but its event is lost: no invoice, no notification.", None, None, None, None),
    ("visits.cpu-spike", "visits", "CPU spike", "Burns CPU with busy-loop threads.", "threads", 2, 1, 8),
    ("visits.memory-leak", "visits", "Memory leak", "Keeps allocating memory (capped at 300 MB, released when turned off).", "MB/5s", 5, 1, 50),
    # --- Billing (Python)
    ("billing.slow-invoice", "billing", "Slow invoice creation", "Delays the creation of every invoice (the Kafka lag grows).", "ms", 2000, 10, 60000),
    ("billing.pay-fail", "billing", "Payment failures", "A percentage of the invoice payments fail with HTTP 500.", "percent", 100, 1, 100),
    ("billing.consumer-pause", "billing", "Kafka consumer paused", "Billing stops consuming the visit events: the lag builds up.", None, None, None, None),
    ("billing.cpu-spike", "billing", "CPU spike", "Burns CPU with busy-loop threads.", "threads", 2, 1, 8),
    ("billing.memory-leak", "billing", "Memory leak", "Keeps allocating memory (capped at 300 MB, released when turned off).", "MB/5s", 5, 1, 50),
    # --- Notification (Go)
    ("notification.slow", "notification", "Slow notifications", "Delays the processing of every visit event.", "ms", 2000, 10, 60000),
    ("notification.poison", "notification", "Poison message", "Processing fails and the same event is retried forever: the partition is blocked.", None, None, None, None),
    ("notification.cpu-spike", "notification", "CPU spike", "Burns CPU with busy-loop goroutines.", "threads", 2, 1, 8),
    ("notification.memory-leak", "notification", "Memory leak", "Keeps allocating memory (capped at 300 MB, released when turned off).", "MB/5s", 5, 1, 50),
    # --- Frontend (Angular)
    ("frontend.js-error", "frontend", "JavaScript errors", "Throws an uncaught error on every navigation and every 15 s (browser errors in RUM).", None, None, None, None),
    ("frontend.slow-load", "frontend", "Slow page load", "Blocks the main thread on every navigation: worse LCP / INP web vitals.", "ms", 2500, 100, 10000),
]
SERVICES = ["rest", "visits", "billing", "notification", "frontend"]
CATALOG = {c[0]: c for c in _CATALOG}


class FlagError(ValueError):
    pass


class FlagStore:
    def __init__(self, redis_url: str):
        host, _, port = redis_url.partition(":")
        self._redis = redis.Redis(host=host or "localhost", port=int(port or 6379), decode_responses=True,
                                  socket_connect_timeout=1, socket_timeout=1)
        self._memory: dict[str, dict[str, str]] = {STATE_KEY: {}, LEVELS_KEY: {}}
        self._lock = threading.Lock()

    # -- persistence -------------------------------------------------------------------------------------------
    def _load(self, hash_key: str = STATE_KEY) -> dict[str, dict]:
        try:
            raw = self._redis.hgetall(hash_key)
        except redis.RedisError as exc:
            log.warning("Redis not available (%s): using the in-memory state", exc)
            raw = dict(self._memory[hash_key])
        return {k: json.loads(v) for k, v in raw.items()}

    def _save(self, key: str, state: dict, hash_key: str = STATE_KEY):
        payload = json.dumps(state)
        with self._lock:
            self._memory[hash_key][key] = payload
        try:
            self._redis.hset(hash_key, key, payload)
        except redis.RedisError as exc:
            log.warning("Redis not available (%s): %s kept in memory only", exc, key)

    # -- API ---------------------------------------------------------------------------------------------------
    def _view(self, key: str, state: dict | None) -> dict:
        _, service, title, description, param_name, default, pmin, pmax = CATALOG[key]
        state = state or {}
        enabled = bool(state.get("enabled", False))
        param = state.get("param") if param_name else None
        return {
            "key": key, "service": service, "title": title, "description": description,
            "enabled": enabled,
            "param": (param if param is not None else default) if param_name else None,
            "paramName": param_name, "paramDefault": default, "paramMin": pmin, "paramMax": pmax,
            "updatedAt": state.get("updatedAt"),
        }

    def all(self) -> list[dict]:
        state = self._load()
        return [self._view(key, state.get(key)) for key in CATALOG]

    def get(self, key: str) -> dict:
        if key not in CATALOG:
            raise KeyError(key)
        return self._view(key, self._load().get(key))

    def set(self, key: str, enabled: bool, param: float | None) -> dict:
        if key not in CATALOG:
            raise KeyError(key)
        _, _, _, _, param_name, default, pmin, pmax = CATALOG[key]
        current = self._load().get(key, {})
        if param is not None:
            if not param_name:
                raise FlagError(f"{key} has no parameter")
            if not pmin <= param <= pmax:
                raise FlagError(f"{key}: {param_name} must be between {pmin} and {pmax}")
        elif param_name:
            param = current.get("param", default)
        state = {"enabled": enabled, "param": param, "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        self._save(key, state)
        log.info("CHAOS flag %s %s%s", key, "ENABLED" if enabled else "disabled",
                 f" ({param_name}={param})" if param_name else "")
        return self._view(key, state)

    def reset(self) -> list[dict]:
        for key in CATALOG:
            if self._load().get(key, {}).get("enabled"):
                self.set(key, False, None)
        return self.all()

    # -- runtime log levels ------------------------------------------------------------------------------------
    def log_levels(self) -> dict[str, str | None]:
        """service -> "DEBUG" | "INFO" | "WARN" | "ERROR", or None = keep the level the service is configured with."""
        state = self._load(LEVELS_KEY)
        return {svc: state.get(svc, {}).get("level") for svc in LEVEL_SERVICES}

    def set_log_level(self, service: str, level: str | None) -> dict:
        if service not in LEVEL_SERVICES:
            raise KeyError(service)
        if level is not None:
            level = level.upper()
            if level not in LEVELS:
                raise FlagError(f"level must be one of {', '.join(LEVELS)} or null")
        state = {"level": level, "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        self._save(service, state, LEVELS_KEY)
        log.info("CHAOS log level of %s %s", service, f"set to {level}" if level else "back to default")
        return {"service": service, **state}

    def reset_log_levels(self) -> dict[str, str | None]:
        for service, level in self.log_levels().items():
            if level is not None:
                self.set_log_level(service, None)
        return self.log_levels()

