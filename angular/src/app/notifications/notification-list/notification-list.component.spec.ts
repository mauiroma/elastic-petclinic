import {ComponentFixture, TestBed, discardPeriodicTasks, fakeAsync, tick} from '@angular/core/testing';
import {FormsModule} from '@angular/forms';
import {ActivatedRoute, Router} from '@angular/router';
import {BehaviorSubject, of} from 'rxjs';
import {NotificationService} from '../notification.service';
import {VetService} from '../../vets/vet.service';
import {NotificationListComponent} from './notification-list.component';

describe('NotificationListComponent', () => {
  let fixture: ComponentFixture<NotificationListComponent>;
  let getNotifications: jasmine.Spy;
  let navigate: jasmine.Spy;
  let queryParams: BehaviorSubject<any>;

  const notification = {id: 'n1', createdAt: new Date(Date.now() - 3 * 60000).toISOString(), vetId: 2,
    vetName: 'Helen Leary', petId: 1, petName: 'Leo', visitDate: '2026-12-31', description: 'Dental check'};

  beforeEach(() => {
    getNotifications = jasmine.createSpy('getNotifications').and.returnValue(of({retentionMinutes: 60, notifications: [notification]}));
    navigate = jasmine.createSpy('navigate');
    queryParams = new BehaviorSubject({get: (k: string) => null});
    TestBed.configureTestingModule({
      declarations: [NotificationListComponent],
      imports: [FormsModule],
      providers: [
        {provide: NotificationService, useValue: {getNotifications}},
        {provide: VetService, useValue: {getVets: () => of([{id: 2, firstName: 'Helen', lastName: 'Leary', specialties: []}])}},
        {provide: Router, useValue: {navigate}},
        {provide: ActivatedRoute, useValue: {queryParamMap: queryParams}}
      ]
    });
    fixture = TestBed.createComponent(NotificationListComponent);
  });

  it('shows the notifications and refreshes every 5 seconds', fakeAsync(() => {
    fixture.detectChanges();
    tick(0);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Helen Leary');
    expect(text).toContain('Leo');
    expect(text).toContain('3 min ago');
    expect(getNotifications).toHaveBeenCalledTimes(1);
    tick(5000);
    expect(getNotifications).toHaveBeenCalledTimes(2);
    fixture.destroy();
    tick(10000);
    expect(getNotifications).toHaveBeenCalledTimes(2);
    discardPeriodicTasks();
  }));

  it('uses the vetId of the URL', fakeAsync(() => {
    queryParams.next({get: (k: string) => '2'});
    fixture.detectChanges();
    tick(0);
    expect(getNotifications).toHaveBeenCalledWith(2);
    fixture.destroy();
    discardPeriodicTasks();
  }));

  it('shows the empty state', fakeAsync(() => {
    getNotifications.and.returnValue(of({retentionMinutes: 60, notifications: []}));
    fixture.detectChanges();
    tick(0);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No notifications in the last hour');
    fixture.destroy();
    discardPeriodicTasks();
  }));
});
