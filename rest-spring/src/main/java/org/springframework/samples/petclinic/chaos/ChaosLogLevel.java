package org.springframework.samples.petclinic.chaos;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.LoggerContext;
import org.slf4j.ILoggerFactory;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Runtime log level of this service, driven by the chaos service ("logLevels.rest" in the flags answer).
 * <p>
 * An override (DEBUG, INFO, WARN or ERROR) becomes the minimum level of everything the service logs, in both directions.
 * The first time one is applied, the level explicitly configured on every Logback logger (ROOT included) is remembered;
 * "no override" (null) puts exactly those levels back. The same value applied twice does nothing.
 */
final class ChaosLogLevel {

    private static final Logger log = LoggerFactory.getLogger(ChaosLogLevel.class);
    private static final String SERVICE = "rest";
    private static final String APP_LOGGER = "org.springframework.samples.petclinic";
    private static final Set<String> LEVELS = Set.of("DEBUG", "INFO", "WARN", "ERROR");

    /** Logger name -> the level it had before the override (null = it inherited its level). */
    private final Map<String, Level> originals = new LinkedHashMap<>();
    private String current; // null = the configured levels

    /** Applies the requested level (null / unknown = the configured levels). Never throws. */
    synchronized void apply(String requested) {
        try {
            String wanted = normalize(requested);
            if (java.util.Objects.equals(wanted, current)) {
                return;
            }
            ILoggerFactory factory = LoggerFactory.getILoggerFactory();
            if (!(factory instanceof LoggerContext context)) {
                return; // not Logback: nothing to do
            }
            if (wanted == null) {
                restore(context);
            } else {
                override(context, wanted);
            }
        } catch (RuntimeException | LinkageError e) {
            log.debug("LOGLEVEL {} could not be applied: {}", SERVICE, e.toString());
        }
    }

    private static String normalize(String value) {
        if (value == null) {
            return null;
        }
        String level = value.trim().toUpperCase(Locale.ROOT);
        return LEVELS.contains(level) ? level : null;
    }

    private void override(LoggerContext context, String wanted) {
        Level target = Level.toLevel(wanted);
        if (originals.isEmpty()) {
            for (ch.qos.logback.classic.Logger logger : context.getLoggerList()) {
                if (logger.getLevel() != null) {
                    originals.put(logger.getName(), logger.getLevel());
                }
            }
            originals.putIfAbsent(APP_LOGGER, context.getLogger(APP_LOGGER).getLevel());
        }
        String message = "LOGLEVEL " + SERVICE + " set to " + wanted + " (was " + (current == null ? "default" : current) + ")";
        boolean stricter = target.toInt() > context.getLogger(Logger.ROOT_LOGGER_NAME).getEffectiveLevel().toInt();
        if (stricter) {
            log.warn(message); // before: the new level would swallow it
        }
        for (String name : originals.keySet()) {
            context.getLogger(name).setLevel(target);
        }
        current = wanted;
        if (!stricter) {
            log.warn(message);
        }
    }

    private void restore(LoggerContext context) {
        Level root = originals.get(Logger.ROOT_LOGGER_NAME);
        boolean stricter = root != null && root.toInt() > context.getLogger(Logger.ROOT_LOGGER_NAME).getEffectiveLevel().toInt();
        String message = "LOGLEVEL " + SERVICE + " back to default";
        if (stricter) {
            log.warn(message);
        }
        for (Map.Entry<String, Level> original : originals.entrySet()) {
            context.getLogger(original.getKey()).setLevel(original.getValue());
        }
        originals.clear();
        current = null;
        if (!stricter) {
            log.warn(message);
        }
    }
}
