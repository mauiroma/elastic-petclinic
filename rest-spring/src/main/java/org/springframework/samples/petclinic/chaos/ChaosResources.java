package org.springframework.samples.petclinic.chaos;

import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Chaos flags rest.cpu-spike (busy-loop threads) and rest.memory-leak (growing static list, hard cap 300 MB).
 * Both are reconciled after every poll of the flags; the memory leak grows on its own 5 s tick.
 */
@Component
public class ChaosResources {

    private static final Logger log = LoggerFactory.getLogger(ChaosResources.class);
    private static final String CPU = "rest.cpu-spike";
    private static final String MEMORY = "rest.memory-leak";
    private static final long LEAK_CAP_BYTES = 300L * 1024 * 1024;
    private static final long TICK_SECONDS = 5;

    /** Deliberately static: this is the "leak". */
    private static final List<byte[]> LEAK = new ArrayList<>();
    /** Written by the busy loops so the JIT cannot remove them. */
    private static volatile double sink;

    private final ChaosFlags flags;
    private final List<BusyThread> busy = new ArrayList<>();
    private long leaked;
    private boolean capLogged;

    public ChaosResources(ChaosFlags flags) {
        this.flags = flags;
    }

    @PostConstruct
    void start() {
        flags.onUpdate(this::reconcileCpu);
        flags.onUpdate(this::releaseMemoryIfOff);
        ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "chaos-memory-leak");
            t.setDaemon(true);
            return t;
        });
        scheduler.scheduleWithFixedDelay(this::leakTick, TICK_SECONDS, TICK_SECONDS, java.util.concurrent.TimeUnit.SECONDS);
    }

    private synchronized void reconcileCpu() {
        int wanted = 0;
        if (flags.enabled(CPU)) {
            wanted = (int) Math.max(0, Math.min(flags.param(CPU, 2), Runtime.getRuntime().availableProcessors()));
            if (wanted > 0) {
                flags.warn(CPU, "burning CPU with " + wanted + " busy thread(s)");
            }
        }
        while (busy.size() < wanted) {
            BusyThread t = new BusyThread("chaos-cpu-" + (busy.size() + 1));
            busy.add(t);
            t.start();
        }
        while (busy.size() > wanted) {
            busy.remove(busy.size() - 1).stopLoop();
        }
    }

    private synchronized void releaseMemoryIfOff() {
        if (!flags.enabled(MEMORY) && !LEAK.isEmpty()) {
            log.info("CHAOS {} released {} MB", MEMORY, leaked / (1024 * 1024));
            LEAK.clear();
            leaked = 0;
            capLogged = false;
        }
    }

    private synchronized void leakTick() {
        try {
            if (!flags.enabled(MEMORY)) {
                return;
            }
            long chunk = Math.max(1, (long) flags.param(MEMORY, 5)) * 1024 * 1024;
            long room = LEAK_CAP_BYTES - leaked;
            if (room <= 0) {
                if (!capLogged) {
                    capLogged = true;
                    log.warn("CHAOS {} reached the {} MB cap, no more growth", MEMORY, LEAK_CAP_BYTES / (1024 * 1024));
                }
                return;
            }
            long size = Math.min(chunk, room);
            LEAK.add(new byte[(int) size]);
            leaked += size;
            flags.warn(MEMORY, "leaked " + (leaked / (1024 * 1024)) + " MB so far (+" + (size / (1024 * 1024)) + " MB)");
        } catch (OutOfMemoryError e) {
            // the heap is smaller than the cap: stop growing instead of killing the service
            leaked = LEAK_CAP_BYTES;
            if (!capLogged) {
                capLogged = true;
                log.warn("CHAOS {} stopped: heap exhausted at {} MB", MEMORY, leaked / (1024 * 1024));
            }
        } catch (RuntimeException e) {
            log.debug("CHAOS {} tick failed: {}", MEMORY, e.toString());
        }
    }

    private static final class BusyThread extends Thread {
        private final AtomicBoolean stop = new AtomicBoolean();

        BusyThread(String name) {
            super(name);
            setDaemon(true);
        }

        void stopLoop() {
            stop.set(true);
        }

        @Override
        public void run() {
            double x = 1;
            long i = 0;
            while (!stop.get()) {
                x = Math.sqrt(x + i++) + Math.sin(x);
                if ((i & 0xFFFFF) == 0) {
                    sink = x;
                }
            }
        }
    }
}
