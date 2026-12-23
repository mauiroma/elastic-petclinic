import {ComponentFixture, TestBed, fakeAsync, tick, discardPeriodicTasks} from '@angular/core/testing';
import {FormsModule} from '@angular/forms';
import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {ChaosFlag} from '../chaos';
import {ChaosComponent} from './chaos.component';

function flag(key: string, service: string, extra: Partial<ChaosFlag> = {}): ChaosFlag {
  return {key, service, title: 'Title of ' + key, description: 'About ' + key, enabled: false, param: null,
    paramName: null, paramDefault: null, updatedAt: '2026-12-23T13:00:00Z', ...extra};
}

describe('ChaosComponent', () => {
  let fixture: ComponentFixture<ChaosComponent>;
  let http: HttpTestingController;

  const FLAGS = [
    flag('rest.latency', 'rest', {param: 1500, paramName: 'ms', paramDefault: 1500}),
    flag('rest.errors', 'rest'),
    flag('billing.pay-fail', 'billing'),
    flag('frontend.js-error', 'frontend')
  ];
  
  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [ChaosComponent],
      imports: [FormsModule],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ChaosComponent);
  });

  function load(flags = FLAGS, logLevels: any = {rest: null, visits: null, billing: null, notification: null}) {
    fixture.detectChanges();
    tick(); // timer(0, 3000) fires
    http.expectOne(r => r.url.endsWith('/chaos/flags') && r.method === 'GET').flush({flags, logLevels});
    fixture.detectChanges();
  }

  it('groups the flags by service, in the display order', fakeAsync(() => {
    load();
    const headings = Array.from(fixture.nativeElement.querySelectorAll('.chaos-group:not(.chaos-loglevels) .panel-heading strong')).map((e: any) => e.textContent.trim());
    expect(headings).toEqual(['REST (Spring Boot)', 'Billing (Python)', 'Frontend (Angular, in this browser)']);
    expect(fixture.nativeElement.querySelectorAll('.chaos-switch').length).toBe(4);
    expect(fixture.nativeElement.querySelectorAll('.chaos-param input').length).toBe(1);
    expect(fixture.nativeElement.querySelector('.chaos-counter').textContent).toContain('0 active flags of 4');
    discardPeriodicTasks();
  }));

  it('sends enabled and the parameter when a switch is turned on, and the server answer wins', fakeAsync(() => {
    load();
    const c = fixture.componentInstance;
    c.onParam(c.groups[0].flags[0], 2500);
    c.toggle(c.groups[0].flags[0], true);

    const req = http.expectOne(r => r.url.endsWith('/chaos/flags/rest.latency'));
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({enabled: true, param: 2500});
    req.flush({...FLAGS[0], enabled: true, param: 2500});
    fixture.detectChanges();

    expect(c.activeCount).toBe(1);
    expect(c.isDirty('rest.latency')).toBeFalse();
    discardPeriodicTasks();
  }));

  it('does not send a parameter for a flag without one, and reverts the switch on error', fakeAsync(() => {
    load();
    const c = fixture.componentInstance;
    c.toggle(c.groups[0].flags[1], true);
    const req = http.expectOne(r => r.url.endsWith('/chaos/flags/rest.errors'));
    expect(req.request.body).toEqual({enabled: true});
    req.flush('boom', {status: 500, statusText: 'Server Error'});
    fixture.detectChanges();

    expect(c.groups[0].flags[1].enabled).toBeFalse();
    expect(fixture.nativeElement.querySelector('.alert-danger').textContent).toContain('500');
    discardPeriodicTasks();
  }));

  it('keeps a value typed by the user while the flags are auto-refreshed', fakeAsync(() => {
    load();
    const c = fixture.componentInstance;
    c.onParam(c.groups[0].flags[0], 4000);
    tick(3000);
    http.expectOne(r => r.url.endsWith('/chaos/flags') && r.method === 'GET').flush({flags: FLAGS});
    expect(c.draft['rest.latency']).toBe(4000);
    discardPeriodicTasks();
  }));

  it('shows a message when the chaos service is not reachable', fakeAsync(() => {
    fixture.detectChanges();
    tick();
    http.expectOne(r => r.url.endsWith('/chaos/flags')).error(new ProgressEvent('error'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.alert-danger').textContent).toContain('not reachable');
    discardPeriodicTasks();
  }));

  it('turns everything off', fakeAsync(() => {
    load([{...FLAGS[1], enabled: true}, FLAGS[2]]);
    const c = fixture.componentInstance;
    expect(c.activeCount).toBe(1);
    c.resetAll();
    const req = http.expectOne(r => r.url.endsWith('/chaos/reset'));
    expect(req.request.method).toBe('POST');
    req.flush({flags: [FLAGS[1], FLAGS[2]]});
    expect(c.activeCount).toBe(0);
    discardPeriodicTasks();
  }));

  it('shows one log level row per service, as configured by default', fakeAsync(() => {
    load();
    const rows = fixture.nativeElement.querySelectorAll('.chaos-loglevel-row');
    expect(rows.length).toBe(4);
    expect(rows[0].textContent).toContain('REST (Java)');
    expect(rows[0].querySelector('select').value).toBe('');
    expect(fixture.nativeElement.querySelector('.chaos-loglevels .label').textContent).toContain('0 overridden');
    discardPeriodicTasks();
  }));

  it('applies a log level right away with a PUT, and null for the default', fakeAsync(() => {
    load();
    const c = fixture.componentInstance;
    c.onLogLevel('billing', 'DEBUG');
    let req = http.expectOne(r => r.url.endsWith('/chaos/log-levels/billing'));
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({level: 'DEBUG'});
    req.flush({service: 'billing', level: 'DEBUG', updatedAt: 'now'});
    fixture.detectChanges();
    expect(c.overriddenLogCount).toBe(1);
    expect(fixture.nativeElement.querySelectorAll('.chaos-loglevel-row .label-warning').length).toBe(1);

    c.onLogLevel('billing', '');
    req = http.expectOne(r => r.url.endsWith('/chaos/log-levels/billing'));
    expect(req.request.body).toEqual({level: null});
    req.flush({service: 'billing', level: null, updatedAt: 'now'});
    expect(c.overriddenLogCount).toBe(0);
    discardPeriodicTasks();
  }));

  it('does not let the auto-refresh overwrite a log level being changed', fakeAsync(() => {
    load();
    const c = fixture.componentInstance;
    c.onLogLevel('rest', 'ERROR');
    const put = http.expectOne(r => r.url.endsWith('/chaos/log-levels/rest'));
    tick(3000);
    http.expectOne(r => r.url.endsWith('/chaos/flags') && r.method === 'GET')
      .flush({flags: FLAGS, logLevels: {rest: null, visits: null, billing: null, notification: null}});
    expect(c.logLevelOf('rest')).toBe('ERROR');
    put.flush({service: 'rest', level: 'ERROR', updatedAt: 'now'});
    expect(c.logLevelOf('rest')).toBe('ERROR');
    discardPeriodicTasks();
  }));

  it('resets the log levels without touching the flags', fakeAsync(() => {
    load([{...FLAGS[1], enabled: true}, FLAGS[2]], {rest: 'DEBUG', visits: null, billing: 'ERROR', notification: null});
    const c = fixture.componentInstance;
    expect(c.overriddenLogCount).toBe(2);
    expect(c.activeCount).toBe(1);
    c.resetLogLevels();
    const req = http.expectOne(r => r.url.endsWith('/chaos/log-levels/reset'));
    expect(req.request.method).toBe('POST');
    req.flush({logLevels: {rest: null, visits: null, billing: null, notification: null}});
    expect(c.overriddenLogCount).toBe(0);
    expect(c.activeCount).toBe(1);
    discardPeriodicTasks();
  }));
});
