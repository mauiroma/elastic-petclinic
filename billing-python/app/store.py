"""Invoices in Redis.

  invoice:seq              INCR counter used for ids
  invoice:{id}             JSON document of the invoice
  invoices:all             sorted set of ids, score = issue time (epoch seconds)
  invoice:visit:{visitId}  id of the invoice of a visit (SET NX: makes the consumer idempotent)
  summary:vets             set of the vet ids that have (or had) invoices
  summary:vet:{vetId}      hash with the aggregate of a vet: vetName, invoices, issued, paid (amounts in cents).
                           Updated in the same MULTI/EXEC as every create / pay / delete. Deleting a PAID invoice leaves
                           the totals untouched (history); deleting an unpaid one removes it from them.
"""
from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timezone

import redis

log = logging.getLogger("billing.store")


def _cents(amount: float) -> int:
    return round(amount * 100)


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
        self._aggregate(pipe, invoice, issued=1)
        pipe.execute()
        log.info("Created invoice %s for visit %s: %s %.2f", invoice_id, visit_id, invoice["currency"], invoice["amount"])
        return invoice

    def get(self, invoice_id: int) -> dict | None:
        raw = self.r.get(f"invoice:{invoice_id}")
        return json.loads(raw) if raw else None

    def list(self, vet_id: int | None = None, pet_id: int | None = None, status: str | None = None,
             visit_id: int | None = None) -> list[dict]:
        ids = self.r.zrevrange("invoices:all", 0, -1)
        raws = self.r.mget([f"invoice:{i}" for i in ids]) if ids else []
        items = [json.loads(x) for x in raws if x]
        result = [i for i in items
                  if (vet_id is None or i["vetId"] == vet_id)
                  and (pet_id is None or i["petId"] == pet_id)
                  and (status is None or i["status"] == status)
                  and (visit_id is None or i["visitId"] == visit_id)]
        log.debug("Listing invoices vetId=%s petId=%s status=%s visitId=%s -> %d of %d", vet_id, pet_id, status, visit_id, len(result), len(items))
        return result

    def pay(self, invoice_id: int) -> dict | None:
        key = f"invoice:{invoice_id}"
        with self.r.pipeline() as pipe:
            while True:
                try:
                    pipe.watch(key)  # a concurrent pay / delete of the same invoice restarts the loop
                    raw = pipe.get(key)
                    if raw is None:
                        return None
                    invoice = json.loads(raw)
                    if invoice["status"] == "paid":
                        return invoice
                    invoice["status"] = "paid"
                    invoice["paidAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
                    pipe.multi()
                    pipe.set(key, json.dumps(invoice))
                    self._aggregate(pipe, invoice, paid=1)
                    pipe.execute()
                    log.info("Invoice %s paid", invoice_id)
                    return invoice
                except redis.WatchError:
                    continue

    def delete(self, invoice_id: int) -> bool:
        key = f"invoice:{invoice_id}"
        with self.r.pipeline() as pipe:
            while True:
                try:
                    pipe.watch(key)
                    raw = pipe.get(key)
                    if raw is None:
                        return False
                    invoice = json.loads(raw)
                    pipe.multi()
                    pipe.delete(key, f"invoice:visit:{invoice['visitId']}")
                    pipe.zrem("invoices:all", str(invoice_id))
                    # A paid invoice is history: deleting it keeps it in the totals (invoices, issued, paid).
                    # An unpaid one never happened: it leaves the totals.
                    if invoice["status"] != "paid":
                        self._aggregate(pipe, invoice, issued=-1)
                    pipe.execute()
                    log.info("Deleted invoice %s", invoice_id)
                    return True
                except redis.WatchError:
                    continue

    @staticmethod
    def _aggregate(pipe, invoice: dict, issued: int = 0, paid: int = 0):
        """Adds (+1) or removes (-1) the invoice to the issued / paid totals of its vet."""
        key = f"summary:vet:{invoice['vetId']}"
        cents = _cents(invoice["amount"])
        pipe.sadd("summary:vets", invoice["vetId"])
        pipe.hset(key, "vetName", invoice["vetName"])
        pipe.hincrby(key, "invoices", issued)
        pipe.hincrby(key, "issued", cents * issued)
        pipe.hincrby(key, "paid", cents * paid)

    def summary(self) -> list[dict]:
        """Totals per vet (issued, paid, outstanding), read from the aggregates: no scan of the invoices."""
        vet_ids = sorted(int(v) for v in self.r.smembers("summary:vets"))
        pipe = self.r.pipeline(transaction=False)
        for v in vet_ids:
            pipe.hgetall(f"summary:vet:{v}")
        result = []
        for vet_id, h in zip(vet_ids, pipe.execute()):
            if not h or int(h.get("invoices", 0)) <= 0:
                continue
            issued, paid = int(h["issued"]) / 100, int(h["paid"]) / 100
            result.append({"vetId": vet_id, "vetName": h["vetName"], "invoices": int(h["invoices"]),
                           "issued": issued, "paid": paid, "outstanding": round(issued - paid, 2)})
        return result

    def rebuild_summary(self):
        """Builds the aggregates from the existing invoices, only if they do not exist yet (invoices created before
        the aggregates were introduced). It must never run again: paid invoices that were deleted still count in
        the totals, and they are no longer there to be recomputed."""
        if self.r.exists("summary:vets"):
            return
        pipe = self.r.pipeline()
        for v in self.r.smembers("summary:vets"):
            pipe.delete(f"summary:vet:{v}")
        pipe.delete("summary:vets")
        for i in self.list():
            self._aggregate(pipe, i, issued=1, paid=1 if i["status"] == "paid" else 0)
        pipe.execute()
        log.info("Summary rebuilt")
