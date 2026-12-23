import {ChangeDetectorRef, Component, OnDestroy, OnInit} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import {Subscription, timer} from 'rxjs';
import {Vet} from '../../vets/vet';
import {VetService} from '../../vets/vet.service';
import {Notification} from '../notification';
import {NotificationService} from '../notification.service';

const REFRESH_MS = 5000;

@Component({
  selector: 'app-notification-list',
  standalone: false,
  templateUrl: './notification-list.component.html'
})
export class NotificationListComponent implements OnInit, OnDestroy {
  notifications: Notification[] = [];
  vets: Vet[] = [];
  /** selected vet id, null = all vets */
  vetId: number = null;
  retentionMinutes = 60;
  loaded = false;
  errorMessage: string = null;

  private subscriptions = new Subscription();

  constructor(private notificationService: NotificationService, private vetService: VetService,
              private route: ActivatedRoute, private router: Router, private cdr: ChangeDetectorRef) {
  }

  ngOnInit() {
    this.subscriptions.add(this.vetService.getVets().subscribe(vets => {
      this.vets = vets;
      this.cdr.detectChanges();
    }));
    // the vet filter lives in the URL (?vetId=2), so the Veterinarians page can link here
    this.subscriptions.add(this.route.queryParamMap.subscribe(params => {
      const id = Number(params.get('vetId'));
      this.vetId = id > 0 ? id : null;
      this.cdr.detectChanges();
    }));
    this.subscriptions.add(timer(0, REFRESH_MS).subscribe(() => this.reload()));
  }

  ngOnDestroy() {
    this.subscriptions.unsubscribe();
  }

  reload() {
    this.notificationService.getNotifications(this.vetId).subscribe(
      list => {
        this.notifications = list.notifications || [];
        this.retentionMinutes = list.retentionMinutes || this.retentionMinutes;
        this.errorMessage = null;
        this.loaded = true;
        this.cdr.detectChanges();
      },
      () => {
        this.errorMessage = 'The notification service is not reachable.';
        this.loaded = true;
        this.cdr.detectChanges();
      });
  }

  onVetChange(value: number | string) {
    const id = Number(value);
    this.router.navigate([], {relativeTo: this.route, queryParams: {vetId: id > 0 ? id : null},
      queryParamsHandling: 'merge'});
    this.vetId = id > 0 ? id : null;
    this.reload();
  }

  /** "just now", "3 min ago" */
  ago(createdAt: string): string {
    const seconds = Math.max(0, Math.round((Date.now() - new Date(createdAt).getTime()) / 1000));
    if (seconds < 60) {
      return 'just now';
    }
    const minutes = Math.floor(seconds / 60);
    return minutes + ' min ago';
  }
}
