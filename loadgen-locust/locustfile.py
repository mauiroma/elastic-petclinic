"""Synthetic traffic for the petclinic demo. It goes through the frontend (Envoy) like a browser would,
so every request produces a full distributed trace: Envoy -> rest / visits -> Redis -> Kafka -> notification.

Environment:
  LOCUST_HOST         base URL of the frontend (default http://frontend)
  ERROR_RATE_WEIGHT   weight of the on-purpose error task (default 1, 0 = never)
  BROWSER_TELEMETRY   true (default): also export the browser spans of every user, see browser.py
  CLOSE_ALL_INTERVAL  seconds between two "close everything" sweeps (default 600, 0 = never): every visit gets its
                      invoice paid and deleted, then the visit is deleted, so the data does not grow forever
"""
import os
import random
import time
from datetime import date, timedelta

from locust import HttpUser, between, task

from browser import BrowserSession

API = "/petclinic/api"
DESCRIPTIONS = ["Annual checkup", "Vaccination", "Dental cleaning", "Skin check", "Follow-up", "X-ray", "Deworming"]
ERROR_WEIGHT = int(os.getenv("ERROR_RATE_WEIGHT", "1"))
CLOSE_ALL_INTERVAL = int(os.getenv("CLOSE_ALL_INTERVAL", "600"))

# Shared by all the virtual users, so a sweep runs once per interval and not once per user.
_last_close_all = time.monotonic()


class PetclinicUser(HttpUser):
    wait_time = between(1, 5)

    def on_start(self):
        # Every virtual user is a different "browser" (user agent, IP, session, tab) and exports its browser spans.
        self.client = BrowserSession(base_url=self.host, request_event=self.environment.events.request,
                                     user=self, pool_manager=self.pool_manager)
        self.created_visits: list[int] = []
        self.owners: list[dict] = []
        self.vets: list[dict] = []
        self._last_refresh = 0.0
        self.refresh_reference_data()

    def refresh_reference_data(self):
        self._last_refresh = time.monotonic()
        with self.client.get(f"{API}/owners", name="GET /owners", catch_response=True) as r:
            if r.status_code == 200:
                self.owners = r.json()
            else:
                r.failure(f"owners: {r.status_code}")
        with self.client.get(f"{API}/vets", name="GET /vets", catch_response=True) as r:
            if r.status_code == 200:
                self.vets = r.json()
            else:
                r.failure(f"vets: {r.status_code}")

    def ensure_reference_data(self):
        """Reload owners/vets when they are missing (e.g. the REST service was not ready at start-up), at most every 10s."""
        if (self.owners and self.vets) or time.monotonic() - self._last_refresh < 10:
            return
        self.refresh_reference_data()

    def random_pet(self):
        self.ensure_reference_data()
        pets = [(o, p) for o in self.owners for p in (o.get("pets") or [])]
        return random.choice(pets) if pets else (None, None)

    @task(5)
    def open_home_page(self):
        self.client.get("/petclinic/", name="GET / (static app)")

    @task(6)
    def browse_owners(self):
        self.client.get(f"{API}/owners", name="GET /owners")
        owner, _ = self.random_pet()
        if owner:
            self.client.get(f"{API}/owners/{owner['id']}", name="GET /owners/{id}")

    @task(5)
    def search_owner_by_last_name(self):
        owner, _ = self.random_pet()
        if owner:
            self.client.get(f"{API}/owners", params={"lastName": owner["lastName"][:3]}, name="GET /owners?lastName")

    @task(6)
    def browse_vets_and_upcoming_visits(self):
        # What the "Veterinarians" page does: vets (REST) + upcoming visits (.NET) + pet names (REST)
        self.client.get(f"{API}/vets", name="GET /vets")
        self.client.get(f"{API}/visits", params={"upcoming": "true"}, name="GET /visits?upcoming")
        if self.vets:
            vet = random.choice(self.vets)
            with self.client.get(f"{API}/visits", params={"vetId": vet["id"], "upcoming": "true"},
                                 name="GET /visits?vetId", catch_response=True) as r:
                if r.status_code == 200:
                    for pet_id in {v["petId"] for v in r.json()}:
                        self.client.get(f"{API}/pets/{pet_id}", name="GET /pets/{id}")

    @task(4)
    def view_pet_visits(self):
        _, pet = self.random_pet()
        if pet:
            self.client.get(f"{API}/visits", params={"petId": pet["id"]}, name="GET /visits?petId")

    @task(4)
    def add_visit(self):
        """Choose a pet and a vet, create the visit (-> Redis -> Kafka -> visit-notification)."""
        _, pet = self.random_pet()
        if not pet or not self.vets:
            return
        vet = random.choice(self.vets)
        body = {
            "petId": pet["id"],
            "vetId": vet["id"],
            "date": (date.today() + timedelta(days=random.randint(1, 30))).isoformat(),
            "description": random.choice(DESCRIPTIONS),
        }
        with self.client.post(f"{API}/visits", json=body, name="POST /visits", catch_response=True) as r:
            if r.status_code == 201:
                self.created_visits.append(r.json()["id"])
            else:
                r.failure(f"create visit: {r.status_code} {r.text[:100]}")

    @task(3)
    def browse_invoices(self):
        """The Invoices page (billing service, Python): summary + list, and now and then a payment."""
        self.client.get(f"{API}/invoices/summary", name="GET /invoices/summary")
        with self.client.get(f"{API}/invoices", name="GET /invoices", catch_response=True) as r:
            if r.status_code == 200:
                unpaid = [i for i in r.json() if i["status"] != "paid"]
                if unpaid and random.random() < 0.3:
                    self.client.post(f"{API}/invoices/{random.choice(unpaid)['id']}/pay", name="POST /invoices/{id}/pay")

    @task(2)
    def invalid_visit(self):
        """A validation error (400) coming from the .NET service."""
        with self.client.post(f"{API}/visits", json={"petId": 1}, name="POST /visits (invalid)",
                              catch_response=True) as r:
            if r.status_code == 400:
                r.success()

    @task(2)
    def cleanup_visits(self):
        """Delete the visits created by this user, and pay + close their invoices, so the demo data does not grow forever."""
        if len(self.created_visits) > 3:
            visit_id = self.created_visits.pop(0)
            with self.client.delete(f"{API}/visits/{visit_id}", name="DELETE /visits/{id}", catch_response=True) as r:
                if r.status_code == 404:  # already closed by the periodic sweep
                    r.success()
            with self.client.get(f"{API}/invoices", params={"visitId": visit_id}, name="GET /invoices?visitId",
                                 catch_response=True) as r:
                if r.status_code != 200:
                    r.failure(f"invoices: {r.status_code}")
                    return
                invoices = r.json()
            for invoice in invoices:
                # The visit is over: the invoice is settled (paid) and then closed (deleted, it stays in the totals).
                if invoice["status"] != "paid":
                    self.client.post(f"{API}/invoices/{invoice['id']}/pay", name="POST /invoices/{id}/pay")
                self.client.delete(f"{API}/invoices/{invoice['id']}", name="DELETE /invoices/{id}")

    @task(1)
    def close_all_visits(self):
        """Every CLOSE_ALL_INTERVAL seconds (one user at a time): for every vet, pay + delete the invoices of all its
        visits and delete the visits (what the "Close all visits" button of the Veterinarians page does)."""
        global _last_close_all
        if CLOSE_ALL_INTERVAL <= 0 or time.monotonic() - _last_close_all < CLOSE_ALL_INTERVAL:
            return
        self.ensure_reference_data()
        _last_close_all = time.monotonic()  # set before the first request: the other users skip this round
        closed = 0
        for vet in self.vets:
            visits = self.client.get(f"{API}/visits", params={"vetId": vet["id"]}, name="GET /visits?vetId (sweep)")
            invoices = self.client.get(f"{API}/invoices", params={"vetId": vet["id"]}, name="GET /invoices?vetId (sweep)")
            if visits.status_code != 200 or invoices.status_code != 200:
                continue
            visit_ids = {v["id"] for v in visits.json()}
            for invoice in invoices.json():
                if invoice["visitId"] not in visit_ids:
                    continue
                if invoice["status"] != "paid":
                    self.client.post(f"{API}/invoices/{invoice['id']}/pay", name="POST /invoices/{id}/pay")
                self.client.delete(f"{API}/invoices/{invoice['id']}", name="DELETE /invoices/{id}")
            for visit_id in visit_ids:
                self.client.delete(f"{API}/visits/{visit_id}", name="DELETE /visits/{id}")
                closed += 1
        self.created_visits.clear()
        _last_close_all = time.monotonic()
        print(f"close-all sweep: {closed} visit(s) closed")

    @task(ERROR_WEIGHT)
    def trigger_error(self):
        """On-purpose server error (500) to feed error observability."""
        with self.client.get(f"{API}/trigger-error", name="GET /trigger-error", catch_response=True) as r:
            if r.status_code >= 500:
                r.success()

    @task(1)
    def unknown_pet(self):
        """404 from the REST service."""
        with self.client.get(f"{API}/pets/999999", name="GET /pets/{id} (404)", catch_response=True) as r:
            if r.status_code == 404:
                r.success()
