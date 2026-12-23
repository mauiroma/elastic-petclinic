"""Chaos service: feature flags that switch on/off failures of the other services (latency, errors, Redis/Kafka problems,
CPU, memory, ...). The Chaos page of the app drives it; every service polls GET /petclinic/api/chaos/flags.

No OpenTelemetry code here: the service is auto-instrumented by the OpenTelemetry Operator
(annotation instrumentation.opentelemetry.io/inject-python, see helm/.../chaos/deployment.yaml).
"""
import logging
import os

from fastapi import APIRouter, FastAPI, HTTPException
from pydantic import BaseModel

from .flags import FlagError, FlagStore

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)-5s [%(threadName)s] %(name)s - %(message)s",
)
log = logging.getLogger("chaos")

store = FlagStore(os.getenv("REDIS_URL", "localhost:6379"))
app = FastAPI(title="petclinic chaos")
api = APIRouter(prefix="/petclinic/api/chaos")


class FlagUpdate(BaseModel):
    enabled: bool
    param: float | None = None


@app.get("/healthz")
def healthz():
    return {"status": "UP"}


@api.get("/flags")
def list_flags():
    return {"flags": store.all()}


@api.get("/flags/{key}")
def get_flag(key: str):
    try:
        return store.get(key)
    except KeyError:
        raise HTTPException(404, "unknown flag")


@api.put("/flags/{key}")
def set_flag(key: str, update: FlagUpdate):
    try:
        return store.set(key, update.enabled, update.param)
    except KeyError:
        raise HTTPException(404, "unknown flag")
    except FlagError as exc:
        raise HTTPException(400, str(exc))


@api.post("/reset")
def reset():
    log.info("CHAOS reset: every flag turned off")
    return {"flags": store.reset()}


app.include_router(api)
