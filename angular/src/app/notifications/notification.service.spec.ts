import {TestBed} from '@angular/core/testing';
import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {NotificationService} from './notification.service';

describe('NotificationService', () => {
  let service: NotificationService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({providers: [NotificationService, provideHttpClient(), provideHttpClientTesting()]});
    service = TestBed.inject(NotificationService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('gets the notifications of all the vets', () => {
    let retention = 0;
    service.getNotifications().subscribe(l => retention = l.retentionMinutes);
    const req = http.expectOne(r => r.url.endsWith('/notifications'));
    expect(req.request.method).toBe('GET');
    expect(req.request.params.has('vetId')).toBe(false);
    req.flush({retentionMinutes: 60, notifications: []});
    expect(retention).toBe(60);
  });

  it('filters by vet', () => {
    service.getNotifications(2).subscribe();
    const req = http.expectOne(r => r.url.endsWith('/notifications'));
    expect(req.request.params.get('vetId')).toBe('2');
    req.flush({retentionMinutes: 60, notifications: []});
  });
});
