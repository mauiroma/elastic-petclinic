import {Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {map} from 'rxjs/operators';
import {environment} from '../../environments/environment';
import {ChaosFlag, ChaosFlagList, ChaosFlagUpdate, ChaosState, LogLevel, LogLevels, LogLevelUpdated} from './chaos';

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

  /** The flags and the log levels, in one call */
  getState(): Observable<ChaosState> {
    return this.http.get<ChaosFlagList>(this.entityUrl + '/flags')
      .pipe(map(r => ({flags: r.flags, logLevels: r.logLevels ?? {}})));
  }

  /** Overrides the log level of a service; null goes back to the level it was configured with */
  setLogLevel(service: string, level: LogLevel | null): Observable<LogLevelUpdated> {
    return this.http.put<LogLevelUpdated>(`${this.entityUrl}/log-levels/${encodeURIComponent(service)}`, {level});
  }

  /** Every service goes back to its configured log level */
  resetLogLevels(): Observable<LogLevels> {
    return this.http.post<{ logLevels: LogLevels }>(this.entityUrl + '/log-levels/reset', {}).pipe(map(r => r.logLevels));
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
