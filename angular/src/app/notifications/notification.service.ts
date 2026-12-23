import {Injectable} from '@angular/core';
import {HttpClient, HttpParams} from '@angular/common/http';
import {Observable} from 'rxjs';
import {environment} from '../../environments/environment';
import {NotificationList} from './notification';

/** Talks to the visit-notification service (Go): /petclinic/api/notifications */
@Injectable()
export class NotificationService {

  private entityUrl = environment.REST_API_URL + 'notifications';

  constructor(private http: HttpClient) {
  }

  /** Notifications of the last hour, newest first; only the ones of a vet when vetId is given */
  getNotifications(vetId?: number): Observable<NotificationList> {
    const params = vetId ? new HttpParams().set('vetId', vetId) : new HttpParams();
    return this.http.get<NotificationList>(this.entityUrl, {params});
  }
}
