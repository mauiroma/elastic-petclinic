package org.springframework.samples.petclinic.util;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

/**
 * Logs every HTTP request (start and end with status and duration). The EDOT Java agent puts
 * trace_id / span_id in the logging MDC, so these lines can be correlated with the traces.
 */
// Runs before the ChaosFilter (LOWEST_PRECEDENCE - 5): the logged duration includes the injected delay
@Component
@Order(Ordered.LOWEST_PRECEDENCE - 10)
public class RequestLoggingFilter extends OncePerRequestFilter {

    private static final Logger log = LoggerFactory.getLogger(RequestLoggingFilter.class);

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String uri = request.getRequestURI();
        return uri.contains("/actuator");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String query = request.getQueryString() == null ? "" : "?" + request.getQueryString();
        log.info("--> {} {}{} from={} ua='{}'", request.getMethod(), request.getRequestURI(), query,
                request.getHeader("X-Forwarded-For") != null ? request.getHeader("X-Forwarded-For") : request.getRemoteAddr(),
                request.getHeader("User-Agent"));
        long start = System.nanoTime();
        try {
            chain.doFilter(request, response);
        } catch (ServletException | IOException | RuntimeException e) {
            log.error("<-- {} {} failed after {} ms: {}", request.getMethod(), request.getRequestURI(),
                    (System.nanoTime() - start) / 1_000_000, e.toString());
            throw e;
        }
        long ms = (System.nanoTime() - start) / 1_000_000;
        int status = response.getStatus();
        if (status >= 500) {
            log.error("<-- {} {} status={} in {} ms", request.getMethod(), request.getRequestURI(), status, ms);
        } else if (status >= 400) {
            log.warn("<-- {} {} status={} in {} ms", request.getMethod(), request.getRequestURI(), status, ms);
        } else {
            log.info("<-- {} {} status={} in {} ms", request.getMethod(), request.getRequestURI(), status, ms);
        }
    }
}
