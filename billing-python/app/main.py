"""Billing service: invoices for the visits, built from the Kafka "visit created" events.

No OpenTelemetry code here: the service is auto-instrumented by the OpenTelemetry Operator
(annotation instrumentation.opentelemetry.io/inject-python, see helm/.../billing/deployment.yaml).
"""
import logging
import os
import threading
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI, HTTPException, Response

from . import chaos, consumer
from .store import InvoiceStore

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "DEBUG").upper(),
    format="%(asctime)s %(levelname)-5s [%(threadName)s] %(name)s - %(message)s",
)
logging.getLogger("urllib3").setLevel(logging.INFO)
log = logging.getLogger("billing")

store = InvoiceStore(os.getenv("REDIS_URL", "localhost:6379"))
stop = threading.Event()


@asynccontextmanager
async def lifespan(_: FastAPI):
    store.rebuild_summary()  # before the consumer starts, so it cannot race with it
    chaos.start()
    thread = threading.Thread(target=consumer.run, args=(store, stop), name="kafka-consumer", daemon=True)
    thread.start()
    yield
    stop.set()
    chaos.stop()
    thread.join(timeout=5)


app = FastAPI(title="petclinic billing", lifespan=lifespan)
api = APIRouter(prefix="/petclinic/api")


@app.get("/healthz")
def healthz():
    return {"status": "UP"}


@api.get("/invoices")
def list_invoices(vetId: int | None = None, petId: int | None = None, status: str | None = None,
                  visitId: int | None = None):
    return store.list(vetId, petId, status, visitId)


@api.get("/invoices/summary")
def summary():
    """Totals per vet (issued, paid, outstanding), from the aggregates kept in Redis (they include deleted paid invoices)."""
    return store.summary()


@api.get("/invoices/{invoice_id}")
def get_invoice(invoice_id: int):
    invoice = store.get(invoice_id)
    if invoice is None:
        log.warning("Invoice %s not found", invoice_id)
        raise HTTPException(404, "invoice not found")
    return invoice


@api.post("/invoices/{invoice_id}/pay")
def pay_invoice(invoice_id: int):
    if chaos.payment_should_fail():  # chaos flag billing.pay-fail
        raise HTTPException(500, "payment gateway error (chaos: billing.pay-fail)")
    invoice = store.pay(invoice_id)
    if invoice is None:
        raise HTTPException(404, "invoice not found")
    return invoice


@api.delete("/invoices/{invoice_id}", status_code=204)
def delete_invoice(invoice_id: int):
    if not store.delete(invoice_id):
        raise HTTPException(404, "invoice not found")
    return Response(status_code=204)


app.include_router(api)
