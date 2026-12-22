package org.springframework.samples.petclinic.util;

import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Arrays;
import java.util.Collection;

/**
 * DEBUG log for every ClinicService call (arguments, result size, duration), including the read
 * operations that the service itself does not log.
 */
@Aspect
@Component
public class ServiceLoggingAspect {

    private static final Logger log = LoggerFactory.getLogger(ServiceLoggingAspect.class);

    @Around("execution(* org.springframework.samples.petclinic.service.ClinicService.*(..))")
    public Object logCall(ProceedingJoinPoint pjp) throws Throwable {
        String name = pjp.getSignature().getName();
        if (log.isDebugEnabled()) {
            log.debug("service.{}({})", name, summarize(pjp.getArgs()));
        }
        long start = System.nanoTime();
        try {
            Object result = pjp.proceed();
            if (log.isDebugEnabled()) {
                log.debug("service.{} -> {} in {} ms", name, describe(result), (System.nanoTime() - start) / 1_000_000);
            }
            return result;
        } catch (Throwable t) {
            log.warn("service.{} failed after {} ms: {}", name, (System.nanoTime() - start) / 1_000_000, t.toString());
            throw t;
        }
    }

    private static String summarize(Object[] args) {
        return Arrays.stream(args).map(a -> a == null ? "null" : a.getClass().getSimpleName() + "@" + a).toList().toString();
    }

    private static String describe(Object result) {
        if (result == null) return "null";
        if (result instanceof Collection<?> c) return c.size() + " item(s)";
        return result.getClass().getSimpleName();
    }
}
