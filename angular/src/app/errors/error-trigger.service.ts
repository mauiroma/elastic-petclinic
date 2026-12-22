import {Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {catchError} from 'rxjs/operators';
import {environment} from '../../environments/environment';
import {HandleError, HttpErrorHandler} from '../error.service';

@Injectable()
export class ErrorTriggerService {

  private readonly errorUrl = environment.REST_API_URL + 'trigger-error';
  private readonly handleError: HandleError;

  constructor(private http: HttpClient, httpErrorHandler: HttpErrorHandler) {
    this.handleError = httpErrorHandler.createHandleError('ErrorTriggerService');
  }

  triggerError(): Observable<void> {
    return this.http
      .get<void>(this.errorUrl)
      .pipe(catchError(this.handleError('triggerError', null)));
  }
}
