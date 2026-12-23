package org.springframework.samples.petclinic.chaos;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ThreadLocalRandom;

/**
 * Chaos flags rest.latency and rest.errors, on every /petclinic/api/** request (not health / actuator / CORS preflight).
 * It runs INSIDE the RequestLoggingFilter (higher order number), so the injected delay is part of the logged duration and
 * the injected 500 is logged as any other error.
 */
@Component
@Order(Ordered.LOWEST_PRECEDENCE - 5)
public class ChaosFilter extends OncePerRequestFilter {

    private static final String LATENCY = "rest.latency";
    private static final String ERRORS = "rest.errors";

    private final ChaosFlags flags;

    public ChaosFilter(ChaosFlags flags) {
        this.flags = flags;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String uri = request.getRequestURI();
        return !uri.contains("/api/") || uri.contains("/actuator") || uri.contains("/health")
                || "OPTIONS".equalsIgnoreCase(request.getMethod());
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        if (flags.enabled(LATENCY)) {
            long ms = (long) flags.param(LATENCY, 1500);
            if (ms > 0) {
                flags.warn(LATENCY, "delaying " + ms + " ms");
                try {
                    Thread.sleep(ms);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        }
        if (flags.enabled(ERRORS)) {
            double percent = flags.param(ERRORS, 30);
            if (ThreadLocalRandom.current().nextDouble() * 100 < percent) {
                flags.warn(ERRORS, "answering HTTP 500 to " + percent + "% of the requests");
                response.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
                response.setContentType("application/problem+json");
                response.setCharacterEncoding(StandardCharsets.UTF_8.name());
                response.getWriter().write("{\"type\":\"about:blank\",\"title\":\"Internal Server Error\",\"status\":500,"
                        + "\"detail\":\"CHAOS rest.errors: injected failure\"}");
                return;
            }
        }
        chain.doFilter(request, response);
    }
}
