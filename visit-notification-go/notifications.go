// Recent notifications: every "NOTIFICATION to vet ..." is also stored in Redis (sorted set, score = time in ms)
// and served on GET /petclinic/api/notifications. Anything older than the retention (default 1 hour) is deleted
// on every write, on every read and once a minute, so Redis only ever holds the last hour.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

const notificationsKey = "notifications"

// notification is one entry of the API and of the Redis sorted set.
type notification struct {
	ID          string `json:"id"`
	CreatedAt   string `json:"createdAt"`
	VetID       int    `json:"vetId"`
	VetName     string `json:"vetName"`
	PetID       int    `json:"petId"`
	PetName     string `json:"petName"`
	VisitDate   string `json:"visitDate"`
	Description string `json:"description"`
	TraceID     string `json:"traceId,omitempty"`
}

type notificationStore struct {
	rdb       *redis.Client
	retention time.Duration
}

func newNotificationStore(addr string, retention time.Duration) *notificationStore {
	return &notificationStore{
		rdb:       redis.NewClient(&redis.Options{Addr: addr, DialTimeout: 2 * time.Second, ReadTimeout: 2 * time.Second, WriteTimeout: 2 * time.Second}),
		retention: retention,
	}
}

func (s *notificationStore) prune(ctx context.Context) error {
	cutoff := time.Now().Add(-s.retention).UnixMilli()
	return s.rdb.ZRemRangeByScore(ctx, notificationsKey, "-inf", "("+strconv.FormatInt(cutoff, 10)).Err()
}

// add stores a notification and drops the expired ones. A Redis problem is reported to the caller, which only logs it:
// a notification that cannot be stored must never block the consumption of the Kafka events.
func (s *notificationStore) add(ctx context.Context, n notification) error {
	now := time.Now()
	n.CreatedAt = now.UTC().Format(time.RFC3339Nano)
	body, err := json.Marshal(n)
	if err != nil {
		return err
	}
	pipe := s.rdb.Pipeline()
	pipe.ZAdd(ctx, notificationsKey, redis.Z{Score: float64(now.UnixMilli()), Member: string(body)})
	pipe.ZRemRangeByScore(ctx, notificationsKey, "-inf", "("+strconv.FormatInt(now.Add(-s.retention).UnixMilli(), 10))
	pipe.Expire(ctx, notificationsKey, s.retention+time.Hour) // the key itself disappears if nothing arrives for a long time
	_, err = pipe.Exec(ctx)
	return err
}

// list returns the notifications still inside the retention window, newest first, optionally of a single vet.
func (s *notificationStore) list(ctx context.Context, vetID int) ([]notification, error) {
	if err := s.prune(ctx); err != nil {
		return nil, err
	}
	raw, err := s.rdb.ZRevRange(ctx, notificationsKey, 0, 999).Result()
	if err != nil {
		return nil, err
	}
	out := make([]notification, 0, len(raw))
	for _, r := range raw {
		var n notification
		if json.Unmarshal([]byte(r), &n) != nil {
			continue
		}
		if vetID > 0 && n.VetID != vetID {
			continue
		}
		out = append(out, n)
	}
	return out, nil
}

// startPruner removes the expired notifications once a minute, also when nobody reads or writes.
func (s *notificationStore) startPruner(ctx context.Context) {
	go func() {
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if err := s.prune(ctx); err != nil {
					slog.Warn("cannot prune notifications", "error", err)
				}
			}
		}
	}()
}

// handler serves GET /petclinic/api/notifications[?vetId=N].
func (s *notificationStore) handler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method != http.MethodGet {
			http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
			return
		}
		vetID := 0
		if v := r.URL.Query().Get("vetId"); v != "" {
			id, err := strconv.Atoi(v)
			if err != nil || id < 0 {
				http.Error(w, `{"error":"invalid vetId"}`, http.StatusBadRequest)
				return
			}
			vetID = id
		}
		items, err := s.list(r.Context(), vetID)
		if err != nil {
			slog.WarnContext(r.Context(), "cannot read notifications", "error", err)
			http.Error(w, `{"error":"notification store unavailable"}`, http.StatusServiceUnavailable)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"retentionMinutes": int(s.retention.Minutes()),
			"notifications":    items,
		})
	}
}

func notificationID(partition int, offset int64) string {
	return fmt.Sprintf("%d-%d", partition, offset)
}
