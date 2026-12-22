"""Price list: the visit costs what the most expensive specialty of the vet costs."""
import logging

log = logging.getLogger("billing.pricing")

CURRENCY = "EUR"
BASE_PRICE = 40.0  # general visit (vet without specialties)
SPECIALTY_PRICES = {"radiology": 90.0, "dentistry": 80.0, "surgery": 120.0}


def price_for(specialties: list[str]) -> tuple[float, str]:
    """Returns (amount, label of the rule that was applied)."""
    known = {s.lower(): SPECIALTY_PRICES[s.lower()] for s in specialties if s.lower() in SPECIALTY_PRICES}
    if not known:
        log.debug("No priced specialty in %s: base price", specialties)
        return BASE_PRICE, "general visit"
    name, amount = max(known.items(), key=lambda kv: kv[1])
    log.debug("Specialties %s: most expensive is %s (%.2f)", specialties, name, amount)
    return amount, name
