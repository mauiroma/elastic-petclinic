"""Invoices in Redis.

  invoice:seq              INCR counter used for ids
  invoice:{id}             JSON document of the invoice
  invoices:all             sorted set of ids, score = issue time (epoch seconds)
  invoice:visit:{visitId}  id of the invoice of a visit (SET NX: makes the consumer idempotent)
"""
import json
import logging
import time
from datetime import datetime, timezone

import redis

log = logging.getLogger("billing.store")


class InvoiceStore:
    def __init__(self, url: str):
        host, _, port = url.partition(":")
        self.r = redis.Redis(host=host, port=int(port or 6379), decode_responses=True)

    def create(self, visit_id: int, data: dict) -> dict | None:
        """Creates the invoice of a visit; returns None when it already exists (duplicate event)."""
        invoice_id = self.r.incr("invoice:seq")
        if not self.r.set(f"invoice:visit:{visit_id}", invoice_id, nx=True):
            log.info("Invoice for visit %s already exists, event ignored", visit_id)
            return None
        now = time.time()
        invoice = {
            "id": invoice_id,
            "visitId": visit_id,
            **data,
            "status": "issued",
            "issuedAt": datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="seconds"),
            "paidAt": None,
        }
        pipe = self.r.pipeline()
        pipe.set(f"invoice:{invoice_id}", json.dumps(invoice))
        pipe.zadd("invoices:all", {str(invoice_id): now})
        pipe.execute()
        log.info("Created invoice %s for visit %s: %s %.2f", invoice_id, visit_id, invoice["currency"], invoice["amount"])
        return invoice

    def get(self, invoice_id: int) -> dict | None:
        raw = self.r.get(f"invoice:{invoice_id}")
        return json.loads(raw) if raw else None

    def list(self, vet_id: int | None = None, pet_id: int | None = None, status: str | None = None) -> list[dict]:
        ids = self.r.zrevrange("invoices:all", 0, -1)
        raws = self.r.mget([f"invoice:{i}" for i in ids]) if ids else []
        items = [json.loads(x) for x in raws if x]
        result = [i for i in items
                  if (vet_id is None or i["vetId"] == vet_id)
                  and (pet_id is None or i["petId"] == pet_id)
                  and (status is None or i["status"] == status)]
        log.debug("Listing invoices vetId=%s petId=%s status=%s -> %d of %d", vet_id, pet_id, status, len(result), len(items))
        return result

    def pay(self, invoice_id: int) -> dict | None:
        invoice = self.get(invoice_id)
        if invoice is None:
            return None
        if invoice["status"] != "paid":
            invoice["status"] = "paid"
            invoice["paidAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            self.r.set(f"invoice:{invoice_id}", json.dumps(invoice))
            log.info("Invoice %s paid", invoice_id)
        return invoice

    def delete(self, invoice_id: int) -> bool:
        invoice = self.get(invoice_id)
        if invoice is None:
            return False
        pipe = self.r.pipeline()
        pipe.delete(f"invoice:{invoice_id}", f"invoice:visit:{invoice['visitId']}")
        pipe.zrem("invoices:all", str(invoice_id))
        pipe.execute()
        log.info("Deleted invoice %s", invoice_id)
        return True
