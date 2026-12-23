import {Injectable} from '@angular/core';
import {BehaviorSubject, EMPTY, Observable, timer} from 'rxjs';
import {catchError, switchMap} from 'rxjs/operators';
import {ChaosFlag} from './chaos';
import {ChaosService} from './chaos.service';

/**
 * Last known state of the chaos flags, for the whole life of the app.
 * It polls the chaos service every 5 s; errors are ignored silently and the last state is kept, so an unreachable
 * chaos service never disturbs the rest of the app.
 */
@Injectable({providedIn: 'root'})
export class ChaosFlagsService {

  private static readonly POLL_MS = 5000;

  private state = new BehaviorSubject<ChaosFlag[]>([]);
  private started = false;

  constructor(private chaos: ChaosService) {
  }

  get flags$(): Observable<ChaosFlag[]> {
    return this.state.asObservable();
  }

  /** Starts the polling (idempotent) */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    timer(0, ChaosFlagsService.POLL_MS).pipe(
      switchMap(() => this.chaos.getFlags().pipe(catchError(() => EMPTY)))
    ).subscribe(flags => this.publish(flags));
  }

  /** Used by the chaos page too, so a toggle takes effect without waiting for the next poll */
  publish(flags: ChaosFlag[]): void {
    this.state.next(flags.map(f => ({...f})));
  }

  isOn(key: string): boolean {
    return this.find(key)?.enabled === true;
  }

  param(key: string): number | null {
    const flag = this.find(key);
    return flag ? (flag.param ?? flag.paramDefault) : null;
  }

  private find(key: string): ChaosFlag | undefined {
    return this.state.value.find(f => f.key === key);
  }
}
