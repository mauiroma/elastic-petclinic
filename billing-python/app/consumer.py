"""Kafka consumer: one invoice for every "visit created" event."""
import contextlib
import json
import logging
import os
import threading

import requests
from confluent_kafka import Consumer, KafkaException
from confluent_kafka.admin import AdminClient, NewTopic
# Only the API, provided by the operator's auto-instrumentation (it is NOT installed with the app: a copy in
# site-packages would clash with the agent's one). The Kafka auto-instrumentation links the consumer spans to
# the producer instead of making them children, so the parent context is extracted here to keep ONE trace.
try:
    from opentelemetry import propagate, trace
    from opentelemetry.trace import SpanKind
except ImportError:  # running without the agent (local dev): no tracing
    propagate = trace = SpanKind = None

from . import chaos
from .pricing import CURRENCY, price_for
from .store import InvoiceStore

log = logging.getLogger("billing.consumer")
tracer = trace.get_tracer("billing") if trace else None



def _consumer_span(topic: str, headers: dict):
    if tracer is None:
        return contextlib.nullcontext()
    return tracer.start_as_current_span(f"{topic} billing", context=propagate.extract(headers), kind=SpanKind.CONSUMER,
                                        attributes={"messaging.system": "kafka", "messaging.destination.name": topic,
                                                    "messaging.operation.type": "process"})


REST_URL = os.getenv("REST_URL", "http://rest").rstrip("/")


def _get_json(path: str):
    url = f"{REST_URL}/petclinic/api/{path}"
    log.debug("GET %s", url)
    try:
        r = requests.get(url, timeout=5)
        if r.status_code == 200:
            return r.json()
        log.warning("GET %s returned %s", url, r.status_code)
    except requests.RequestException as e:
        log.warning("GET %s failed: %s", url, e)
    return None


def build_invoice(event: dict) -> dict:
    pet = _get_json(f"pets/{event['petId']}") or {}
    owner = (_get_json(f"owners/{pet['ownerId']}") if pet.get("ownerId") else None) or {}
    vet = _get_json(f"vets/{event['vetId']}") or {}
    specialties = [s["name"] for s in vet.get("specialties", [])]
    amount, rule = price_for(specialties)
    return {
        "petId": event["petId"],
        "petName": pet.get("name") or f"#{event['petId']}",
        "ownerName": " ".join(filter(None, [owner.get("firstName"), owner.get("lastName")])) or None,
        "vetId": event["vetId"],
        "vetName": " ".join(filter(None, [vet.get("firstName"), vet.get("lastName")])) or f"#{event['vetId']}",
        "visitDate": event.get("date"),
        "description": event.get("description"),
        "rule": rule,
        "amount": amount,
        "currency": CURRENCY,
    }


def _ensure_topic(brokers: str, topic: str):
    admin = AdminClient({"bootstrap.servers": brokers})
    for name, future in admin.create_topics([NewTopic(topic, num_partitions=1, replication_factor=1)]).items():
        try:
            future.result()
            log.info("Topic %s created", name)
        except Exception as e:  # already exists (or broker not ready yet: the caller retries)
            if "TOPIC_ALREADY_EXISTS" not in str(e):
                raise


def run(store: InvoiceStore, stop: threading.Event):
    brokers = os.getenv("KAFKA_BROKERS", "localhost:9092")
    topic = os.getenv("KAFKA_TOPIC", "visits.created")
    group = os.getenv("KAFKA_GROUP", "billing")
    log.info("Billing consumer starting: brokers=%s topic=%s group=%s rest=%s", brokers, topic, group, REST_URL)

    while not stop.is_set():
        try:
            _ensure_topic(brokers, topic)
            break
        except Exception as e:
            log.warning("Kafka not ready (%s), retrying", e)
            stop.wait(3)

    consumer = Consumer({
        "bootstrap.servers": brokers,
        "group.id": group,
        "auto.offset.reset": "earliest",   # also bill the events published before the first start
        "enable.auto.commit": False,
        "topic.metadata.refresh.interval.ms": 5000,
    })
    consumer.subscribe([topic])
    log.info("Waiting for visit events on %s", topic)
    paused = False
    try:
        while not stop.is_set():
            # chaos flag billing.consumer-pause: pause the assigned partitions but keep calling poll(), so the consumer
            # stays in the group (no rebalance) and simply stops fetching: the lag builds up and is drained on resume
            if chaos.consumer_paused():
                assignment = consumer.assignment()
                if assignment:
                    consumer.pause(assignment)  # idempotent; repeated so a new assignment after a rebalance is paused too
                    paused = True
            elif paused:
                consumer.resume(consumer.assignment())
                paused = False
                log.info("Consumer resumed")
            msg = consumer.poll(1.0)
            if msg is None:
                continue
            if msg.error():
                log.warning("Kafka error: %s", msg.error())
                continue
            headers = {k: v.decode() for k, v in (msg.headers() or []) if v}
            with _consumer_span(msg.topic(), headers):
                log.info("Event received: topic=%s partition=%s offset=%s key=%s", msg.topic(), msg.partition(), msg.offset(), msg.key())
                try:
                    event = json.loads(msg.value())
                    log.debug("Event payload: %s", event)
                    delay = chaos.invoice_delay_seconds()  # chaos flag billing.slow-invoice
                    if delay:
                        stop.wait(delay)
                    store.create(event["visitId"], build_invoice(event))
                except (ValueError, KeyError) as e:
                    log.error("Discarding invalid event %r: %s", msg.value(), e)
                except Exception:
                    log.exception("Could not bill the event, it will be skipped")
            consumer.commit(message=msg, asynchronous=False)
    except KafkaException:
        log.exception("Consumer stopped")
    finally:
        consumer.close()
        log.info("Billing consumer stopped")
