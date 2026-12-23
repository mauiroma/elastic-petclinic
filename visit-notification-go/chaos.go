// Chaos flags: problems that can be switched on and off at runtime from the "Chaos" page of the app.
//
// The chaos service exposes GET ${CHAOS_URL}/petclinic/api/chaos/flags -> {"flags":[{"key","enabled","param"}]}.
// This file polls it every 3 s and keeps the LAST KNOWN state on any error (initially: every flag off), so a missing or
// broken chaos service never affects the consumer. With CHAOS_URL unset, chaos is fully disabled.
//
// Flags of this service:
//
//	notification.slow         (ms, default 2000)  delay the processing of every message
//	notification.poison       (no parameter)      processing fails, the offset is not committed, the same message is
//	                                              retried every second: the partition is blocked and the lag grows
//	notification.cpu-spike    (threads, default 2) busy-loop goroutines (capped at the number of CPUs)
//	notification.memory-leak  (MB per 5 s, default 5) allocate and keep memory (hard cap 300 MB)
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	chaosPollInterval = 3 * time.Second
	chaosPollTimeout  = 2 * time.Second
	chaosWarnEvery    = 10 * time.Second
	chaosLeakCapMB    = 300
	chaosLeakTick     = 5 * time.Second

	flagSlow       = "notification.slow"
	flagPoison     = "notification.poison"
	flagCPUSpike   = "notification.cpu-spike"
	flagMemoryLeak = "notification.memory-leak"
)

// default parameter of the flags that have one, used when the chaos service sends none
var chaosDefaults = map[string]float64{
	flagSlow:       2000,
	flagCPUSpike:   2,
	flagMemoryLeak: 5,
}

type flagState struct {
	on    bool
	param float64
}

type flagPayload struct {
	Key     string   `json:"key"`
	Enabled bool     `json:"enabled"`
	Param   *float64 `json:"param"`
}

// chaosFlags holds the last known state of every flag (never nil once read through flagState)
var chaosFlags atomic.Pointer[map[string]flagState]

// getFlag returns whether the flag is on and its effective parameter.
func getFlag(key string) (bool, float64) {
	m := chaosFlags.Load()
	if m == nil {
		return false, chaosDefaults[key]
	}
	st, ok := (*m)[key]
	if !ok {
		return false, chaosDefaults[key]
	}
	return st.on, st.param
}

var (
	warnMu   sync.Mutex
	warnLast = map[string]time.Time{}
)

// chaosWarn logs an injected effect at WARN, at most once per flag every 10 s.
func chaosWarn(ctx context.Context, key, msg string) {
	warnMu.Lock()
	if last, ok := warnLast[key]; ok && time.Since(last) < chaosWarnEvery {
		warnMu.Unlock()
		return
	}
	warnLast[key] = time.Now()
	warnMu.Unlock()
	slog.WarnContext(ctx, "CHAOS "+key+" active: "+msg, "chaos.flag", key)
}

// startChaos starts the poller and the CPU / memory workers. It returns immediately.
func startChaos(ctx context.Context) {
	url := strings.TrimRight(env("CHAOS_URL", ""), "/")
	if url == "" {
		slog.Info("chaos flags disabled (CHAOS_URL not set)")
		return
	}
	slog.Info("chaos flags enabled", "url", url)
	go pollChaos(ctx, url+"/petclinic/api/chaos/flags")
	go cpuSpikeLoop(ctx)
	go memoryLeakLoop(ctx)
}

func pollChaos(ctx context.Context, endpoint string) {
	client := &http.Client{Timeout: chaosPollTimeout}
	ticker := time.NewTicker(chaosPollInterval)
	defer ticker.Stop()
	for {
		refreshChaos(ctx, client, endpoint)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func refreshChaos(ctx context.Context, client *http.Client, endpoint string) {
	defer func() { // a broken response must never take the consumer down
		if r := recover(); r != nil {
			slog.Warn("chaos poll panicked, keeping the last known state", "panic", fmt.Sprint(r))
		}
	}()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	resp, err := client.Do(req)
	if err != nil {
		slog.Debug("chaos poll failed, keeping the last known state", "error", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		slog.Debug("chaos poll returned non-200, keeping the last known state", "status", resp.StatusCode)
		return
	}
	var body struct {
		Flags []flagPayload `json:"flags"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		slog.Debug("chaos poll returned invalid json, keeping the last known state", "error", err)
		return
	}

	next := make(map[string]flagState, len(body.Flags))
	for _, f := range body.Flags {
		if !strings.HasPrefix(f.Key, "notification.") { // flags of the other services
			continue
		}
		param := chaosDefaults[f.Key]
		if f.Param != nil {
			param = *f.Param
		}
		next[f.Key] = flagState{on: f.Enabled, param: param}
	}

	// Log the transitions (on/off, or a new parameter while on)
	for key, st := range next {
		prevOn, prevParam := getFlag(key)
		switch {
		case st.on && !prevOn:
			slog.Info("chaos flag turned on", "chaos.flag", key, "param", st.param)
		case !st.on && prevOn:
			slog.Info("chaos flag turned off", "chaos.flag", key)
		case st.on && st.param != prevParam:
			slog.Info("chaos flag parameter changed", "chaos.flag", key, "param", st.param)
		}
	}
	chaosFlags.Store(&next)
}

// chaosDelay sleeps for the notification.slow parameter (ms) while the flag is on. It runs inside the processing span.
func chaosDelay(ctx context.Context) {
	on, ms := getFlag(flagSlow)
	if !on || ms <= 0 {
		return
	}
	chaosWarn(ctx, flagSlow, fmt.Sprintf("delaying %d ms", int(ms)))
	t := time.NewTimer(time.Duration(ms) * time.Millisecond)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

// chaosPoisoned reports whether every message must fail (notification.poison).
func chaosPoisoned() bool {
	on, _ := getFlag(flagPoison)
	return on
}

// ---- CPU spike -------------------------------------------------------------------------------------------------

var cpuSink atomic.Uint64

func cpuSpikeLoop(ctx context.Context) {
	var workers []context.CancelFunc
	stopAll := func() {
		for _, cancel := range workers {
			cancel()
		}
		workers = nil
	}
	defer stopAll()

	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		want := 0
		if on, p := getFlag(flagCPUSpike); on {
			want = int(p)
			if want < 1 {
				want = 1
			}
			if max := runtime.NumCPU(); want > max {
				want = max
			}
		}
		for len(workers) < want {
			wctx, cancel := context.WithCancel(ctx)
			workers = append(workers, cancel)
			go burnCPU(wctx)
		}
		for len(workers) > want {
			workers[len(workers)-1]()
			workers = workers[:len(workers)-1]
		}
		if want > 0 {
			chaosWarn(ctx, flagCPUSpike, fmt.Sprintf("burning CPU with %d goroutine(s)", want))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func burnCPU(ctx context.Context) {
	var x uint64
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}
		for i := uint64(0); i < 5_000_000; i++ { // short chunks, so the stop request is honoured quickly
			x += i * i
		}
		cpuSink.Add(x)
	}
}

// ---- Memory leak -----------------------------------------------------------------------------------------------

var (
	leakMu sync.Mutex
	leaked [][]byte
	leakMB int
)

func memoryLeakLoop(ctx context.Context) {
	ticker := time.NewTicker(chaosLeakTick)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		on, p := getFlag(flagMemoryLeak)
		leakMu.Lock()
		switch {
		case on:
			mb := int(p)
			if mb < 1 {
				mb = 1
			}
			if leakMB+mb > chaosLeakCapMB {
				mb = chaosLeakCapMB - leakMB
			}
			if mb > 0 {
				chunk := make([]byte, mb<<20)
				for i := 0; i < len(chunk); i += 4096 { // touch every page, so the memory is really resident
					chunk[i] = 1
				}
				leaked = append(leaked, chunk)
				leakMB += mb
			}
			total := leakMB
			leakMu.Unlock()
			chaosWarn(ctx, flagMemoryLeak, fmt.Sprintf("leaked %d MB so far (cap %d MB)", total, chaosLeakCapMB))
		case leakMB > 0:
			freed := leakMB
			leaked, leakMB = nil, 0
			leakMu.Unlock()
			debug.FreeOSMemory()
			slog.Info("chaos memory released", "chaos.flag", flagMemoryLeak, "freedMB", freed)
		default:
			leakMu.Unlock()
		}
	}
}
