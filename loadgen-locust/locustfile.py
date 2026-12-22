"""Synthetic traffic for the petclinic demo. It goes through the frontend (Envoy) like a browser would,
so every request produces a full distributed trace: Envoy -> rest / visits -> Redis -> Kafka -> notification.

Environment:
  LOCUST_HOST         base URL of the frontend (default http://frontend)
  ERROR_RATE_WEIGHT   weight of the on-purpose error task (default 1, 0 = never)
"""
import os
import random
from datetime import date, timedelta

from locust import HttpUser, between, task

API = "/petclinic/api"
DESCRIPTIONS = ["Annual checkup", "Vaccination", "Dental cleaning", "Skin check", "Follow-up", "X-ray", "Deworming"]
ERROR_WEIGHT = int(os.getenv("ERROR_RATE_WEIGHT", "1"))


class PetclinicUser(HttpUser):
    wait_time = between(1, 5)

    def on_start(self):
        self.created_visits: list[int] = []
        self.owners: list[dict] = []
        self.vets: list[dict] = []
        self.refresh_reference_data()

    def refresh_reference_data(self):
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

    def random_pet(self):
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
        """Delete the visits created by this user, so the demo data does not grow forever."""
        if len(self.created_visits) > 3:
            visit_id = self.created_visits.pop(0)
            self.client.delete(f"{API}/visits/{visit_id}", name="DELETE /visits/{id}")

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
