// visit-notification: consumes "visit created" events from Kafka and notifies the veterinarian.
// The "notification" is a log line, also kept in Redis for the last hour and served on /petclinic/api/notifications.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/segmentio/kafka-go"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
)

type visitEvent struct {
	EventType   string `json:"eventType"`
	VisitID     int    `json:"visitId"`
	PetID       int    `json:"petId"`
	VetID       int    `json:"vetId"`
	Date        string `json:"date"`
	Description string `json:"description"`
	CreatedAt   string `json:"createdAt"`
}

// kafkaHeaders lets the W3C propagator read traceparent/tracestate from a Kafka message.
type kafkaHeaders []kafka.Header

func (h kafkaHeaders) Get(key string) string {
	for _, x := range h {
		if strings.EqualFold(x.Key, key) {
			return string(x.Value)
		}
	}
	return ""
}
func (h kafkaHeaders) Set(string, string) {}
func (h kafkaHeaders) Keys() []string {
	keys := make([]string, 0, len(h))
	for _, x := range h {
		keys = append(keys, x.Key)
	}
	return keys
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

var ready atomic.Bool

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	shutdownOtel, logger := setupTelemetry(ctx)
	slog.SetDefault(logger)
	startChaos(ctx) // chaos flags (CHAOS_URL), disabled when unset

	brokers := strings.Split(env("KAFKA_BROKERS", "localhost:9092"), ",")
	topic := env("KAFKA_TOPIC", "visits.created")
	group := env("KAFKA_GROUP", "visit-notification")
	restURL := strings.TrimRight(env("REST_URL", "http://rest"), "/")
	slog.Info("visit-notification starting", "brokers", brokers, "topic", topic, "group", group, "rest", restURL)

	retention, err := time.ParseDuration(env("NOTIFICATION_RETENTION", "1h"))
	if err != nil || retention <= 0 {
		retention = time.Hour
	}
	store := newNotificationStore(env("REDIS_ADDR", "redis:6379"), retention)
	store.startPruner(ctx)

	// Health endpoint for Kubernetes probes and the notifications API
	go func() {
		mux := http.NewServeMux()
		mux.Handle("/petclinic/api/notifications", otelhttp.NewHandler(store.handler(), "GET /petclinic/api/notifications"))
		mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
			if ready.Load() {
				_, _ = w.Write([]byte(`{"status":"UP"}`))
				return
			}
			http.Error(w, `{"status":"STARTING"}`, http.StatusServiceUnavailable)
		})
		if err := http.ListenAndServe(":8080", mux); err != nil {
			slog.Error("health server stopped", "error", err)
		}
	}()

	ensureTopic(ctx, brokers[0], topic)

	reader := kafka.NewReader(kafka.ReaderConfig{
		Brokers:               brokers,
		GroupID:               group,
		Topic:                 topic,
		StartOffset:           kafka.FirstOffset, // also pick up events published before the first start
		WatchPartitionChanges: true,
		MinBytes:              1,
		MaxBytes:              1e6,
		MaxWait:               time.Second,
		Logger: kafka.LoggerFunc(func(f string, a ...any) {
			// An idle consumer gets "no messages received ... Request Timed Out" every MaxWait: it is not an error.
			if strings.Contains(f, "no messages received from kafka") {
				return
			}
			slog.Debug(fmt.Sprintf("kafka: "+f, a...))
		}),
		ErrorLogger: kafka.LoggerFunc(func(f string, a ...any) { slog.Warn(fmt.Sprintf("kafka: "+f, a...)) }),
	})
	defer reader.Close()

	httpClient := &http.Client{Transport: otelhttp.NewTransport(http.DefaultTransport), Timeout: 5 * time.Second}
	tracer := otel.Tracer("visit-notification")

	ready.Store(true)
	slog.Info("waiting for visit events", "topic", topic)
consume:
	for {
		msg, err := reader.FetchMessage(ctx)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				break
			}
			slog.Error("fetch failed, retrying", "error", err)
			time.Sleep(2 * time.Second)
			continue
		}
		// A failed message (only the chaos flag notification.poison makes it fail) is NOT committed: the same message
		// is retried every second, which blocks the partition and makes the consumer lag grow. The reader keeps its
		// group heartbeats in the background, so waiting here does not trigger a rebalance.
		for {
			err := handle(ctx, tracer, httpClient, restURL, store, msg)
			if err == nil {
				break
			}
			select {
			case <-ctx.Done():
				break consume
			case <-time.After(time.Second):
			}
		}
		if err := reader.CommitMessages(ctx, msg); err != nil {
			slog.Error("commit failed", "partition", msg.Partition, "offset", msg.Offset, "error", err)
		}
	}

	slog.Info("shutting down")
	ready.Store(false)
	sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	shutdownOtel(sctx)
}

// handle processes one event. It returns an error only when the message must be retried (chaos flag notification.poison).
func handle(parent context.Context, tracer trace.Tracer, client *http.Client, restURL string, store *notificationStore, msg kafka.Message) error {
	// Continue the trace started by the visits service
	ctx := otel.GetTextMapPropagator().Extract(parent, kafkaHeaders(msg.Headers))
	ctx, span := tracer.Start(ctx, msg.Topic+" process", trace.WithSpanKind(trace.SpanKindConsumer),
		trace.WithAttributes(
			attribute.String("messaging.system", "kafka"),
			attribute.String("messaging.destination.name", msg.Topic),
			attribute.String("messaging.operation.type", "process"),
			attribute.Int("messaging.kafka.destination.partition", msg.Partition),
			attribute.Int64("messaging.kafka.message.offset", msg.Offset),
		))
	defer span.End()

	slog.InfoContext(ctx, "event received", "topic", msg.Topic, "partition", msg.Partition, "offset", msg.Offset, "key", string(msg.Key))
	slog.DebugContext(ctx, "event payload", "value", string(msg.Value))

	var ev visitEvent
	if err := json.Unmarshal(msg.Value, &ev); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "invalid payload")
		slog.ErrorContext(ctx, "discarding invalid event", "error", err, "value", string(msg.Value))
		return nil
	}
	span.SetAttributes(attribute.Int("petclinic.visit.id", ev.VisitID))

	// Chaos: notification.poison makes the processing fail (the caller does not commit and retries),
	// notification.slow delays it. Both happen inside the processing span, so the traces show them.
	if chaosPoisoned() {
		err := errors.New("chaos: poison message, processing failed")
		span.RecordError(err)
		span.SetStatus(codes.Error, "chaos: poison message")
		chaosWarn(ctx, flagPoison, "failing every message, the offset is not committed and the message is retried every second")
		slog.ErrorContext(ctx, "failed to process event, it will be retried", "error", err,
			"visitId", ev.VisitID, "partition", msg.Partition, "offset", msg.Offset)
		return err
	}
	chaosDelay(ctx)

	petName := lookupName(ctx, client, fmt.Sprintf("%s/petclinic/api/pets/%d", restURL, ev.PetID), "pet", ev.PetID, func(m map[string]any) string {
		return str(m["name"])
	})
	vetName := lookupName(ctx, client, fmt.Sprintf("%s/petclinic/api/vets/%d", restURL, ev.VetID), "vet", ev.VetID, func(m map[string]any) string {
		return strings.TrimSpace(str(m["firstName"]) + " " + str(m["lastName"]))
	})

	// The "notification" (no external channel for now)
	slog.InfoContext(ctx, fmt.Sprintf("NOTIFICATION to vet %s: a visit for pet %s has been added on %s (%s)",
		vetName, petName, ev.Date, ev.Description),
		"visitId", ev.VisitID, "petId", ev.PetID, "petName", petName, "vetId", ev.VetID, "vetName", vetName, "date", ev.Date)

	if err := store.add(ctx, notification{
		ID: notificationID(msg.Partition, msg.Offset), VetID: ev.VetID, VetName: vetName, PetID: ev.PetID, PetName: petName,
		VisitDate: ev.Date, Description: ev.Description, TraceID: span.SpanContext().TraceID().String(),
	}); err != nil {
		slog.WarnContext(ctx, "cannot store the notification", "error", err)
	}
	return nil
}

func str(v any) string {
	s, _ := v.(string)
	return s
}

// lookupName asks the REST API for a readable name; falls back to "<kind> #id" if it is not available.
func lookupName(ctx context.Context, client *http.Client, url, kind string, id int, pick func(map[string]any) string) string {
	fallback := fmt.Sprintf("#%d", id)
	slog.DebugContext(ctx, "looking up "+kind, "url", url)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return fallback
	}
	resp, err := client.Do(req)
	if err != nil {
		slog.WarnContext(ctx, "lookup failed, using id", "kind", kind, "id", id, "error", err)
		return fallback
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		slog.WarnContext(ctx, "lookup returned non-200, using id", "kind", kind, "id", id, "status", resp.StatusCode)
		return fallback
	}
	var m map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		slog.WarnContext(ctx, "lookup returned invalid json, using id", "kind", kind, "id", id, "error", err)
		return fallback
	}
	if name := pick(m); name != "" {
		return fmt.Sprintf("%s (#%d)", name, id)
	}
	return fallback
}

// ensureTopic creates the topic if it does not exist yet (idempotent). Without it a consumer that
// starts before the first event would join the group with no partitions assigned.
func ensureTopic(ctx context.Context, broker, topic string) {
	for attempt := 1; ctx.Err() == nil; attempt++ {
		conn, err := kafka.DialContext(ctx, "tcp", broker)
		if err == nil {
			err = conn.CreateTopics(kafka.TopicConfig{Topic: topic, NumPartitions: 1, ReplicationFactor: 1})
			_ = conn.Close()
		}
		if err == nil {
			slog.Info("topic ready", "topic", topic)
			return
		}
		slog.Warn("cannot create/check topic, retrying", "topic", topic, "attempt", attempt, "error", err)
		time.Sleep(3 * time.Second)
	}
}
