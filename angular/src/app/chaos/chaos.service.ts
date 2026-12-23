import {Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {map} from 'rxjs/operators';
import {environment} from '../../environments/environment';
import {ChaosFlag, ChaosFlagList, ChaosFlagUpdate} from './chaos';

/**
 * Talks to the chaos service: /petclinic/api/chaos
 * Plain HttpClient (no HttpErrorHandler): the callers decide how to show an unreachable service.
 */
@Injectable({providedIn: 'root'})
export class ChaosService {

  private entityUrl = environment.REST_API_URL + 'chaos';

  constructor(private http: HttpClient) {
  }

  getFlags(): Observable<ChaosFlag[]> {
    return this.http.get<ChaosFlagList>(this.entityUrl + '/flags').pipe(map(r => r.flags));
  }

  setFlag(key: string, enabled: boolean, param?: number): Observable<ChaosFlag> {
    const body: ChaosFlagUpdate = {enabled};
    if (param !== undefined && param !== null) {
      body.param = param;
    }
    return this.http.put<ChaosFlag>(`${this.entityUrl}/flags/${encodeURIComponent(key)}`, body);
  }

  /** Turns every flag off */
  reset(): Observable<ChaosFlag[]> {
    return this.http.post<ChaosFlagList>(this.entityUrl + '/reset', {}).pipe(map(r => r.flags));
  }
}
