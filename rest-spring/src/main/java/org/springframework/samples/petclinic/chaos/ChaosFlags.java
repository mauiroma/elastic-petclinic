package org.springframework.samples.petclinic.chaos;

import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Chaos flags of the demo. A daemon thread polls the chaos service (CHAOS_URL, e.g. http://chaos) every 3 s and keeps the
 * last known state on any error (initial state: everything off). Without CHAOS_URL chaos is disabled and nothing is polled.
 * It never throws and never blocks a request: callers only read an immutable snapshot.
 */
@Component
public class ChaosFlags {

    private static final Logger log = LoggerFactory.getLogger(ChaosFlags.class);
    private static final long POLL_MS = 3_000;
    private static final Duration TIMEOUT = Duration.ofSeconds(2);
    private static final long WARN_EVERY_MS = 10_000;

    /** One flag as published by the chaos service. */
    private record State(boolean enabled, Double param) {
    }

    private final String chaosUrl;
    private final JsonMapper mapper = JsonMapper.builder().build();
    private final Map<String, Long> lastWarn = new ConcurrentHashMap<>();
    private final List<Runnable> listeners = new CopyOnWriteArrayList<>();
    private final ChaosLogLevel logLevel = new ChaosLogLevel();
    private volatile Map<String, State> state = Map.of();
    private volatile boolean reachable = true;

    public ChaosFlags(@Value("${CHAOS_URL:}") String chaosUrl) {
        this.chaosUrl = chaosUrl == null ? "" : chaosUrl.trim().replaceAll("/+$", "");
    }

    @PostConstruct
    void start() {
        if (chaosUrl.isEmpty()) {
            log.info("CHAOS disabled (CHAOS_URL is not set)");
            return;
        }
        log.info("CHAOS flags polled from {} every {} ms", chaosUrl, POLL_MS);
        Thread poller = new Thread(this::pollLoop, "chaos-flags-poller");
        poller.setDaemon(true);
        poller.start();
    }

    /** True when the flag is on. */
    public boolean enabled(String key) {
        State s = state.get(key);
        return s != null && s.enabled();
    }

    /** The numeric parameter of the flag (the effective value sent by the chaos service), or the default. */
    public double param(String key, double defaultValue) {
        State s = state.get(key);
        return s != null && s.param() != null ? s.param() : defaultValue;
    }

    /** Called after every poll (also when nothing changed), on the poller thread: must be quick and must not throw. */
    public void onUpdate(Runnable listener) {
        listeners.add(listener);
    }

    /** WARN for an injected effect, at most once per flag every 10 s. */
    public void warn(String key, String message) {
        long now = System.currentTimeMillis();
        Long last = lastWarn.get(key);
        if (last == null || now - last >= WARN_EVERY_MS) {
            lastWarn.put(key, now);
            log.warn("CHAOS {} active: {}", key, message);
        }
    }

    private void pollLoop() {
        HttpClient client = HttpClient.newBuilder().connectTimeout(TIMEOUT).build();
        HttpRequest request = HttpRequest.newBuilder(URI.create(chaosUrl + "/petclinic/api/chaos/flags"))
                .timeout(TIMEOUT).GET().build();
        while (true) {
            try {
                HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
                if (response.statusCode() == 200) {
                    JsonNode root = mapper.readTree(response.body());
                    apply(parse(root));
                    logLevel.apply(logLevelOf(root));
                    markReachable(true, null);
                } else {
                    markReachable(false, "HTTP " + response.statusCode());
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (Exception e) {
                markReachable(false, e.toString());
            }
            for (Runnable listener : listeners) {
                try {
                    listener.run();
                } catch (RuntimeException e) {
                    log.debug("CHAOS listener failed: {}", e.toString());
                }
            }
            try {
                Thread.sleep(POLL_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    /** "logLevels.rest" of the answer: DEBUG / INFO / WARN / ERROR, or null (no override, or an old chaos service). */
    private static String logLevelOf(JsonNode root) {
        JsonNode levels = root.get("logLevels");
        JsonNode level = levels != null && levels.isObject() ? levels.get("rest") : null;
        return level != null && level.isString() ? level.textValue() : null;
    }

    private Map<String, State> parse(JsonNode root) {
        Map<String, State> flags = new HashMap<>();
        JsonNode array = root.get("flags");
        if (array == null || !array.isArray()) {
            return flags;
        }
        for (JsonNode f : array) {
            JsonNode key = f.get("key");
            if (key == null || key.isNull()) {
                continue;
            }
            JsonNode enabled = f.get("enabled");
            JsonNode param = f.get("param");
            flags.put(key.textValue(), new State(enabled != null && enabled.booleanValue(),
                    param != null && param.isNumber() ? param.doubleValue() : null));
        }
        return flags;
    }

    private void apply(Map<String, State> next) {
        Map<String, State> previous = state;
        for (Map.Entry<String, State> e : next.entrySet()) {
            if (!e.getKey().startsWith("rest.")) {
                continue;
            }
            State before = previous.get(e.getKey());
            boolean wasOn = before != null && before.enabled();
            if (e.getValue().enabled() != wasOn) {
                log.info("CHAOS {} turned {}{}", e.getKey(), e.getValue().enabled() ? "ON" : "OFF",
                        e.getValue().enabled() && e.getValue().param() != null ? " (param=" + e.getValue().param() + ")" : "");
            }
        }
        // A flag that disappeared from the answer is considered off
        for (Map.Entry<String, State> e : previous.entrySet()) {
            if (e.getKey().startsWith("rest.") && e.getValue().enabled() && !next.containsKey(e.getKey())) {
                log.info("CHAOS {} turned OFF", e.getKey());
            }
        }
        state = Map.copyOf(next);
    }

    private void markReachable(boolean ok, String reason) {
        if (ok != reachable) {
            reachable = ok;
            if (ok) {
                log.info("CHAOS service reachable again at {}", chaosUrl);
            } else {
                log.warn("CHAOS service not reachable ({}): keeping the last known flags", reason);
            }
        }
    }
}
