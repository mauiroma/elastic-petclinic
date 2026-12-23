import {NgZone} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {Router, provideRouter} from '@angular/router';
import {BehaviorSubject} from 'rxjs';
import {ChaosFlag, FRONTEND_JS_ERROR, FRONTEND_SLOW_LOAD} from './chaos';
import {ChaosEffectsService} from './chaos-effects.service';
import {ChaosFlagsService} from './chaos-flags.service';

describe('ChaosEffectsService', () => {
  let on: { [key: string]: number | null };
  let flags$: BehaviorSubject<ChaosFlag[]>;
  let router: Router;

  beforeEach(() => {
    on = {};
    flags$ = new BehaviorSubject<ChaosFlag[]>([]);
    const stub = {
      start: () => undefined,
      flags$,
      isOn: (key: string) => key in on,
      param: (key: string) => on[key] ?? null
    };
    TestBed.configureTestingModule({
      providers: [provideRouter([{path: 'chaos', children: []}, {path: 'owners', children: []}]),
        {provide: ChaosFlagsService, useValue: stub}]
    });
    router = TestBed.inject(Router);
    spyOn(console, 'warn');
    TestBed.inject(ChaosEffectsService).start();
  });

  it('blocks the main thread on navigation when frontend.slow-load is on, but not on /chaos', async () => {
    on[FRONTEND_SLOW_LOAD] = 120;
    let t = performance.now();
    await router.navigateByUrl('/owners');
    expect(performance.now() - t).toBeGreaterThanOrEqual(120);

    t = performance.now();
    await router.navigateByUrl('/chaos');
    expect(performance.now() - t).toBeLessThan(100);
  });

  it('does nothing when the flags are off', async () => {
    const t = performance.now();
    await router.navigateByUrl('/owners');
    expect(performance.now() - t).toBeLessThan(100);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('throws an uncaught error outside the Angular zone on navigation when frontend.js-error is on', async () => {
    on[FRONTEND_JS_ERROR] = null;
    const callbacks: (() => void)[] = [];
    const inAngularZone: boolean[] = [];
    spyOn(window, 'setTimeout').and.callFake(((cb: () => void) => {
      callbacks.push(cb);
      inAngularZone.push(NgZone.isInAngularZone());
      return 0;
    }) as typeof window.setTimeout);

    await router.navigateByUrl('/owners');

    expect(console.warn).toHaveBeenCalledWith(jasmine.stringMatching(/^CHAOS frontend\.js-error/));
    expect(callbacks.length).toBe(1);
    expect(inAngularZone[0]).toBeFalse();
    expect(() => callbacks[0]()).toThrowError('Chaos: simulated frontend failure');
  });
});
