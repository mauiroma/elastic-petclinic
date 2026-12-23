import {Injectable, NgZone} from '@angular/core';
import {NavigationEnd, Router} from '@angular/router';
import {filter} from 'rxjs/operators';
import {ChaosFlagsService} from './chaos-flags.service';
import {FRONTEND_JS_ERROR, FRONTEND_SLOW_LOAD} from './chaos';

/**
 * The two chaos flags whose effect happens in the browser:
 *  - frontend.js-error: an uncaught JavaScript error on every navigation and every 15 s;
 *  - frontend.slow-load: blocks the main thread for `param` ms on every navigation (worse LCP / INP web vitals).
 * Nothing happens on the /chaos page itself, so the flags can always be turned off.
 */
@Injectable({providedIn: 'root'})
export class ChaosEffectsService {

  private static readonly ERROR_INTERVAL_MS = 15000;
  private static readonly SLOW_DEFAULT_MS = 2500;
  private static readonly SLOW_MAX_MS = 10000;

  private started = false;
  private errorTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private flags: ChaosFlagsService, private router: Router, private zone: NgZone) {
  }

  /** Starts polling the flags and applying their effects (idempotent) */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.flags.start();
    this.flags.flags$.subscribe(() => this.syncErrorTimer());
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe(e => this.onNavigation(e.urlAfterRedirects));
  }

  private onNavigation(url: string): void {
    if (this.onChaosPage(url)) {
      return;
    }
    if (this.flags.isOn(FRONTEND_JS_ERROR)) {
      this.throwUncaught(`navigation to ${url}`);
    }
    if (this.flags.isOn(FRONTEND_SLOW_LOAD)) {
      this.blockMainThread(url);
    }
  }

  /** Runs the periodic error only while frontend.js-error is on */
  private syncErrorTimer(): void {
    const on = this.flags.isOn(FRONTEND_JS_ERROR);
    if (on && this.errorTimer === null) {
      this.zone.runOutsideAngular(() => {
        this.errorTimer = setInterval(() => {
          if (!this.onChaosPage(this.router.url)) {
            this.throwUncaught('periodic');
          }
        }, ChaosEffectsService.ERROR_INTERVAL_MS);
      });
    } else if (!on && this.errorTimer !== null) {
      clearInterval(this.errorTimer);
      this.errorTimer = null;
    }
  }

  /**
   * Thrown from a timer OUTSIDE the Angular zone: inside it Angular's ErrorHandler would swallow the error (console only),
   * outside it the error reaches window.onerror, where the browser error instrumentation (EDOT) records it.
   */
  private throwUncaught(reason: string): void {
    console.warn(`CHAOS frontend.js-error: throwing an uncaught error (${reason})`);
    this.zone.runOutsideAngular(() => {
      setTimeout(() => {
        throw new Error('Chaos: simulated frontend failure');
      });
    });
  }

  private blockMainThread(url: string): void {
    const wanted = this.flags.param(FRONTEND_SLOW_LOAD) ?? ChaosEffectsService.SLOW_DEFAULT_MS;
    const ms = Math.min(Math.max(wanted, 0), ChaosEffectsService.SLOW_MAX_MS);
    console.warn(`CHAOS frontend.slow-load: blocking the main thread for ${ms} ms (${url})`);
    const end = performance.now() + ms;
    while (performance.now() < end) {
      // busy wait on purpose
    }
  }

  private onChaosPage(url: string): boolean {
    const path = url.split(/[?#]/)[0];
    return path === '/chaos' || path.startsWith('/chaos/');
  }
}
