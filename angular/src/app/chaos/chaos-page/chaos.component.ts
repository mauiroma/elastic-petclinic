import {ChangeDetectorRef, Component, OnDestroy, OnInit} from '@angular/core';
import {HttpErrorResponse} from '@angular/common/http';
import {EMPTY, Subject, timer} from 'rxjs';
import {catchError, finalize, switchMap, takeUntil} from 'rxjs/operators';
import {ChaosFlag, LOG_LEVEL_SERVICES, LOG_LEVELS, LogLevel, LogLevels} from '../chaos';
import {ChaosService} from '../chaos.service';
import {ChaosFlagsService} from '../chaos-flags.service';

interface ServiceGroup {
  service: string;
  label: string;
  flags: ChaosFlag[];
}

/** Display order and names of the services; any other service is appended with its raw name */
const SERVICES: { service: string, label: string }[] = [
  {service: 'rest', label: 'REST (Spring Boot)'},
  {service: 'visits', label: 'Visits (.NET)'},
  {service: 'billing', label: 'Billing (Python)'},
  {service: 'notification', label: 'Visit notification (Go)'},
  {service: 'frontend', label: 'Frontend (Angular, in this browser)'}
];

@Component({
  selector: 'app-chaos',
  standalone: false,
  templateUrl: './chaos.component.html',
  styleUrls: ['./chaos.component.css']
})
export class ChaosComponent implements OnInit, OnDestroy {
  groups: ServiceGroup[] = [];
  /** Value of the numeric inputs, by flag key */
  draft: { [key: string]: number | null } = {};
  error = '';
  loaded = false;
  resetting = false;
  readonly logServices = LOG_LEVEL_SERVICES;
  readonly levels = LOG_LEVELS;
  /** Log level override of each service as the server reports it (null = as configured) */
  logLevels: LogLevels = {};
  resettingLogs = false;
  /** Services whose log level is being sent: the auto-refresh must not overwrite them */
  private logBusy = new Set<string>();

  private flags = new Map<string, ChaosFlag>();
  /** Inputs edited by the user and not applied yet: the auto-refresh must not overwrite them */
  private dirty = new Set<string>();
  /** Flags with a request in flight: the auto-refresh must not overwrite them either */
  private busy = new Set<string>();
  private destroy$ = new Subject<void>();
  private destroyed = false;

  constructor(private chaos: ChaosService, private appFlags: ChaosFlagsService, private cdr: ChangeDetectorRef) {
  }

  ngOnInit() {
    timer(0, 3000).pipe(
      switchMap(() => this.chaos.getState().pipe(catchError((e: HttpErrorResponse) => {
        this.error = this.describe(e);
        this.refreshView();
        return EMPTY;
      }))),
      takeUntil(this.destroy$)
    ).subscribe(state => {
      this.error = '';
      this.loaded = true;
      this.mergeLogLevels(state.logLevels);
      this.merge(state.flags);
      this.appFlags.publish(state.flags);
    });
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.destroy$.next();
    this.destroy$.complete();
  }

  get activeCount(): number {
    return Array.from(this.flags.values()).filter(f => f.enabled).length;
  }

  get totalCount(): number {
    return this.flags.size;
  }

  activeIn(group: ServiceGroup): number {
    return group.flags.filter(f => f.enabled).length;
  }

  isBusy(key: string): boolean {
    return this.busy.has(key);
  }

  isDirty(key: string): boolean {
    return this.dirty.has(key);
  }

  trackGroup(_: number, group: ServiceGroup): string {
    return group.service;
  }

  trackFlag(_: number, flag: ChaosFlag): string {
    return flag.key;
  }

  /** The user typed in the numeric input */
  onParam(flag: ChaosFlag, value: number | string | null) {
    this.draft[flag.key] = value === null || value === '' ? null : Number(value);
    this.dirty.add(flag.key);
  }

  /** Switch clicked: sends the new state together with the current value of the numeric input */
  toggle(flag: ChaosFlag, enabled: boolean) {
    this.send(flag, enabled);
  }

  /** New value of the parameter of a flag that is on (Apply button, Enter, leaving the input) */
  applyParam(flag: ChaosFlag) {
    if (flag.enabled && this.dirty.has(flag.key)) {
      this.send(flag, true);
    }
  }

  /** Value of the select of a service: '' stands for "as configured" */
  logLevelOf(service: string): string {
    return this.logLevels[service] ?? '';
  }

  isLogBusy(service: string): boolean {
    return this.logBusy.has(service);
  }

  get overriddenLogCount(): number {
    return this.logServices.filter(s => this.logLevels[s.service]).length;
  }

  /** The select changed: applies the level right away */
  onLogLevel(service: string, value: string) {
    const level = (value || null) as LogLevel | null;
    const previous = this.logLevels[service] ?? null;
    this.logLevels = {...this.logLevels, [service]: level}; // optimistic: the answer of the server wins
    this.logBusy.add(service);
    this.chaos.setLogLevel(service, level).pipe(finalize(() => {
      this.logBusy.delete(service);
      this.refreshView();
    })).subscribe({
      next: updated => {
        this.error = '';
        this.logLevels = {...this.logLevels, [service]: updated.level};
      },
      error: (e: HttpErrorResponse) => {
        this.logLevels = {...this.logLevels, [service]: previous};
        this.error = this.describe(e);
      }
    });
  }

  resetLogLevels() {
    this.resettingLogs = true;
    this.chaos.resetLogLevels().pipe(finalize(() => { this.resettingLogs = false; this.refreshView(); })).subscribe({
      next: levels => {
        this.error = '';
        this.logLevels = {...levels};
      },
      error: (e: HttpErrorResponse) => this.error = this.describe(e)
    });
  }

  private mergeLogLevels(incoming: LogLevels) {
    const merged: LogLevels = {};
    for (const s of this.logServices) {
      merged[s.service] = this.logBusy.has(s.service) ? (this.logLevels[s.service] ?? null) : (incoming[s.service] ?? null);
    }
    this.logLevels = merged;
  }

  resetAll() {
    this.resetting = true;
    this.chaos.reset().pipe(finalize(() => { this.resetting = false; this.refreshView(); })).subscribe({
      next: flags => {
        this.error = '';
        this.dirty.clear();
        this.merge(flags, true);
        this.appFlags.publish(flags);
      },
      error: (e: HttpErrorResponse) => this.error = this.describe(e)
    });
  }

  private send(flag: ChaosFlag, enabled: boolean) {
    const previous = flag.enabled;
    let param: number | undefined;
    if (flag.paramName !== null) {
      const typed = this.draft[flag.key];
      param = typed !== null && typed !== undefined && isFinite(typed) && typed >= 1
        ? Math.round(typed) : (flag.paramDefault ?? 1);
      this.draft[flag.key] = param;
    }
    flag.enabled = enabled; // optimistic: the answer of the server wins
    this.busy.add(flag.key);
    this.chaos.setFlag(flag.key, enabled, param).pipe(finalize(() => {
      this.busy.delete(flag.key);
      this.refreshView();
    })).subscribe({
      next: updated => {
        this.error = '';
        this.dirty.delete(flag.key);
        Object.assign(flag, updated);
        if (updated.paramName !== null) {
          this.draft[flag.key] = updated.param ?? updated.paramDefault ?? 1;
        }
        this.appFlags.publish(Array.from(this.flags.values()));
      },
      error: (e: HttpErrorResponse) => {
        flag.enabled = previous;
        this.error = this.describe(e);
      }
    });
  }

  /** Merges the flags of the server into the ones on screen, in place so the DOM (and the focus) is kept */
  private merge(flags: ChaosFlag[], force = false) {
    const keys = new Set(flags.map(f => f.key));
    this.flags.forEach((_, key) => {
      if (!keys.has(key)) {
        this.flags.delete(key);
        delete this.draft[key];
      }
    });
    for (const incoming of flags) {
      const known = this.flags.get(incoming.key);
      if (known && this.busy.has(incoming.key) && !force) {
        continue;
      }
      if (known) {
        Object.assign(known, incoming);
      } else {
        this.flags.set(incoming.key, {...incoming});
      }
      if (incoming.paramName !== null && (force || !this.dirty.has(incoming.key))) {
        this.draft[incoming.key] = incoming.param ?? incoming.paramDefault ?? 1;
      }
    }
    this.groups = this.buildGroups(flags.map(f => f.key));
    this.refreshView();
  }

  private buildGroups(orderedKeys: string[]): ServiceGroup[] {
    const byService = new Map<string, ChaosFlag[]>();
    for (const key of orderedKeys) {
      const flag = this.flags.get(key);
      if (flag) {
        byService.set(flag.service, [...(byService.get(flag.service) ?? []), flag]);
      }
    }
    const groups: ServiceGroup[] = [];
    for (const s of SERVICES) {
      if (byService.has(s.service)) {
        groups.push({service: s.service, label: s.label, flags: byService.get(s.service)!});
        byService.delete(s.service);
      }
    }
    byService.forEach((flags, service) => groups.push({service, label: service, flags}));
    return groups;
  }

  private describe(e: HttpErrorResponse): string {
    if (e.status === 0) {
      return 'The chaos service is not reachable (network error). Is the "chaos" pod running?';
    }
    return `The chaos service answered ${e.status} ${e.statusText}`.trim();
  }

  private refreshView() {
    if (!this.destroyed) {
      this.cdr.detectChanges();
    }
  }
}
