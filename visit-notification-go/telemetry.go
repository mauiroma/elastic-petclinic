package main

import (
	"context"
	"log/slog"
	"os"

	"go.opentelemetry.io/contrib/bridges/otelslog"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploggrpc"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/log/global"
	"go.opentelemetry.io/otel/propagation"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// logLevel is the minimum level of everything this service logs, on stdout AND over OTLP. It starts at baseLevel (from
// LOG_LEVEL) and can be overridden at runtime from the Chaos page, see applyLogLevel in chaos.go.
var (
	logLevel  = new(slog.LevelVar)
	baseLevel = slog.LevelDebug
)

// setupTelemetry configures OpenTelemetry (traces + logs over OTLP/gRPC) with the standard OTEL_*
// environment variables (OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_RESOURCE_ATTRIBUTES, ...).
// Without OTEL_EXPORTER_OTLP_ENDPOINT it only logs to stdout. Logs are always written to stdout too.
func setupTelemetry(ctx context.Context) (func(context.Context), *slog.Logger) {
	baseLevel = slog.LevelDebug
	if os.Getenv("LOG_LEVEL") == "info" {
		baseLevel = slog.LevelInfo
	}
	logLevel.Set(baseLevel)
	stdout := slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: logLevel})

	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") == "" {
		return func(context.Context) {}, slog.New(stdout)
	}

	res, err := resource.New(ctx, resource.WithFromEnv(), resource.WithTelemetrySDK(), resource.WithHost(), resource.WithProcess())
	if err != nil {
		slog.New(stdout).Error("otel resource", "error", err)
	}

	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}))

	traceExp, err := otlptracegrpc.New(ctx)
	if err != nil {
		slog.New(stdout).Error("otlp trace exporter", "error", err)
	}
	tp := sdktrace.NewTracerProvider(sdktrace.WithBatcher(traceExp), sdktrace.WithResource(res))
	otel.SetTracerProvider(tp)

	logExp, err := otlploggrpc.New(ctx)
	if err != nil {
		slog.New(stdout).Error("otlp log exporter", "error", err)
	}
	lp := sdklog.NewLoggerProvider(sdklog.WithProcessor(sdklog.NewBatchProcessor(logExp)), sdklog.WithResource(res))
	global.SetLoggerProvider(lp)

	logger := slog.New(fanout{stdout, otelslog.NewHandler("visit-notification", otelslog.WithLoggerProvider(lp))})
	return func(c context.Context) {
		_ = lp.Shutdown(c)
		_ = tp.Shutdown(c)
	}, logger
}

// fanout sends every record to several handlers (stdout + OTLP). All of them obey logLevel: the OTLP handler has no
// threshold of its own, so it is applied here.
type fanout []slog.Handler

func (f fanout) Enabled(ctx context.Context, l slog.Level) bool {
	if l < logLevel.Level() {
		return false
	}
	for _, h := range f {
		if h.Enabled(ctx, l) {
			return true
		}
	}
	return false
}
func (f fanout) Handle(ctx context.Context, r slog.Record) error {
	if r.Level < logLevel.Level() {
		return nil
	}
	for _, h := range f {
		if h.Enabled(ctx, r.Level) {
			_ = h.Handle(ctx, r.Clone())
		}
	}
	return nil
}
func (f fanout) WithAttrs(a []slog.Attr) slog.Handler {
	out := make(fanout, len(f))
	for i, h := range f {
		out[i] = h.WithAttrs(a)
	}
	return out
}
func (f fanout) WithGroup(n string) slog.Handler {
	out := make(fanout, len(f))
	for i, h := range f {
		out[i] = h.WithGroup(n)
	}
	return out
}
