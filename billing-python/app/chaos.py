"""Chaos flags: problems that can be switched on from the "Chaos" page of the app, to see them in Elastic.

The flags live in the `chaos` service (GET ${CHAOS_URL}/petclinic/api/chaos/flags). This module polls it from a daemon
thread and keeps the last known state, so a request never waits for it and a chaos outage never breaks billing.
CHAOS_URL empty or unset: chaos is fully disabled (every flag off, no polling).

The same answer carries `logLevels`: the log level to use at runtime for each service (null = the level configured at
startup). See "Runtime log level" below.

No OpenTelemetry code here (the operator injects the agent) and no dependency besides `requests`.
"""
import logging
import os
import random
import threading
import time

import requests

log = logging.getLogger("billing.chaos")

CHAOS_URL = os.getenv("CHAOS_URL", "").rstrip("/")
POLL_SECONDS = 3
WARN_EVERY_SECONDS = 10
LEAK_TICK_SECONDS = 5
LEAK_CAP_MB = 300

# key -> default parameter (None: the flag has no parameter)
FLAGS = {
    "billing.slow-invoice": 2000,    # ms slept before creating each invoice
    "billing.pay-fail": 100,         # % of the payments answered with HTTP 500
    "billing.consumer-pause": None,  # the Kafka consumer stops consuming (lag builds up)
    "billing.cpu-spike": 2,          # busy-loop threads
    "billing.memory-leak": 5,        # MB leaked every 5 s (capped)
}

_lock = threading.Lock()
_state: dict[str, tuple[bool, float | None]] = {key: (False, default) for key, default in FLAGS.items()}
_last_warn: dict[str, float] = {}
_stop = threading.Event()
_burners: list[tuple[threading.Thread, threading.Event]] = []
_leak: list[bytearray] = []


def enabled(key: str) -> bool:
    with _lock:
        return _state[key][0]


def param(key: str) -> float:
    with _lock:
        value = _state[key][1]
    return FLAGS[key] if value is None else value


def warn_active(key: str, message: str):
    """One WARNING per flag every WARN_EVERY_SECONDS at most, so a busy service does not flood the logs."""
    now = time.monotonic()
    with _lock:
        if now - _last_warn.get(key, -WARN_EVERY_SECONDS) < WARN_EVERY_SECONDS:
            return
        _last_warn[key] = now
    log.warning("CHAOS %s active: %s", key, message)


def invoice_delay_seconds() -> float:
    """billing.slow-invoice: seconds to sleep before creating an invoice (0 when the flag is off)."""
    if not enabled("billing.slow-invoice"):
        return 0.0
    ms = param("billing.slow-invoice")
    warn_active("billing.slow-invoice", f"delaying {ms:g} ms")
    return max(ms, 0) / 1000.0


def payment_should_fail() -> bool:
    """billing.pay-fail: true for `param`% of the payments while the flag is on."""
    if not enabled("billing.pay-fail"):
        return False
    percent = param("billing.pay-fail")
    if random.random() * 100 < percent:
        warn_active("billing.pay-fail", f"failing payments with HTTP 500 ({percent:g}% of them)")
        return True
    return False


def consumer_paused() -> bool:
    """billing.consumer-pause: true while the Kafka consumer must not consume."""
    if not enabled("billing.consumer-pause"):
        return False
    warn_active("billing.consumer-pause", "Kafka consumption paused, consumer lag is building up")
    return True


# ---------------------------------------------------------------------------------------------------------------------
# Background effects: CPU burners and memory leak
# ---------------------------------------------------------------------------------------------------------------------
def _burn(done: threading.Event):
    x = 0.0
    while not done.is_set():
        for _ in range(200_000):  # pure Python: it holds the GIL, so it really steals CPU from the service
            x = x * 1.0000001 + 1.0
        if x > 1e12:
            x = 0.0


def _apply_cpu():
    want = 0
    if enabled("billing.cpu-spike"):
        want = max(0, min(int(param("billing.cpu-spike")), os.cpu_count() or 1))
        if want:
            warn_active("billing.cpu-spike", f"{want} busy-loop thread(s) burning CPU")
    if want == len(_burners):
        return
    while _burners:
        thread, done = _burners.pop()
        done.set()
    for i in range(want):
        done = threading.Event()
        thread = threading.Thread(target=_burn, args=(done,), name=f"chaos-cpu-{i}", daemon=True)
        thread.start()
        _burners.append((thread, done))


def _leak_loop():
    while not _stop.wait(LEAK_TICK_SECONDS):
        if not enabled("billing.memory-leak"):
            if _leak:
                log.info("CHAOS billing.memory-leak released %d MB", sum(len(b) for b in _leak) // (1024 * 1024))
                _leak.clear()
            continue
        mb = max(int(param("billing.memory-leak")), 0)
        total = sum(len(b) for b in _leak) // (1024 * 1024)
        if total + mb > LEAK_CAP_MB:
            warn_active("billing.memory-leak", f"cap of {LEAK_CAP_MB} MB reached ({total} MB leaked), no more allocation")
            continue
        if mb:
            size = mb * 1024 * 1024
            block = bytearray(size)
            block[::4096] = bytes([1]) * (size // 4096)  # touch every page, so it really counts in the RSS
            _leak.append(block)
            warn_active("billing.memory-leak", f"leaking {mb} MB every {LEAK_TICK_SECONDS} s ({total + mb} MB so far)")


# ---------------------------------------------------------------------------------------------------------------------
# Runtime log level
# ---------------------------------------------------------------------------------------------------------------------
SERVICE = "billing"
_LEVELS = {"DEBUG": logging.DEBUG, "INFO": logging.INFO, "WARN": logging.WARNING, "ERROR": logging.ERROR}
_LOGGERS = ("billing", "uvicorn", "uvicorn.access", "uvicorn.error")  # always overridden, when they exist
_RESTRAINED = ("urllib3",)  # kept at INFO on purpose by main.py: never more verbose than that, even on a DEBUG override

_override: str | None = None  # override currently applied (None = the level configured at startup)
_original: dict | None = None  # levels remembered the first time an override is applied


def _snapshot() -> dict:
    """The levels to restore later: the root logger, every logger with an explicit level, the handlers with a level."""
    loggers = {"": logging.root.level}
    handlers: list[tuple[logging.Handler, int]] = []
    seen: set[int] = set()

    def add_handlers(logger: logging.Logger):
        for handler in logger.handlers:
            if handler.level != logging.NOTSET and id(handler) not in seen:
                seen.add(id(handler))
                handlers.append((handler, handler.level))

    add_handlers(logging.root)
    for name, logger in list(logging.root.manager.loggerDict.items()):
        if not isinstance(logger, logging.Logger):  # placeholder of a parent that was never created
            continue
        if logger.level != logging.NOTSET or name in _LOGGERS:
            loggers[name] = logger.level
        add_handlers(logger)
    return {"loggers": loggers, "handlers": handlers}


def _set_levels(target: int | None):
    """Apply `target` to everything remembered in `_original`; None puts the remembered levels back."""
    for name, original in _original["loggers"].items():
        if target is None:
            level = original
        elif name in _RESTRAINED:
            level = max(target, original)
        else:
            level = target
        logging.getLogger(name).setLevel(level)
    for handler, original in _original["handlers"]:
        handler.setLevel(original if target is None else target)


def _apply_log_level(levels):
    """Apply the `billing` entry of the `logLevels` object received from the chaos service (null / missing = default)."""
    global _override, _original
    raw = levels.get(SERVICE) if isinstance(levels, dict) else None
    wanted = None
    if raw is not None:
        wanted = str(raw).strip().upper()
        wanted = "WARN" if wanted == "WARNING" else wanted
        if wanted not in _LEVELS:
            log.warning("LOGLEVEL %s ignoring unknown level %r", SERVICE, raw)
            return
    if wanted == _override:
        return
    if _original is None:
        _original = _snapshot()
    current = logging.root.level
    target = _LEVELS[wanted] if wanted else None
    new = target if target is not None else _original["loggers"][""]
    if wanted is None:
        message = f"LOGLEVEL {SERVICE} back to default"
    else:
        message = f"LOGLEVEL {SERVICE} set to {wanted} (was {_override or 'default'})"
    stricter = new > current  # a stricter level would hide the message afterwards: say it first
    if stricter:
        log.warning(message)
    _set_levels(target)
    if not stricter:
        log.warning(message)
    _override = wanted


# ---------------------------------------------------------------------------------------------------------------------
# Poller
# ---------------------------------------------------------------------------------------------------------------------
def _refresh():
    r = requests.get(f"{CHAOS_URL}/petclinic/api/chaos/flags", timeout=2)
    r.raise_for_status()
    body = r.json()
    received = {f.get("key"): f for f in body.get("flags", [])}
    new_state = {}
    for key in FLAGS:
        flag = received.get(key) or {}
        value = flag.get("param")
        new_state[key] = (bool(flag.get("enabled")), float(value) if isinstance(value, (int, float)) else None)
    with _lock:
        old_state = dict(_state)
        _state.update(new_state)
    for key, (on, value) in new_state.items():
        if on != old_state[key][0]:
            log.info("CHAOS %s turned %s%s", key, "ON" if on else "OFF",
                     f" (param={value:g})" if on and value is not None else "")
    _apply_cpu()
    try:
        _apply_log_level(body.get("logLevels"))
    except Exception as e:  # a log-level problem is not a chaos outage
        log.warning("LOGLEVEL %s could not be applied: %s", SERVICE, e)


def _poll_loop():
    failing = False
    while not _stop.is_set():
        try:
            _refresh()
            if failing:
                log.info("Chaos service reachable again")
            failing = False
        except Exception as e:  # keep the last known state, never break the service
            if not failing:
                log.warning("Chaos service not reachable (%s), keeping the last known flags", e)
            failing = True
        _stop.wait(POLL_SECONDS)


def start():
    if not CHAOS_URL:
        log.info("CHAOS_URL not set: chaos flags disabled")
        return
    log.info("Chaos flags enabled: polling %s every %ds", CHAOS_URL, POLL_SECONDS)
    threading.Thread(target=_poll_loop, name="chaos-poller", daemon=True).start()
    threading.Thread(target=_leak_loop, name="chaos-leak", daemon=True).start()


def stop():
    _stop.set()
    for _, done in _burners:
        done.set()
    _burners.clear()
    _leak.clear()
